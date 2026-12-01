import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { applyAction, createSession, exportSession } from '../lib/git.mjs';
import { lessons } from '../lib/lessons.mjs';
import { renderReplay, replay } from '../tools/replay.mjs';

const cli = fileURLToPath(new URL('../tools/replay.mjs', import.meta.url));
const steps = (session, ...actions) => actions.reduce(applyAction, session);
const format = (session, name, at) => renderReplay(exportSession(session), { format: name, at });
const status = (session, at) => JSON.parse(format(session, 'json', at));

test('the selected step can precede or follow the stored undo cursor', () => {
  const lesson = lessons.staging.setup();
  const current = steps(lesson, { type: 'stage', path: '路线.txt' }, { type: 'commit', message: '提交路线' }, { type: 'undo' });
  const saved = status(current);
  assert.equal(saved.step, 3);
  assert.equal(saved.totalSteps, 4);
  assert.deepEqual(saved.status.staged, ['路线.txt']);
  assert.equal(status(current, 4).head.message, '提交路线');
  assert.deepEqual(status(current, 0).status, { staged: [], unstaged: [], conflicts: [] });
  assert.equal(status(current, 2).status.unstaged.length, 2);
  assert.equal(current.past.length, 3);
  assert.match(format(current, 'summary'), /step 3 of 4/);
  assert.ok(!format(current, 'commands', 2).includes('git commit -m'));
  assert.throws(() => status(current, 5), /between 0 and 4/);
  assert.throws(() => status(current, -1), /between/);
});

test('the merge lesson marks a conflict, records the chosen resolution and emits two graph parents', () => {
  const merged = steps(lessons.merge.setup(),
    { type: 'merge', name: 'field-trip' },
    { type: 'resolve', path: '集合地点.txt', choice: 'ours' },
    { type: 'commit', message: '合并意见' });
  const conflict = status(merged, 10);
  assert.equal(conflict.merge.source, 'field-trip');
  assert.deepEqual(conflict.status.conflicts, ['集合地点.txt']);
  assert.equal(status(merged).merge, null);
  const commands = format(merged, 'commands');
  assert.match(commands, /git merge --no-ff --no-commit -- 'field-trip'/);
  assert.match(commands, /git --literal-pathspecs checkout --ours -- '集合地点.txt'/);
  const dot = format(merged, 'dot');
  const end = status(merged).head.id;
  for (const parent of status(merged).head.parents) assert.ok(dot.includes(`c${parent} -> c${end}`));
  assert.equal((dot.match(/\[style=dashed\]/g) ?? []).length, 1);
  assert.ok(dot.includes('HEAD → main'));
});

test('shell transcript quotes substitutions and apostrophes, marks manual edits, and omits file contents', () => {
  const path = "旅行'计划$HOME;[3].md";
  const message = "读者的 '引文' $(printf danger)";
  const session = steps(createSession(), { type: 'edit', path, content: 'PRIVATE BODY' },
    { type: 'stage', path }, { type: 'unstage', path }, { type: 'stage', path }, { type: 'commit', message },
    { type: 'delete', path });
  const words = format(session, 'commands');
  assert.ok(words.includes("git --literal-pathspecs add -- '旅行'\\''计划$HOME;[3].md'"));
  assert.ok(words.includes("git commit -m '读者的 '\\''引文'\\'' $(printf danger)'"));
  assert.ok(words.includes('restore --staged --'));
  assert.ok(words.includes('# Working tree: delete'));
  for (const name of ['summary', 'commands', 'json', 'dot']) {
    assert.ok(!format(session, name).includes('PRIVATE BODY'));
  }
});

test('unsafe terminal controls, bidi overrides and DOT label punctuation remain data', () => {
  const message = '标题 "]; fake -> node; // \\N\n\u001b[31m\u202e尾';
  const session = steps(createSession(), { type: 'edit', path: 'a', content: 'a' },
    { type: 'stage', path: 'a' }, { type: 'commit', message });
  for (const name of ['summary', 'commands', 'json', 'dot']) {
    const result = format(session, name);
    assert.ok(!result.includes('\u001b') && !result.includes('\u202e'));
    assert.equal(format(session, name), result);
  }
  assert.equal(status(session).head.message, message);
  assert.ok(format(session, 'dot').includes('标题 \\"'));
  assert.ok(format(session, 'dot').includes('\\\\N'));
  assert.ok(format(session, 'commands').includes("$(printf '%b'"));
});

