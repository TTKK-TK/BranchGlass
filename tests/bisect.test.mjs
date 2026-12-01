import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAncestor } from '../lib/git.mjs';
import { analyzeBisect, createBisect, createShippingLab, markBisect, testShipping, undoBisect } from '../lib/bisect.mjs';

function linear(count = 9) {
  const commits = {};
  for (let i = 0; i < count; i++) {
    const id = 'c' + String(i);
    commits[id] = { id, parents: i ? ['c' + (i - 1)] : [], message: 'change ' + i, tree: {} };
  }
  return { commits, branches: { main: 'c' + (count - 1) }, head: 'main' };
}

test('eight linear candidates split 4/4 then 2/2; verdict history is reversible', () => {
  const repo = linear(), initial = createBisect(repo, { good: 'c0', bad: 'c8' });
  const before = analyzeBisect(repo, initial);
  assert.deepEqual(before.next, { id: 'c4', ifGood: 4, ifBad: 4 });
  const tested = markBisect(repo, initial, 'c4', 'bad');
  assert.deepEqual(analyzeBisect(repo, tested).next, { id: 'c2', ifGood: 2, ifBad: 2 });
  assert.deepEqual(undoBisect(tested), initial);
  assert.deepEqual(initial.tests, []);
  assert.throws(() => createBisect(repo, { good: 'c8', bad: 'c0' }), /祖先/u);
  assert.throws(() => markBisect(repo, initial, 'c0', 'good'), /标记/u);
});

test('the retained hypothesis set is correct for every possible culprit in the sample merge DAG', () => {
  const lab = createShippingLab(), first = createBisect(lab.repo, lab);
  const possible = analyzeBisect(lab.repo, first).candidates;
  assert.ok(Object.values(lab.repo.commits).some(c => c.parents.length === 2));
  for (const culprit of possible) {
    let state = first, steps = 0;
    while (analyzeBisect(lab.repo, state).next) {
      const { next, candidates } = analyzeBisect(lab.repo, state);
      assert.ok(candidates.includes(culprit));
      const bad = isAncestor(lab.repo, culprit, next.id);
      state = markBisect(lab.repo, state, next.id, bad ? 'bad' : 'good');
      assert.equal(analyzeBisect(lab.repo, state).candidates.length, bad ? next.ifBad : next.ifGood);
      assert.ok(++steps < possible.length);
    }
    assert.equal(analyzeBisect(lab.repo, state).culprit, culprit);
  }
});

test('skipped versions remain candidates; undo restores a useful test', () => {
  const repo = linear(4);
  let session = createBisect(repo, { good: 'c0', bad: 'c3' });
  session = markBisect(repo, session, 'c1', 'good');
  session = markBisect(repo, session, 'c2', 'skip');
  const view = analyzeBisect(repo, session);
  assert.equal(view.phase, 'ambiguous');
  assert.deepEqual(view.candidates, ['c2', 'c3']);
  assert.equal(view.next, null);
  assert.equal(view.culprit, null);
  assert.equal(analyzeBisect(repo, undoBisect(session)).next.id, 'c2');
});

test('running the actual shipping check locates the threshold change on the side branch', () => {
  const lab = createShippingLab(), { repo } = lab;
  let state = createBisect(repo, lab);
  const sizes = [];
  for (;;) {
    const result = analyzeBisect(repo, state);
    sizes.push(result.candidates.length);
    if (!result.next) {
      assert.equal(repo.commits[result.culprit].message, '更新满额判断');
      assert.equal(testShipping(repo, repo.commits[result.culprit].parents[0]).verdict, 'good');
      assert.deepEqual(testShipping(repo, result.culprit).cases.map(t => t.actual), [600, 600, 0]);
      break;
    }
    state = markBisect(repo, state, result.next.id, testShipping(repo, result.next.id).verdict);
  }
  assert.deepEqual(sizes, [8, 4, 2, 1]);
});

