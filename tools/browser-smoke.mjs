import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getStatus, importSession } from '../lib/git.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const screenDir = process.env.BRANCHGLASS_SCREENSHOT_DIR;
const errors = [];
let server;
let browser;

async function getBaseURL() {
  if (process.env.BRANCHGLASS_TEST_URL) return process.env.BRANCHGLASS_TEST_URL;
  server = spawn(process.execPath, [join(root, 'tools', 'serve.mjs')], {
    cwd: root, env: { ...process.env, PORT: '0' }, windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url, 'The local server must report its bound address');
  return url;
}

async function openPage(context, url) {
  const page = await context.newPage();
  page.setDefaultTimeout(6_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('#graph [data-commit-id]').first().waitFor();
  return page;
}

async function capture(page, name) {
  if (!screenDir) return;
  await mkdir(screenDir, { recursive: true });
  await page.screenshot({ path: join(screenDir, name), fullPage: true, animations: 'disabled' });
}

async function selectLesson(page, title) {
  await page.locator('#openLessons').click();
  await page.locator('#lessonChoices button').filter({ hasText: title }).click();
  assert.equal(await page.locator('#lessonTitle').textContent(), title);
}

async function download(page) {
  const event = page.waitForEvent('download');
  await page.locator('#saveSession').click();
  const file = await event;
  assert.equal(await file.failure(), null);
  assert.match(file.suggestedFilename(), /^branchglass-[a-z]+\.json$/);
  return readFile(await file.path(), 'utf8');
}

async function inspect(page) {
  return importSession(await download(page)).repo;
}

const tip = repo => repo.commits[repo.branches[repo.head]];

async function upload(page, text) {
  const event = page.waitForEvent('filechooser');
  await page.locator('#loadSession').click();
  await (await event).setFiles({ name: 'exercise.json', mimeType: 'application/json', buffer: Buffer.from(text) });
}

async function fieldDialog(page, trigger, value) {
  await page.locator(trigger).click();
  await page.locator('#actionText').fill(value);
  await page.locator('#actionConfirm').click();
  await page.locator('#actionDialog').waitFor({ state: 'hidden' });
}

async function saveText(page, value) {
  await page.locator('#textEditor').fill(value);
  await page.locator('#saveEdit').click();
}

async function saveCommit(page, message) {
  await page.locator('#commitMsg').fill(message);
  await page.locator('#commit').click();
  assert.equal(await page.locator('#inspectTitle').textContent(), message);
}

async function optionalAxe(page, state) {
  if (!process.env.AXE_CORE_PATH) return;
  await page.addScriptTag({path: process.env.AXE_CORE_PATH});
  const findings = await page.evaluate(async () => {
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
    const results = await window.axe.run(document, {runOnly: {type: 'tag', values: tags}});
    return results.violations.map(rule => [rule.id, rule.nodes.map(node => node.target)]);
  });
  assert.deepEqual(findings, [], state + ' contains automatic WCAG findings');
}

async function checkGraphKeyboard(page) {
  await optionalAxe(page, 'commit graph');
  for (const button of await page.locator('#graph [data-commit-id]').all()) {
    const visual = await button.locator('text').allTextContents();
    assert.equal(await button.getAttribute('aria-label'), visual.filter(Boolean).join(' '));
    assert.ok((await button.getAttribute('aria-description')).includes(await button.getAttribute('data-commit-id')));
  }
  const selected = await page.locator('#inspectId').textContent();
  const tabStop = page.locator('#graph [tabindex="0"]');
  assert.equal(await tabStop.count(), 1);
  await tabStop.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#inspectTitle').textContent(), 'Initial commit');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.commitId),
    await page.locator('#inspectId').textContent());
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#inspectId').textContent(), selected);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#inspectTitle').textContent(), '采风组：改到操场');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#inspectTitle').textContent(), 'Initial commit');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#inspectId').textContent(), selected);
}

async function checkGuidedMerge(page) {
  assert.match(await page.locator('#lessonTitle').textContent(), /同一行/);
  await capture(page, 'desktop-start.png');
  await checkGraphKeyboard(page);
  await page.locator('#guided').click();
  const panel = page.locator('#conflictPanel');
  await panel.waitFor();
  assert.deepEqual(await panel.locator('.side pre').allTextContents(), ['集合地点：图书馆', '集合地点：操场']);
  assert.equal(await page.locator('#branchSelect').isDisabled(), true);
  await page.locator('#guided').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'conflictPanel');
  await capture(page, 'desktop-conflict.png');
  await page.locator('#abort').click();
  assert.equal(await panel.isHidden(), true);
  assert.equal(await page.locator('#steps .done').count(), 0);
  await page.locator('#guided').click();
  // Both preset resolutions can be undone before choosing a manual resolution.
  for (const [side, text] of [[0, '集合地点：图书馆'], [1, '集合地点：操场']]) {
    await panel.locator('.side button').nth(side).click();
    assert.equal((await inspect(page)).index['集合地点.txt'], text);
    await page.locator('#undo').click();
    assert.equal(await panel.locator('.side').count(), 2);
  }
  await panel.locator('summary').click();
  const text = '先到图书馆，再去操场。';
  await panel.locator('textarea').fill(text);
  await panel.getByRole('button', { name: '采用手动内容' }).click();
  await page.locator('#guided').click();
  assert.equal(await page.locator('#steps .done').count(), 3);
  assert.match(await page.locator('#lessonHint').textContent(), /完成/);
  assert.equal(await page.locator('#inspectParents button').count(), 2);
  const repo = await inspect(page);
  assert.equal(tip(repo).tree['集合地点.txt'], text);
  assert.equal(tip(repo).parents.length, 2);
  await page.locator('#undo').click();
  assert.equal(await panel.isVisible(), true);
  await page.locator('#redo').click();
  assert.equal(await panel.isHidden(), true);
  assert.equal(await page.locator('#steps .done').count(), 3);
}

