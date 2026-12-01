import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyAction, createSession, exportSession, getStatus, importSession, isAncestor, mergeBase } from '../lib/git.mjs';

const edit = (path, content) => ({ type: 'edit', path, content });
const stage = path => ({ type: 'stage', path });
const commit = message => ({ type: 'commit', message });
const branch = name => ({ type: 'branch', name });
const checkout = name => ({ type: 'switch', name });
const merge = name => ({ type: 'merge', name });
const sequence = (session, ...actions) => actions.reduce(applyAction, session);
const head = repo => repo.commits[repo.branches[repo.head]];
const save = (path, text, message) => [edit(path, text), stage(path), commit(message)];

test('staging copies content; unstage, delete and commit keep independent snapshots', () => {
  const original = { 'letter.txt': 'one' };
  const session = createSession(original);
  original['letter.txt'] = 'external mutation';
  assert.equal(session.repo.working['letter.txt'], 'one');
  let next = sequence(session, edit('letter.txt', 'two'), stage('letter.txt'), edit('letter.txt', 'three'));
  assert.deepEqual(getStatus(next.repo), { staged: ['letter.txt'], unstaged: ['letter.txt'], conflicts: [] });
  next = applyAction(next, commit('keep two'));
  assert.equal(head(next.repo).tree['letter.txt'], 'two');
  assert.equal(next.repo.working['letter.txt'], 'three');
  next = sequence(next, { type: 'delete', path: 'letter.txt' }, stage('letter.txt'), { type: 'unstage', path: 'letter.txt' });
  assert.deepEqual(next.repo.working, {});
  assert.deepEqual(next.repo.index, { 'letter.txt': 'two' });
  next = sequence(next, stage('letter.txt'), commit('remove'));
  assert.deepEqual(head(next.repo).tree, {});
  assert.throws(() => { session.repo.working['letter.txt'] = 'mutate'; }, TypeError);
  assert.throws(() => { head(next.repo).parents.push('oops'); }, TypeError);
  assert.throws(() => applyAction(next, commit('empty')), /Stage a change/);
});

test('unchanged paths carry local changes on switch; overwritten paths are refused', () => {
  let session = createSession({ a: 'original', other: 'base' });
  session = sequence(session, branch('next'), checkout('next'), ...save('a', 'target', 'target'), checkout('main'),
    edit('a', 'local'));
  assert.throws(() => applyAction(session, checkout('next')), /overwrite.*a/);
  assert.equal(session.repo.head, 'main');
  session = sequence(session, edit('a', 'original'), edit('other', 'staged'), stage('other'),
    edit('other', 'unstaged'), checkout('next'));
  assert.deepEqual(session.repo.working, { a: 'target', other: 'unstaged' });
  assert.deepEqual(session.repo.index, { a: 'target', other: 'staged' });
});

test('commit IDs are deterministic and incorporate file values, messages and ordered parents', () => {
  const one = createSession({ b: 'B', a: 'A' });
  const two = createSession({ a: 'A', b: 'B' });
  assert.equal(head(one.repo).id, head(two.repo).id);
  const left = sequence(one, ...save('a', 'edit', 'a'));
  const right = sequence(two, ...save('a', 'edit', 'b'));
  assert.notEqual(head(left.repo).id, head(right.repo).id);
  assert.match(head(left.repo).id, /^[0-9a-f]{16}$/);
});

test('fast-forward, already-up-to-date and automatic three-way merge have distinct DAGs', () => {
  const initial = createSession({ base: 'B' });
  const advanced = sequence(initial, branch('side'), checkout('side'), ...save('one', '1', 'one'));
  const root = head(initial.repo).id;
  const sideTip = head(advanced.repo).id;
  const forwarded = sequence(advanced, checkout('main'), merge('side'));
  assert.equal(head(forwarded.repo).id, sideTip);
  assert.equal(Object.keys(forwarded.repo.commits).length, 2);
  assert.equal(applyAction(forwarded, merge('side')), forwarded);
  const onMain = sequence(advanced, checkout('main'), ...save('two', '2', 'two'));
  const mainTip = head(onMain.repo).id;
  const result = applyAction(onMain, merge('side'));
  assert.deepEqual(head(result.repo).parents, [mainTip, sideTip]);
  assert.deepEqual(head(result.repo).tree, { base: 'B', one: '1', two: '2' });
  assert.equal(result.repo.merge, null);
  assert.equal(mergeBase(result.repo, mainTip, sideTip), root);
  assert.ok(isAncestor(result.repo, root, mainTip));
  assert.ok(isAncestor(result.repo, sideTip, head(result.repo).id));
  assert.ok(!isAncestor(result.repo, mainTip, sideTip));
  assert.deepEqual(getStatus(result.repo), { staged: [], unstaged: [], conflicts: [] });
});