const hasGit = spawnSync('git', ['--version'], { windowsHide: true }).status === 0;
test('native Git independently scores pivots and identifies the same first bad commit on linear and merge histories',
  { skip: hasGit ? false : 'Git is not installed; pure-JS tests still ran' }, () => {
    const root = resolve(tmpdir());
    const dir = mkdtempSync(join(root, 'branchglass-bisect-'));
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'empty-global'),
      GIT_AUTHOR_NAME: 'Sample', GIT_AUTHOR_EMAIL: 'sample@example.invalid',
      GIT_COMMITTER_NAME: 'Sample', GIT_COMMITTER_EMAIL: 'sample@example.invalid',
      GIT_AUTHOR_DATE: '2001-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z', LC_ALL: 'C', LANG: 'C' };
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
      delete env[key];
    }
    function git(args, input) {
      const child = spawnSync('git', args, { cwd: dir, input, env, encoding: 'utf8', windowsHide: true });
      assert.equal(child.status, 0, child.stderr || child.stdout);
      return child.stdout.trim();
    }
    try {
      git(['init', '-q', '-b', 'main']);
      const lab = createShippingLab();
      const examples = [
        { repo: linear(), good: 'c0', bad: 'c8', culprit: 'c5' },
        { ...lab, culprit: Object.values(lab.repo.commits).find(c => c.message === '更新满额判断').id },
      ];
      for (const example of examples) {
        const { repo, good, bad, culprit } = example;
        const mapping = new Map();
        function write(id) {
          if (mapping.has(id)) return mapping.get(id);
          const c = repo.commits[id];
          const parentArgs = c.parents.flatMap(parent => ['-p', write(parent)]);
          const defective = example === examples[0] ? Number(id.slice(1)) >= 5 : testShipping(repo, id).verdict === 'bad';
          const blob = git(['hash-object', '-w', '--stdin'], defective ? 'fail\n' : 'pass\n');
          const tree = git(['mktree'], '100644 blob ' + blob + '\tcheckout-test.txt\n');
          const oid = git(['commit-tree', tree, ...parentArgs, '-m', c.message]);
          mapping.set(id, oid);
          return oid;
        }
        write(bad);
        git(['update-ref', 'refs/heads/main', mapping.get(bad)]);
        const ranking = git(['rev-list', '--bisect-all', mapping.get(bad), '^' + mapping.get(good)]);
        const scores = new Map(ranking.split('\n').map(line => {
          const match = line.match(/^([a-f0-9]+).*dist=(\d+)/u);
          assert.ok(match, line);
          return [match[1], Number(match[2])];
        }));
        const view = analyzeBisect(repo, createBisect(repo, { good, bad }));
        for (const split of view.partitions.values()) assert.equal(scores.get(mapping.get(split.id)), Math.min(split.ifGood, split.ifBad));
        git(['bisect', 'start', '--no-checkout', mapping.get(bad), mapping.get(good)]);
        const idByObject = new Map([...mapping].map(([id, object]) => [object, id]));
        let state = createBisect(repo, { good, bad });
        let previousCount = mapping.size + 1;
        for (;;) {
          const badObject = git(['rev-parse', '--verify', 'refs/bisect/bad']);
          const goodObjects = git(['for-each-ref', '--format=%(objectname)', 'refs/bisect/good-*']).split(/\s+/u);
          assert.ok(goodObjects.includes(mapping.get(good)));
          const remaining = git(['rev-list', badObject, '--not', ...goodObjects]).split(/\s+/u);
          const expected = analyzeBisect(repo, state);
          assert.deepEqual(remaining.slice().sort(), expected.candidates.map(id => mapping.get(id)).sort());
          assert.ok(remaining.length < previousCount, 'Each native test must eliminate at least one candidate.');
          if (remaining.length === 1) {
            assert.equal(remaining[0], mapping.get(culprit));
            assert.equal(badObject, remaining[0]);
            assert.equal(expected.culprit, culprit);
            break;
          }
          previousCount = remaining.length;
          const oid = git(['rev-parse', 'BISECT_HEAD']);
          assert.ok(remaining.includes(oid), 'Git must select a remaining candidate.');
          const actual = git(['show', oid + ':checkout-test.txt']);
          assert.ok(['pass', 'fail'].includes(actual));
          const verdict = actual === 'fail' ? 'bad' : 'good';
          state = markBisect(repo, state, idByObject.get(oid), verdict);
          git(['bisect', verdict, oid]);
        }
        git(['bisect', 'reset']);
      }
    } finally {
      assert.equal(dirname(dir), root);
      assert.ok(basename(dir).startsWith('branchglass-bisect-'));
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('headless browser can reproduce the regression, undo, resolve skipped ambiguity and navigate with the keyboard',
  { skip: process.env.BRANCHGLASS_BISECT_BROWSER === '1' ? false : 'Set BRANCHGLASS_BISECT_BROWSER=1 for browser verification' }, async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
    const root = fileURLToPath(new URL('../', import.meta.url));
    const server = spawn(process.execPath, [join(root, 'tools', 'serve.mjs')], {
      cwd: root, env: { ...process.env, PORT: '0' }, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    });
    let browser;
    try {
      const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
      const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
      assert.ok(origin);
      browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_BIN || undefined });
      const page = await browser.newPage({ viewport: { width: 1140, height: 820 } });
      const problems = [];
      page.on('pageerror', e => problems.push(e.message));
      await page.route('**/*', async route => {
        const request = route.request();
        if (new URL(request.url()).origin !== origin || request.method() !== 'GET') {
          problems.push('Unexpected request: ' + request.url());
          await route.abort();
        } else await route.continue();
      });
      await page.goto(origin + '/bisect/index.html');
      const count = () => page.locator('#candidates li').count();
      await page.locator('#graph [data-commit-id]').first().waitFor();
      assert.equal(await count(), 8);
      assert.match(await page.locator('#split').innerText(), /4.*4/u);
      await page.locator('#skip').click();
      assert.equal(await count(), 8);
      await page.locator('#undo').click();
      const pivot = await page.locator('#sha').innerText();
      await page.locator('#graph [tabindex="0"]').focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Enter');
      assert.notEqual(await page.locator('#sha').innerText(), pivot);
      await page.locator('#suggest').click();
      assert.equal(await page.locator('#sha').innerText(), pivot);
      const screenshots = process.env.BRANCHGLASS_BISECT_SCREENSHOTS;
      if (screenshots) mkdirSync(screenshots, { recursive: true });
      for (const expected of [4, 2, 1]) {
        await page.locator('#run').click();
        assert.equal(await page.locator('#cases tr').count(), 3);
        if (screenshots && expected === 4) await page.screenshot({ path: join(screenshots, 'bisect-desktop.png') });
        const fails = await page.locator('#cases tr.failed').count();
        await page.locator(fails ? '#bad' : '#good').click();
        assert.equal(await count(), expected);
      }
      assert.match(await page.locator('#progress').innerText(), /已定位/u);
      assert.match(await page.locator('#subject').innerText(), /更新满额判断/u);
      await page.locator('#reset').click();
      for (let i = 0; await page.locator('#skip').isEnabled(); i++) {
        assert.ok(i < 8);
        await page.locator('#skip').click();
      }
      assert.equal(await count(), 8);
      assert.match(await page.locator('#progress').innerText(), /不唯一/u);
      await page.locator('#undo').click();
      assert.ok(await page.locator('#skip').isEnabled());
      await page.locator('#reset').click();
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 820 });
        const dimensions = await page.evaluate(() => ({
          screen: document.documentElement.clientWidth, page: document.documentElement.scrollWidth,
          graph: document.querySelector('.graph-scroll').scrollWidth,
          graphBox: document.querySelector('.graph-scroll').clientWidth,
        }));
        assert.ok(dimensions.page <= dimensions.screen + 1, JSON.stringify(dimensions));
        assert.ok(dimensions.graph > dimensions.graphBox);
        if (screenshots && width === 390) await page.screenshot({ path: join(screenshots, 'bisect-mobile.png') });
      }
      assert.deepEqual(problems, []);
    } finally {
      try { await browser?.close(); } finally { server.kill(); }
    }
  });