async function checkStaging(page) {
  await selectLesson(page, '只提交已经选好的修改');
  await page.locator('#guided').click();
  const staged = await inspect(page);
  assert.deepEqual(getStatus(staged).staged, ['路线.txt']);
  assert.deepEqual(getStatus(staged).unstaged, ['集合地点.txt']);
  await page.locator('#guided').click();
  assert.equal(await page.locator('#steps .done').count(), 2);
  const repo = await inspect(page);
  assert.equal(tip(repo).tree['路线.txt'], '东门 → 图书馆 → 北门');
  assert.equal(tip(repo).tree['集合地点.txt'], '九点集合');
  assert.equal(repo.working['集合地点.txt'], '十点集合');
}

async function checkFastForward(page) {
  await selectLesson(page, '让主分支追上新路线');
  const before = await inspect(page);
  assert.notEqual(before.branches.main, before.branches.route);
  const count = await page.locator('#graph [data-commit-id]').count();
  await page.locator('#guided').click();
  assert.equal(await page.locator('#graph [data-commit-id]').count(), count);
  assert.equal(await page.locator('#steps .done').count(), 1);
  const after = await inspect(page);
  assert.equal(after.branches.main, before.branches.route);
  assert.equal(after.branches.main, after.branches.route);
}

async function checkFreeWork(page) {
  await selectLesson(page, '自由实验');
  const file = '路线草稿.md';
  await fieldDialog(page, '#newFile', file);
  await saveText(page, '车站\n');
  await page.locator('#stageFile').click();
  await saveText(page, '车站\n图书馆\n');
  await saveCommit(page, '记录第一站');
  const first = await inspect(page);
  assert.equal(tip(first).tree[file], '车站\n');
  assert.equal(first.working[file], '车站\n图书馆\n');
  await fieldDialog(page, '#addBranch', 'review/route');
  await page.locator('#branchSelect').selectOption('review/route');
  await page.locator('#files button').filter({ hasText: file }).click();
  await page.locator('#stageFile').click();
  await saveCommit(page, '加入图书馆');
  await page.locator('#branchSelect').selectOption('main');
  await page.locator('#files button').filter({ hasText: 'README.md' }).click();
  await saveText(page, '# 路线说明\n');
  await page.locator('#stageFile').click();
  await saveCommit(page, '写出说明');
  await page.locator('#chooseMerge').click();
  await page.locator('#actionSelect').selectOption('review/route');
  await page.locator('#actionConfirm').click();
  const merged = await inspect(page);
  assert.equal(tip(merged).parents.length, 2);
  assert.equal(tip(merged).tree[file], '车站\n图书馆\n');
  assert.equal(tip(merged).tree['README.md'], '# 路线说明\n');
  await page.locator('#files button').filter({ hasText: file }).click();
  await page.locator('#deleteFile').click();
  await page.locator('#stageFile').click();
  await page.locator('#unstageFile').click();
  assert.ok(getStatus(await inspect(page)).unstaged.includes(file));
  await page.locator('#undo').click();
  return download(page);
}