test('a POSIX shell receives the committed message as a single literal argument', t => {
  const shell = process.env.BRANCHGLASS_TEST_SH || 'sh';
  if (spawnSync(shell, ['-c', ':'], { windowsHide: true }).status !== 0) {
    t.skip('Set BRANCHGLASS_TEST_SH to a POSIX sh executable for the shell argument round-trip.');
    return;
  }
  for (const message of ["引文 ' $(printf BAD)", 'two\nlines\u001b[31m here']) {
    const session = steps(createSession(), { type: 'edit', path: 'a', content: 'a' },
      { type: 'stage', path: 'a' }, { type: 'commit', message });
    // A local shell function shadows Git. It only prints the quoted argument.
    const stub = 'git() { if [ "$1" = commit ]; then printf "%s" "$3"; fi; }\n';
    const result = spawnSync(shell, ['-s'], { input: stub + format(session, 'commands'), encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, message);
  }
});

test('fast-forward, clean merge, deleting a conflict and abort choose suitable reference commands', () => {
  // Build an independent forward and a divergent clean merge.
  const fork = steps(createSession(), { type: 'branch', name: 'local-a' }, { type: 'switch', name: 'local-a' },
    { type: 'edit', path: 'alpha', content: 'a' }, { type: 'stage', path: 'alpha' }, { type: 'commit', message: 'alpha' },
    { type: 'switch', name: 'main' });
  const fast = applyAction(fork, { type: 'merge', name: 'local-a' });
  assert.ok(format(fast, 'commands').includes("git merge --ff-only -- 'local-a'"));
  const clean = steps(fork, { type: 'edit', path: 'beta', content: 'b' }, { type: 'stage', path: 'beta' },
    { type: 'commit', message: 'beta' }, { type: 'merge', name: 'local-a' });
  assert.ok(format(clean, 'commands').includes('git merge --no-edit -m'));
  const conflict = applyAction(lessons.merge.setup(), { type: 'merge', name: 'field-trip' });
  assert.ok(format(applyAction(conflict, { type: 'abort' }), 'commands').includes('git merge --abort'));
  for (const [content, expected] of [[null, 'git --literal-pathspecs rm --'], ['both', '# Editor: write the resolution']]) {
    const result = applyAction(conflict, { type: 'resolve', path: '集合地点.txt', choice: 'manual', content });
    assert.ok(format(result, 'commands').includes(expected));
  }
});

test('the real CLI reads session files and stdin, leaves originals intact and returns clean failure channels', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'branchglass-replay-'));
  try {
    const file = join(dir, 'session file.json');
    const source = exportSession(lessons.free.setup());
    await writeFile(file, source, 'utf8');
    const fileRun = spawnSync(process.execPath, [cli, file, '--format', 'json'], { encoding: 'utf8' });
    const piped = spawnSync(process.execPath, [cli, '--format=json', '-'], { input: source, encoding: 'utf8' });
    assert.equal(fileRun.status, 0, fileRun.stderr);
    assert.equal(fileRun.stderr, '');
    assert.equal(fileRun.stdout, piped.stdout);
    assert.ok(!fileRun.stdout.includes(dir));
    assert.equal(await readFile(file, 'utf8'), source);
    assert.equal(JSON.parse(fileRun.stdout).branch, 'main');
    const bom = Buffer.from('\uFEFF' + source, 'utf16le');
    assert.equal(await replay(['--format=json', '-'], Readable.from([bom])), fileRun.stdout);
    for (const args of [['--at=1', file], ['--at=-1', file], ['--format=paint', file],
      [file, file], [join(dir, 'absent')], ['-']]) {
      const fail = spawnSync(process.execPath, [cli, ...args], { input: '}', encoding: 'utf8' });
      assert.equal(fail.status, 1);
      assert.equal(fail.stdout, '');
      assert.match(fail.stderr, /^branchglass replay: /);
    }
    assert.match(await replay(['-h']), /--format/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