function conflictFixture() {
  return sequence(createSession({ note: 'base\n' }), branch('side'),
    ...save('note', 'local\n', 'local'), checkout('side'),
    { type: 'delete', path: 'note' }, stage('note'), commit('removed'), checkout('main'), merge('side'));
}

test('modify/delete preserves null and empty-string decisions and records both parents', () => {
  const conflicted = conflictFixture();
  const { repo } = conflicted;
  assert.deepEqual(repo.merge.conflicts.note, { base: 'base\n', ours: 'local\n', theirs: null });
  assert.equal(repo.working.note, 'local\n');
  assert.ok(!Object.hasOwn(repo.index, 'note'));
  assert.deepEqual(getStatus(repo), { staged: [], unstaged: [], conflicts: ['note'] });
  assert.throws(() => applyAction(conflicted, commit('premature')), /Resolve every conflict/);
  for (const [choice, content, tree] of [
    ['ours', undefined, { note: 'local\n' }], ['theirs', undefined, {}],
    ['manual', '', { note: '' }], ['manual', null, {}],
  ]) {
    const resolved = applyAction(conflicted, { type: 'resolve', path: 'note', choice, content });
    assert.ok(resolved.repo.merge);
    assert.deepEqual(resolved.repo.merge.conflicts, {});
    const merged = applyAction(resolved, commit('verified merge'));
    assert.deepEqual(head(merged.repo).parents, [repo.merge.ours, repo.merge.theirs]);
    assert.deepEqual(head(merged.repo).tree, tree);
    assert.deepEqual(merged.repo.working, tree);
  }
  const aborted = sequence(conflicted, { type: 'resolve', path: 'note', choice: 'theirs' }, { type: 'abort' });
  assert.equal(aborted.repo.merge, null);
  assert.deepEqual(aborted.repo.working, head(repo).tree);
  assert.equal(head(aborted.repo).id, head(repo).id);
});

test('history validates and replays pending conflicts and restores a redo cursor', () => {
  const session = conflictFixture();
  const resolved = applyAction(session, { type: 'resolve', path: 'note', choice: 'manual', content: 'joined' });
  const paused = applyAction(resolved, { type: 'undo' });
  const imported = importSession(exportSession(paused));
  assert.deepEqual(imported.repo, session.repo);
  assert.deepEqual(applyAction(imported, { type: 'redo' }).repo, resolved.repo);
  const newHistory = applyAction(imported, { type: 'abort' });
  assert.equal(newHistory.future.length, 0);
  assert.equal(applyAction(newHistory, { type: 'redo' }), newHistory);
  const invalid = JSON.parse(exportSession(paused));
  invalid.actions.push({ type: 'undo' });
  assert.throws(() => importSession(JSON.stringify(invalid)), /History controls/);
  assert.throws(() => importSession('{"format":"branchglass","version":2}'), /Invalid/);
  assert.throws(() => importSession('not JSON'));
});

test('conflict marker text may contain two full-size versions until each file is resolved', () => {
  const ours = 'x'.repeat(16_384);
  const theirs = 'y'.repeat(16_384);
  const state = sequence(createSession({ a: 'first', b: 'second' }), branch('side'),
    edit('a', ours), edit('b', ours), stage('a'), stage('b'), commit('ours'), checkout('side'),
    edit('a', theirs), edit('b', theirs), stage('a'), stage('b'), commit('theirs'), checkout('main'), merge('side'));
  assert.deepEqual(getStatus(state.repo).conflicts, ['a', 'b']);
  assert.ok(state.repo.working.a.length > 2 * 16_384);
  const resolved = sequence(state, { type: 'resolve', path: 'a', choice: 'ours' },
    { type: 'resolve', path: 'b', choice: 'theirs' }, commit('join'));
  assert.deepEqual(head(resolved.repo).tree, { a: ours, b: theirs });
});

test('regular paths are validated; file and folder collisions cannot silently discard changes', () => {
  const session = createSession();
  for (const path of ['../x', '.git/config', '/abs', 'trail/', 'a//b', 'a/constructor', 'C:\\bad']) {
    assert.throws(() => applyAction(session, edit(path, 'bad')), /relative/);
  }
  for (const name of ['HEAD', 'a..b', 'a.lock', 'bad name', 'x@y@{z', '/a', '__proto__']) {
    assert.throws(() => applyAction(session, branch(name)), /branch name/);
  }
  const withDir = applyAction(session, edit('src/app.js', 'ok'));
  assert.throws(() => applyAction(withDir, edit('src', 'overlap')), /both a file/);
  const nested = sequence(session, branch('work/a'));
  assert.throws(() => applyAction(nested, branch('work')), /in use/);
  const names = createSession({ toString: 'tracked' });
  assert.equal(head(names.repo).tree.toString, 'tracked');
});

const gitInstalled = !spawnSync('git', ['--version'], { windowsHide: true }).error;