async function checkPendingDraft(page) {
  await page.locator('#files button').filter({ hasText: 'README.md' }).click();
  await saveText(page, 'saved working tree');
  await page.locator('#textEditor').fill('pending draft');
  // Some interfaces disable staging during a draft; others stage the last
  // saved version. Neither should replace the text currently being edited.
  if (await page.locator('#stageFile').isEnabled()) {
    await page.locator('#stageFile').click();
    assert.equal((await inspect(page)).index['README.md'], 'saved working tree');
  }
  assert.equal(await page.locator('#textEditor').inputValue(), 'pending draft', 'Staging must preserve a pending draft');
  assert.equal(await page.locator('#saveEdit').isEnabled(), true);
  await page.reload();
  await page.locator('#files button').filter({ hasText: 'README.md' }).click();
  assert.equal(await page.locator('#textEditor').inputValue(), 'pending draft');
  assert.equal(await page.locator('#fileStatus').textContent(), '编辑未保存');
  assert.equal((await inspect(page)).working['README.md'], 'saved working tree');
}

async function checkPersistence(page, saved) {
  await page.reload();
  await page.locator('#graph [data-commit-id]').first().waitFor();
  assert.deepEqual(JSON.parse(await download(page)), JSON.parse(saved));
  assert.equal(await page.locator('#redo').isEnabled(), true);
  await upload(page, '{"format":"branchglass","version":-1}');
  await page.locator('#feedback.error').waitFor();
  assert.match(await page.locator('#feedback').textContent(), /导入失败/);
  assert.deepEqual(JSON.parse(await download(page)), JSON.parse(saved));
  await selectLesson(page, '让主分支追上新路线');
  assert.equal(await page.locator('#steps .done').count(), 1);
  await upload(page, saved);
  await page.getByText('已在自由实验中恢复进度。', { exact: true }).waitFor();
  assert.deepEqual(JSON.parse(await download(page)), JSON.parse(saved));
  assert.equal(await page.locator('#redo').isEnabled(), true);
  await page.locator('#redo').click();
  assert.equal(await page.locator('#redo').isEnabled(), false);
}

async function fits(page, message) {
  const size = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(size[0] <= size[1] + 1, `${message}: page width ${size[0]}, viewport ${size[1]}`);
}

async function checkPhone(url) {
  for (const viewport of [{ width: 360, height: 780 }, { width: 740, height: 360 }]) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });
    try {
      const page = await openPage(context, url);
      await fits(page, 'Initial app');
      await checkGraphKeyboard(page);
      await page.locator('#help').focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#helpDialog').isVisible(), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'help');
      await page.locator('#guided').click();
      await fits(page, 'Conflict choices');
      await capture(page, `mobile-conflict-${viewport.width}.png`);
      await selectLesson(page, '自由实验');
      await fieldDialog(page, '#newFile', 'x'.repeat(120) + '.md');
      await fits(page, 'Long accepted file path');
      await capture(page, `mobile-long-path-${viewport.width}.png`);
      const branch = 'x'.repeat(75);
      await fieldDialog(page, '#addBranch', branch);
      await page.locator('#branchSelect').selectOption(branch);
      await page.locator('.history summary').click();
      await fits(page, 'Long branch and visible history');
    } finally {
      await context.close();
    }
  }
}

try {
  let chromium;
  try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); }
  catch (cause) { throw new Error('Install optional Playwright or set PLAYWRIGHT_MODULE.', { cause }); }
  const url = await getBaseURL();
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_BIN || undefined });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
  const page = await openPage(context, url);
  await checkGuidedMerge(page); console.log('PASS merge choices, abort, manual resolution, undo and redo');
  await checkStaging(page); console.log('PASS staged versus working contents');
  await checkFastForward(page); console.log('PASS fast-forward reuses the existing tip');
  const saved = await checkFreeWork(page); console.log('PASS file edits, partial staging, branches, clean merge and deletion');
  await checkPersistence(page, saved); console.log('PASS downloads, invalid import, import round-trip and reload');
  await checkPhone(url); console.log('PASS portrait, landscape, long paths, graph keyboard and dialog focus');
  await checkPendingDraft(page); console.log('PASS staging preserves unsubmitted editor text');
  assert.deepEqual(errors, []);
} finally {
  try { await browser?.close(); } finally { server?.kill(); }
}
