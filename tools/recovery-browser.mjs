import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { base, last } from '../recovery/model.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const project = fileURLToPath(new URL('../', import.meta.url));
const captures = process.env.BRANCHGLASS_SCREENSHOT_DIR;
const errors = [];
let server, browser;
async function baseURL() {
  if (process.env.BRANCHGLASS_TEST_URL) return process.env.BRANCHGLASS_TEST_URL;
  server = spawn(process.execPath, ['tools/serve.mjs'], {
    cwd: project,
    env: { ...process.env, PORT: '0' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(12000) });
  const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url);
  return url;
}
async function openLesson(context, url) {
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.locator('#openLessons').click();
  await page.getByRole('link', { name: /找回消失的提交/ }).click();
  await page.waitForSelector('#graph li');
  assert.equal(await page.locator('h1').innerText(), '找回消失的提交');
  return page;
}
async function capture(page, file) {
  if (!captures) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(captures, file), fullPage: true, animations: 'disabled' });
}
async function desktop(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1250, height: 920 }, locale: 'zh-CN' });
  try {
    const p = await openLesson(context, url),
      text = (id) => p.locator('#' + id).innerText();
    assert.match(await text('worktree'), /更换电池/);
    assert.equal(await p.locator('#graph li').count(), 4);
    await p.locator('#accident').click();
    assert.equal(await text('command'), 'git reset --hard HEAD~2');
    assert.equal(await p.locator('#graph li').count(), 2);
    assert.doesNotMatch(await text('worktree'), /radio.txt|松亭/);
    assert.match(await text('log-0'), /reset/);
    assert.match(await text('log-1'), new RegExp(last.slice(0, 7)));
    await p.locator('#includeLog').check();
    assert.equal(await p.locator('#graph li').count(), 4);
    assert.equal(await p.getByText('仅记录可见', { exact: true }).count(), 2);
    // Pin just the earlier lost commit; the radio file must still be missing.
    await p.locator('#log-2').click();
    assert.doesNotMatch(await text('snapshot'), /radio.txt/);
    await p.locator('#branch').click();
    await p.locator('#rescue').click();
    await p.locator('#verify').click();
    assert.match(await text('message'), /1 次提交/);
    assert.doesNotMatch(await text('worktree'), /radio.txt/);
    await p.locator('#undo').click();
    await p.locator('#undo').click();
    assert.equal(await p.locator('#rescue').isDisabled(), true);
    await p.locator('#target').fill('HEAD@{400}');
    await p.locator('#target').press('Enter');
    assert.match(await text('message'), /找不到/);

    await p.locator('#log-0').focus();
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('#target').inputValue(), last);
    assert.equal(await p.evaluate(() => document.activeElement.id), 'log-1');
    assert.match(await text('snapshot'), /松亭避雨点/);
    assert.match(await text('snapshot'), /呼号：青瓦/);
    const logRows = await p.locator('#log li').count();
    await p.locator('#branch').click();
    assert.equal(await text('command'), 'git branch rescue-route ' + last.slice(0, 7));
    assert.equal(await p.locator('#redo').isDisabled(), true);
    assert.equal(await p.locator('#log li').count(), logRows);
    assert.doesNotMatch(await text('worktree'), /radio.txt/);
    assert.match(await text('resultTitle'), /2 \/ 2/);
    await p.locator('#rescue').click();
    await p.locator('#verify').click();
    assert.match(await text('message'), /核对通过/);
    assert.match(await text('worktree'), /呼号：青瓦/);
    assert.doesNotMatch(await text('worktree'), /更换电池/);
    assert.match(await text('log-1'), new RegExp(base.slice(0, 7)));
    assert.match(await text('log-2'), new RegExp(last.slice(0, 7)));
    await capture(p, 'recovery-desktop.png');
    await p.locator('#main').click();
    assert.doesNotMatch(await text('worktree'), /radio.txt/);
    await p.locator('#undo').click();
    assert.match(await text('workBranch'), /rescue-route/);
    await p.locator('#redo').click();
    assert.match(await text('workBranch'), /main/);
  } finally {
    await context.close();
  }
}
async function mobile(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  try {
    const p = await openLesson(context, url);
    await p.locator('#accident').tap();
    await p.locator('#log-1').tap();
    await p.locator('#branch').tap();
    await p.locator('#rescue').tap();
    await p.locator('#verify').tap();
    assert.match(await p.locator('#message').innerText(), /核对通过/);
    await capture(p, 'recovery-mobile.png');
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 844 });
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        'fits ' + width + ' CSS pixels',
      );
      assert.equal(
        await p.locator('#target').evaluate((i) => i.getBoundingClientRect().width > 100),
        true,
      );
    }
    await p.locator('details summary').tap();
    assert.match(await p.locator('details').innerText(), /90 天/);
  } finally {
    await context.close();
  }
}
try {
  const url = await baseURL();
  if (captures) await mkdir(captures, { recursive: true });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.BROWSER_BIN || undefined,
  });
  await desktop(browser, url);
  await mobile(browser, url);
  assert.deepEqual(errors, []);
  console.log(
    'PASS recovery lesson: native navigation, partial and full rescue, moving HEAD selectors, keyboard, touch and undo/redo.',
  );
} finally {
  try {
    await browser?.close();
  } finally {
    server?.kill();
  }
}
