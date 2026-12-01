import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  ancestors,
  assess,
  base,
  begin,
  commits,
  draft,
  last,
  rescueName,
  resolveRevision,
  step,
  visibleCommits,
} from '../recovery/model.mjs';

test('reset moves HEAD, index and working files; reflog still locates the two displaced commits', () => {
  const before = begin(),
    after = step(before, { type: 'accident' });
  assert.equal(before.current.branches.main, last);
  assert.equal(before.current.worktree['radio.txt'], before.current.index['radio.txt'] + draft);
  assert.equal(after.current.branches.main, base);
  assert.deepEqual(after.current.worktree, commits[1].tree);
  assert.deepEqual(after.current.index, commits[1].tree);
  assert.equal(visibleCommits(after.current).length, 2);
  assert.equal(visibleCommits(after.current, true).length, 4);
  assert.equal(resolveRevision(after.current, 'HEAD@{1}'), last);
  assert.equal(resolveRevision(after.current, last.slice(0, 7)), last);
  assert.equal(resolveRevision(after.current, 'main'), base);
  for (const bad of ['', 'HEAD@{-1}', 'HEAD@{99999}', '__proto__', 'HEAD~20', 'fake']) {
    assert.throws(() => resolveRevision(after.current, bad));
  }
  assert.throws(() => step(after, { type: 'accident' }));
});

test('recovery pins both commits, HEAD moves only on switch, and undo restores each complete snapshot', () => {
  const crash = step(begin(), { type: 'accident' });
  const partial = step(crash, { type: 'branch', target: commits[2].id });
  assert.equal(assess(partial.current).recovered, 1);
  assert.equal(assess(step(partial, { type: 'switch', name: rescueName }).current).complete, false);
  const branch = step(step(partial, { type: 'undo' }), { type: 'branch', target: 'HEAD@{1}' });
  assert.equal(branch.future.length, 0);
  assert.equal(branch.current.log, crash.current.log);
  assert.equal(branch.current.head, 'main');
  assert.equal(assess(branch.current).recovered, 2);
  const switched = step(branch, { type: 'switch', name: rescueName });
  assert.equal(resolveRevision(switched.current, 'HEAD@{1}'), base);
  assert.equal(resolveRevision(switched.current, 'HEAD@{2}'), last);
  assert.deepEqual(assess(switched.current), {
    recovered: 2,
    onRescue: true,
    matches: true,
    complete: true,
  });
  assert.equal(switched.current.worktree['radio.txt'].includes(draft), false);
  const back = step(switched, { type: 'switch', name: 'main' });
  assert.equal(assess(back.current).recovered, 2);
  assert.equal(assess(back.current).complete, false);
  assert.equal(resolveRevision(back.current, 'HEAD@{3}'), last);
  assert.equal(step(back, { type: 'undo' }).current, switched.current);
  assert.equal(step(step(back, { type: 'undo' }), { type: 'redo' }).current, back.current);
  assert.throws(() => step(branch, { type: 'branch', target: 'HEAD' }));
  assert.equal(ancestors(last).size, 4);
});

test('native Git reproduces all four object IDs, the reset, reflog shifts, branches, worktree and index', async (t) => {
  // Keep the destructive fixture operation inside a newly created private repository.
  const tempRoot = await realpath(tmpdir()),
    repo = await mkdtemp(join(tempRoot, 'branchglass-rescue-'));
  const actual = await realpath(repo);
  assert.equal(dirname(actual), tempRoot);
  t.after(() => rm(actual, { recursive: true, force: true }));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')),
  );
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_AUTHOR_NAME: 'BranchGlass Demo',
    GIT_COMMITTER_NAME: 'BranchGlass Demo',
    GIT_AUTHOR_EMAIL: 'demo@example.invalid',
    GIT_COMMITTER_EMAIL: 'demo@example.invalid',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  });
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.logAllRefUpdates=true',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: actual, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    ).trimEnd();
  git('init', '--object-format=sha1', '--initial-branch=main', '.');
  assert.equal(await realpath(git('rev-parse', '--show-toplevel')), actual);
  for (const [index, c] of commits.entries()) {
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = 1735689600 + index * 60 + ' +0000';
    for (const [name, text] of Object.entries(c.tree)) await writeFile(join(actual, name), text);
    git('add', '--', '.');
    git('commit', '-m', c.subject);
    assert.equal(git('rev-parse', 'HEAD'), c.id);
  }
  await writeFile(join(actual, 'radio.txt'), commits[3].tree['radio.txt'] + draft);
  let session = begin();
  function locations() {
    const r = session.current;
    assert.equal(git('symbolic-ref', '--short', 'HEAD'), r.head);
    for (const [i, record] of r.log.entries())
      assert.equal(git('rev-parse', 'HEAD@{' + i + '}'), record.id);
    assert.deepEqual(
      git('reflog', '--format=%gs', 'HEAD').split(/\r?\n/),
      r.log.map((item) => item.reason),
    );
    for (const [branch, id] of Object.entries(r.branches)) assert.equal(git('rev-parse', branch), id);
    assert.deepEqual(
      git('rev-list', '--all').split(/\r?\n/).sort(),
      visibleCommits(r)
        .map((c) => c.id)
        .sort(),
    );
  }
  locations();
  // The safety checks above run before this sole reset command.
  git('reset', '--hard', 'HEAD~2');
  session = step(session, { type: 'accident' });
  locations();
  assert.equal(git('ls-files'), 'route.txt');
  assert.equal(git('show', ':route.txt') + '\n', session.current.index['route.txt']);
  assert.equal(await readFile(join(actual, 'route.txt'), 'utf8'), session.current.worktree['route.txt']);
  await assert.rejects(readFile(join(actual, 'radio.txt')), { code: 'ENOENT' });
  assert.equal(git('status', '--porcelain'), '');
  git('branch', rescueName, 'HEAD@{1}');
  session = step(session, { type: 'branch', target: last });
  locations();
  git('switch', rescueName);
  session = step(session, { type: 'switch', name: rescueName });
  locations();
  for (const [name, text] of Object.entries(session.current.worktree)) {
    assert.equal(await readFile(join(actual, name), 'utf8'), text);
    assert.equal(git('show', ':' + name) + '\n', text);
  }
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD@{1}'), base);
  assert.equal(git('rev-parse', 'HEAD@{2}'), last);
  git('switch', 'main');
  session = step(session, { type: 'switch', name: 'main' });
  locations();
  assert.equal(git('rev-list', '--count', 'main..' + rescueName), '2');
});