test('actual Git agrees on staged content, fast-forward, merge conflict stages, parent order and ancestry', {
  skip: gitInstalled ? false : 'The Git executable is required for this integration comparison.',
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 'branchglass-git-'));
  function git(args, expectedCode = 0) {
    const result = spawnSync('git', ['-c', 'user.name=Model Test', '-c', 'user.email=model@example.invalid',
      '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=disabled-hooks', ...args],
    { cwd: dir, windowsHide: true, encoding: 'utf8', env: { ...process.env,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, '.git', 'absent-global-config') } });
    assert.equal(result.status, expectedCode, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  }
  const split0 = text => text.split('\0').filter(Boolean);
  function compare(repo) {
    const tracked = split0(git(['ls-tree', '--name-only', '-rz', 'HEAD']));
    const committed = Object.fromEntries(tracked.map(path => [path, git(['show', `HEAD:${path}`])]));
    assert.deepEqual(head(repo).tree, committed);
    assert.equal(repo.head, git(['branch', '--show-current']).trim());
    const entries = split0(git(['ls-files', '--stage', '-z'])).map(line => /^(\d+) ([a-f0-9]+) (\d)\t([\s\S]+)$/.exec(line));
    const index = Object.fromEntries(entries.filter(match => match[3] === '0')
      .map(match => [match[4], git(['show', `:${match[4]}`])]));
    assert.deepEqual(repo.index, index);
    const untracked = split0(git(['ls-files', '--others', '--exclude-standard', '-z']));
    const files = [...new Set([...tracked, ...entries.map(match => match[4]), ...untracked])].filter(f => existsSync(join(dir, f)));
    assert.deepEqual(repo.working, Object.fromEntries(files.map(path => [path, readFileSync(join(dir, path), 'utf8')])));
  }
  try {
    git(['init', '-q', '-b', 'main']);
    writeFileSync(join(dir, 'note'), 'baseline\n');
    git(['add', 'note']);
    git(['commit', '-qm', 'Initial commit']);
    let model = createSession({ note: 'baseline\n' });
    compare(model.repo);
    git(['branch', 'topic']);
    git(['switch', '-q', 'topic']);
    writeFileSync(join(dir, 'note'), 'staged\n');
    git(['add', 'note']);
    writeFileSync(join(dir, 'note'), 'later\n');
    model = sequence(model, branch('topic'), checkout('topic'), edit('note', 'staged\n'), stage('note'), edit('note', 'later\n'));
    compare(model.repo);
    git(['commit', '-qm', 'staged edit']);
    model = applyAction(model, commit('staged edit'));
    compare(model.repo);
    writeFileSync(join(dir, 'note'), 'staged\n');
    git(['switch', '-q', 'main']);
    git(['merge', '--ff-only', 'topic']);
    model = sequence(model, edit('note', 'staged\n'), checkout('main'), merge('topic'));
    compare(model.repo);
    assert.equal(Object.keys(model.repo.commits).length, Number(git(['rev-list', '--count', 'HEAD'])));
    writeFileSync(join(dir, 'note'), 'local\n');
    git(['commit', '-qam', 'local edit']);
    model = sequence(model, ...save('note', 'local\n', 'local edit'));
    git(['switch', '-q', 'topic']);
    writeFileSync(join(dir, 'note'), 'incoming\n');
    git(['commit', '-qam', 'incoming edit']);
    git(['switch', '-q', 'main']);
    model = sequence(model, checkout('topic'), ...save('note', 'incoming\n', 'incoming edit'), checkout('main'));
    git(['merge', '--no-edit', 'topic'], 1);
    model = applyAction(model, merge('topic'));
    compare(model.repo);
    for (const [name, number] of [['base', 1], ['ours', 2], ['theirs', 3]]) {
      assert.equal(model.repo.merge.conflicts.note[name], git(['show', `:${number}:note`]));
    }
    git(['merge', '--abort']);
    model = applyAction(model, { type: 'abort' });
    compare(model.repo);
    git(['merge', '--no-edit', 'topic'], 1);
    writeFileSync(join(dir, 'note'), 'both\n');
    git(['add', 'note']);
    git(['commit', '-qm', 'join']);
    model = sequence(model, merge('topic'), { type: 'resolve', path: 'note', choice: 'manual', content: 'both\n' }, commit('join'));
    compare(model.repo);
    const parents = head(model.repo).parents;
    for (const [i, parent] of parents.entries()) {
      assert.equal(model.repo.commits[parent].message, git(['show', '-s', '--format=%s', `HEAD^${i+1}`]).trim());
      assert.ok(isAncestor(model.repo, parent, head(model.repo).id));
      git(['merge-base', '--is-ancestor', `HEAD^${i+1}`, 'HEAD']);
    }
    const shared = git(['merge-base', 'HEAD^1', 'HEAD^2']).trim();
    assert.equal(model.repo.commits[mergeBase(model.repo, ...parents)].message, git(['show', '-s', '--format=%s', shared]).trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
