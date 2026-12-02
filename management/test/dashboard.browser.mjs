import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { chromium } from 'playwright';

// Exercise the real app with deterministic API fixtures; never use a live admin session.
const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({ root, configFile: false, cacheDir: resolve(root, '.test-artifacts/vite-dashboard'), plugins: [vue()], server: { host: '127.0.0.1', port: 0, fs: { allow: [resolve(root, '..')] } } });
await server.listen();
let browser;
try {
  const { createDefaultDiscussionContent } = await server.ssrLoadModule('/src/discussion-content.ts');
  const timestamp = '2026-11-04T04:30:00Z';
  const publishedQuestion = '线上首页正在展示的问题';
  const draftQuestion = '草稿里尚未发布的新问题';
  const publishedIssue = {
    id: 'issue-02', code: 'issue-02', label: 'ISSUE 02', labelRichText: '', month: 'Sep 2026', monthRichText: '', theme: '手指一根一根松开', themeRichText: '',
    question: draftQuestion, questionRichText: '', status: 'published', editVersion: 2,
    microVoiceTitle: null, microVoiceDuration: null, coverObjectKey: 'content/image/original.png', microVoiceObjectKey: null,
    homeBackgroundObjectKey: null, homeMetaRichText: '把目光放回日常', homeMetaFontSize: 16,
    homeMetaColor: '#40362f', homeCoverCaptionLeft: '人物纪实', homeCoverCaptionLeftRichText: '', homeCoverCaptionRight: '本期封面', homeCoverCaptionRightRichText: '',
    updatedAt: timestamp, publishedVersion: 1,
    publishedTheme: '手指一根一根松开', publishedQuestion, publishedLabelRichText: '', publishedMonthRichText: '', publishedThemeRichText: '', publishedQuestionRichText: '', publishedLabel: 'ISSUE 02', publishedMonth: 'Sep 2026',
    publishedCode: 'issue-02', publishedMicroVoiceTitle: null, publishedMicroVoiceDuration: null,
    publishedHomeMetaRichText: '把目光放回日常', publishedHomeMetaFontSize: 16, publishedHomeMetaColor: '#40362f',
    publishedHomeCoverCaptionLeft: '人物纪实', publishedHomeCoverCaptionLeftRichText: '', publishedHomeCoverCaptionRight: '本期封面', publishedHomeCoverCaptionRightRichText: '',
    draftContent: {
      discussion: createDefaultDiscussionContent(),
      sections: [{ id: 'issue-meta', type: 'issueMeta', order: 0, enabled: true, eyebrow: 'ISSUE 02', month: 'Sep 2026' }],
    },
  };
  const publishedHome = {
    issue: {
      code: 'issue-02', label: 'ISSUE 02', labelRichText: '', month: 'Sep 2026', monthRichText: '', theme: '手指一根一根松开', themeRichText: '', question: publishedQuestion, questionRichText: '',
      microVoiceTitle: null, microVoiceDuration: null, homeMetaRichText: '把目光放回日常', homeMetaFontSize: 16,
      homeMetaColor: '#40362f', homeCoverCaptionLeft: '人物纪实', homeCoverCaptionLeftRichText: '', homeCoverCaptionRight: '本期封面', homeCoverCaptionRightRichText: '', homeBackgroundUrl: '',
    },
    question: publishedQuestion, coverUrl: '', sections: [],
    microVoice: { title: '', duration: '', url: '', enabled: false }, publishedVersion: 1,
    modules: [
      { id: 'issue-meta', type: 'issueMeta', order: 0, enabled: true, eyebrow: 'ISSUE 02', month: 'Sep 2026', monthRichText: '<em>Sep 2026</em>', edition: 'AT THE WINDOW', introduction: '线上刊期介绍' },
      { id: 'question', type: 'question', order: 1, enabled: true, title: publishedQuestion },
    ],
  };
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const permissions = ['journal', 'contributions', 'observations', 'members', 'privacy', 'audit', 'discussion-reports'];
  let memberTotal = 1286;
  let slowRefresh = false;
  let failRefresh = false;
  let emptyAudit = false;
  let failMembers = false;
  let memberReadGate = null;
  let failCover = false;
  let coverDownloads = 0;
  const pageData = (items = [], total = 0) => ({ items, total, limit: 50, offset: 0 });
  const requests = [];
  const publishRequests = [];
  await page.addInitScript(() => {
    localStorage.setItem('myriad_she_admin_token', `test.${btoa(JSON.stringify({ role: 'super_admin', name: 'Test Editor' }))}.test`);
    localStorage.setItem('myriad_she_admin_expires_at', String(Date.now() + 3600000));
  });
  await page.route('**/test-cover/**', async (route) => {
    coverDownloads += 1;
    if (failCover) return route.abort('failed');
    return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
  });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    requests.push(path);
    if (slowRefresh) await new Promise((done) => setTimeout(done, 350));
    const send = (json) => route.fulfill({ json });
    if (failRefresh && path === '/content/home') return route.fulfill({ status: 500, json: { message: 'Test refresh failure' } });
    if (path === '/admin/me') return send({ id: 'test-admin', username: 'editor', displayName: 'Test Editor', role: 'super_admin', permissions });
    if (path === '/admin/notifications/unread-count') return send({ unreadCount: 0 });
    if (path === '/content/home') return send(publishedHome);
    if (path === '/content/archive/issue-02') return send(publishedHome);
    if (path === '/content/issues') return send([publishedIssue]);
    if (path === '/content/issues/issue-02/publish' && route.request().method() === 'POST') {
      publishRequests.push(route.request().postDataJSON());
      publishedIssue.editVersion += 1;
      publishedIssue.publishedVersion += 1;
      publishedIssue.publishedQuestion = draftQuestion;
      publishedHome.question = draftQuestion;
      publishedHome.issue.question = draftQuestion;
      publishedHome.publishedVersion = publishedIssue.publishedVersion;
      publishedHome.modules[1].title = draftQuestion;
      return send({ published: true, version: publishedIssue.publishedVersion });
    }
    if (path === '/content/media/preview-url') {
      // Deliberately overlap the initial dashboard sync to catch duplicate lookups.
      await new Promise((done) => setTimeout(done, 200));
      const key = new URL(route.request().url()).searchParams.get('objectKey');
      return send({ url: `${new URL(route.request().url()).origin}/test-cover/${key.split('/').at(-1)}`, expiresIn: 3600 });
    }
    if (path === '/content/issues/summary') return send({ draftCount: 0, publishedCount: 1, archivedCount: 0, publishedCode: 'issue-02', publishedUpdatedAt: timestamp });
    if (path === '/admin/observations/lifecycle') return send({ retentionDays: 90, draftCount: 12, savedCount: 328, realityCount: 200, seasonCount: 140, wellFormedEnvelopeCount: 340, legacyPlaintextCount: 0, invalidEnvelopeCount: 0, staleDraftCount: 2, oldestDraftAt: timestamp });
    if (path === '/admin/observations') return send(pageData([], 328));
    if (path === '/admin/privacy-requests') return send({ ...pageData(), summary: { pendingCount: 3, duePendingCount: 1, leasedCount: 0, expiredLeaseCount: 0, failedCount: 0, completedCount: 12, cancelledCount: 1, oldestPendingAt: timestamp, nextDueAt: timestamp } });
    if (path === '/admin/audit-logs') return send({ rows: emptyAudit ? [] : Array.from({ length: 6 }, (_, i) => ({ id: `audit-${i}`, actorType: 'admin', actorId: 'test-admin', action: ['admin.auth.login_succeeded', 'member.listed', 'audit.logs.viewed'][i % 3], resourceType: ['admin_login', 'users', 'audit_logs'][i % 3], resourceId: null, createdAt: timestamp })), total: emptyAudit ? 0 : 2458, limit: 50, offset: 0 });
    if (path === '/admin/discussion-contributions') return send({ ...pageData(), summary: { pending: 0, published: 0, hidden: 0, rejected: 0 } });
    if (path === '/admin/discussion-reports') return send({ ...pageData(), summary: { pending: 2, handled: 0, dismissed: 0 } });
    if (memberReadGate && path === '/admin/users') await memberReadGate;
    if (failMembers && path === '/admin/users') return route.fulfill({ status: 500, json: { message: 'Test member read failure' } });
    if (path === '/admin/users') return send(pageData([{ id: 'member-1', nickname: 'Test Member', createdAt: timestamp, status: 'active' }], memberTotal));
    return route.fulfill({ status: 404, json: { message: `Unexpected fixture request: ${path}` } });
  });
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  await page.goto(url);
  const overview = page.locator('#overview-panel');
  await overview.locator('.overview-sync-message').filter({ hasText: '更新于' }).waitFor();
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false');
  const cover = overview.locator('.editorial-cover img');
  await page.waitForFunction(() => document.querySelector('.editorial-cover img')?.naturalWidth > 0);
  const originalCover = await cover.elementHandle();
  const coverLookups = () => requests.filter(path => path === '/content/media/preview-url').length;
  assert.equal(coverLookups(), 1);
  assert.equal(coverDownloads, 1);
  assert.equal(await overview.locator('.editorial-metric').count(), 4);
  assert.match(await overview.locator('[data-metric="members"] strong').innerText(), /1,286/);
  assert.equal(await overview.locator('.editorial-task').count(), 3);
  assert.match(await overview.locator('.editorial-task').first().innerText(), /隐私申请[\s\S]*1 条已到处理时间[\s\S]*3/);
  assert.equal(await overview.locator('.editorial-primary').count(), 1);
  assert.equal(await page.getByRole('button', { name: '刷新数据', exact: true }).count(), 1);
  const output = resolve(root, '.test-artifacts');
  await mkdir(output, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState === 'finished'));
  await page.screenshot({ path: resolve(output, 'dashboard-desktop.png'), fullPage: true });

  // Quiet rows keep a stable position while remaining keyboard-accessible.
  const card = overview.locator('.editorial-metric').first();
  await card.hover();
  assert.equal(await card.evaluate((el) => getComputedStyle(el).transform), 'none');
  await card.focus();
  assert.equal(await card.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');

  await overview.getByRole('button', { name: '查看线上版本', exact: true }).click();
  const publishedPreview = page.getByRole('dialog', { name: '小程序线上内容' });
  await publishedPreview.getByText('v1', { exact: false }).waitFor();
  await publishedPreview.locator('.preview-issue-meta span').getByText('AT THE WINDOW', { exact: false }).waitFor();
  assert.equal(await publishedPreview.locator('.preview-issue-meta em').textContent(), 'Sep 2026');
  await publishedPreview.getByText('线上刊期介绍', { exact: true }).waitFor();
  await publishedPreview.getByText(publishedQuestion, { exact: true }).waitFor();
  assert.ok(requests.includes('/content/archive/issue-02'));
  await publishedPreview.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await overview.getByRole('button', { name: '查看线上版本', exact: true }).evaluate(el => el === document.activeElement), true);

  memberTotal = 1298; slowRefresh = true;
  await overview.getByRole('button', { name: '刷新数据', exact: true }).click();
  await overview.getByRole('button', { name: '同步中…', exact: true }).waitFor();
  assert.equal(await overview.getByRole('button', { name: '同步中…', exact: true }).isDisabled(), true);
  assert.equal(await overview.getAttribute('aria-busy'), 'true');
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false' && document.querySelector('[data-metric="members"] strong')?.textContent.includes('1,298'));
  slowRefresh = false;
  assert.equal(coverLookups(), 1, 'Refreshing data must reuse the loaded cover URL');
  assert.equal(coverDownloads, 1);
  await overview.locator('[data-metric="members"]').click();
  await page.locator('#member-directory').waitFor();
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await overview.waitFor();
  await overview.locator('[data-metric="audit"]').click();
  await page.locator('#audit-logs').waitFor();
  assert.ok(requests.includes('/admin/audit-logs'));
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await overview.waitFor();

  assert.equal(await originalCover.evaluate(el => el.isConnected && el === document.querySelector('.editorial-cover img')), true);
  assert.equal(coverLookups(), 1, 'Returning to the workbench must not resolve the same cover again');
  assert.equal(coverDownloads, 1, 'Returning must keep the decoded image even with the browser cache disabled');

  // A new upload must replace the old image; a failed load must be retryable.
  publishedIssue.coverObjectKey = 'content/image/replacement.png';
  failCover = true;
  const failedCover = page.waitForEvent('requestfailed', request => request.url().endsWith('/test-cover/replacement.png'));
  await overview.getByRole('button', { name: '刷新数据', exact: true }).click();
  await failedCover;
  await cover.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false');
  failCover = false;
  await overview.getByRole('button', { name: '刷新数据', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.editorial-cover img')?.naturalWidth > 0);
  assert.ok((await cover.getAttribute('src')).endsWith('/test-cover/replacement.png'));
  assert.equal(coverLookups(), 3, 'The failed replacement must be resolved again on retry');
  assert.equal(coverDownloads, 3);

  for (const width of [1280, 1024, 768, 390, 375]) {
    await page.setViewportSize({ width, height: 900 });
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) {
      await page.screenshot({ path: resolve(output, 'dashboard-overflow.png'), fullPage: true });
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `overflow at ${width}px`);
  }
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState === 'finished'));
  assert.match(await overview.locator('[data-metric="members"] strong').innerText(), /1,298/);
  await page.screenshot({ path: resolve(output, 'dashboard-mobile.png'), fullPage: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await overview.locator('.overview-sync-message').filter({ hasText: '更新于' }).waitFor();
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false');
  assert.equal(await overview.locator('.editorial-metric').first().evaluate((el) => getComputedStyle(el).animationName), 'none');
  assert.match(await overview.locator('[data-metric="members"] strong').innerText(), /1,298/);
  emptyAudit = true; memberTotal = 0;
  await overview.getByRole('button', { name: '刷新数据', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false' && document.querySelector('[data-metric="members"] strong')?.textContent === '0位');
  assert.equal(await overview.locator('[data-metric="audit"] strong').textContent(), '0条');
  failMembers = true;
  const failedMemberRead = page.waitForResponse(response => response.url().includes('/admin/users') && response.status() === 500);
  await overview.getByRole('button', { name: '刷新数据', exact: true }).click();
  await failedMemberRead;
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false');
  assert.match(await overview.locator('[data-metric="members"]').innerText(), /暂未读取，点击查看/);
  assert.equal(await overview.locator('[data-metric="members"] strong').textContent(), '—位');
  failMembers = false;
  await overview.locator('[data-metric="audit"]').click();
  await page.locator('#audit-logs .audit-empty-state').getByText('当前筛选条件下没有操作记录').waitFor();
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await overview.waitFor();
  failRefresh = true;
  await overview.getByRole('button', { name: '刷新数据', exact: true }).click();
  await overview.getByText('数据同步未完成，请重试', { exact: true }).waitFor();
  assert.equal(await page.getByRole('alertdialog', { name: '操作未完成', exact: true }).count(), 0);
  assert.equal(await overview.locator('[data-metric="audit"] strong').textContent(), '0条');
  failRefresh = false;
  await page.getByRole('button', { name: '重试期刊', exact: true }).click();
  await overview.locator('.overview-sync-message').filter({ hasText: '更新于' }).waitFor();

  await page.setViewportSize({ width: 1440, height: 900 });
  await overview.getByRole('button', { name: '继续编辑', exact: false }).click();
  const editor = page.locator('#journal-module-workspace [contenteditable="true"]').first();
  await editor.waitFor();
  await editor.fill('保留在内存中的未保存草稿');
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await overview.locator('.editorial-draft-note').waitFor();
  await overview.getByRole('button', { name: '继续编辑', exact: false }).click();
  assert.equal(await editor.innerText(), '保留在内存中的未保存草稿');
  await page.getByRole('button', { name: '工作台', exact: true }).click();

  // A published snapshot may differ from the current draft. The dashboard must
  // compare homepage fields with published* fields and keep the issue list usable.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Control+k');
  const quickNavigation = page.getByRole('dialog', { name: '快速前往' });
  await quickNavigation.waitFor();
  await quickNavigation.getByRole('combobox').fill('期刊列表');
  await quickNavigation.getByRole('option').filter({ has: page.getByText('期刊列表', { exact: true }) }).click();
  await quickNavigation.waitFor({ state: 'detached' });
  await page.locator('#journal-list .issue-list-item').waitFor();
  assert.equal(await page.locator('#journal-list .issue-list-item').count(), 1);
  assert.match(await page.locator('#journal-list .issue-list-item').innerText(), /ISSUE 02/);
  assert.equal(await page.getByText('期刊列表、生命周期摘要与首页发布内容不一致，请刷新后核实').count(), 0);

  // Restoring a different page must not leave the workbench's counts unread.
  const memberReads = () => requests.filter(path => path === '/admin/users').length;
  await page.reload();
  await page.locator('#journal-list .issue-list-item').waitFor();
  await page.waitForFunction(() => document.querySelector('.dashboard-shell')?.getAttribute('aria-busy') === 'false');
  await page.locator('#journal-list .issue-list-item').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#journal-list').getByRole('button', { name: '确认发布整期' }).click();
  await page.getByText('已发布第 2 个版本；本期所有模块已同时上线。', { exact: true }).waitFor();
  assert.deepEqual(publishRequests, [{ editVersion: 2 }]);
  await page.locator('#journal-list').getByRole('button', { name: '查看线上内容', exact: true }).click();
  await publishedPreview.getByText(draftQuestion, { exact: true }).waitFor();
  await publishedPreview.getByRole('button', { name: '关闭', exact: true }).click();
  const readsBeforeOverview = memberReads();
  memberTotal = 42;
  let releaseMemberRead;
  memberReadGate = new Promise(done => { releaseMemberRead = done; });
  const automaticMemberRead = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/admin/users'));
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await overview.waitFor();
  const countRequest = await automaticMemberRead;
  assert.equal(new URL(countRequest.url()).search, '?limit=1&offset=0', 'The overview should read an unfiltered aggregate without loading the member list');
  // Re-enter during the same request to exercise request reuse.
  await page.keyboard.press('Control+k');
  await quickNavigation.getByRole('combobox').fill('期刊列表');
  await quickNavigation.getByRole('option').filter({ has: page.getByText('期刊列表', { exact: true }) }).click();
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  releaseMemberRead();
  memberReadGate = null;
  await page.waitForFunction(() => document.querySelector('[data-metric="members"] strong')?.textContent === '42位');
  assert.equal(memberReads() - readsBeforeOverview, 1, 'Entering the restored workbench should automatically read and reuse the total');
  assert.equal(await overview.locator('[data-metric="members"]').getByText('暂未读取，点击查看', { exact: true }).count(), 0);

  // Each later visit reads the latest aggregate rather than a filtered list total.
  await overview.locator('[data-metric="members"]').click();
  await page.locator('#member-directory').waitFor();
  memberTotal = 43;
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-metric="members"] strong')?.textContent === '43位');

  // Restricted accounts should neither see journal actions nor request journal data.
  permissions.splice(permissions.indexOf('journal'), 1);
  const requestStart = requests.length;
  await page.reload();
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await overview.waitFor();
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false');
  assert.equal(await overview.locator('.editorial-current, .editorial-recent').count(), 0);
  assert.equal(await overview.locator('.editorial-metric').count(), 3);
  assert.equal(requests.slice(requestStart).some(path => path.startsWith('/content/')), false);
  permissions.splice(permissions.indexOf('members'), 1);
  const restrictedMemberStart = memberReads();
  await page.reload();
  await overview.waitFor();
  await page.waitForFunction(() => document.querySelector('#overview-panel')?.getAttribute('aria-busy') === 'false');
  assert.equal(await overview.locator('[data-metric="members"]').count(), 0);
  assert.equal(memberReads(), restrictedMemberStart, 'Accounts without member access must not request the count');
  assert.deepEqual(errors, []);
  console.log('PASS: editorial workbench, journal publishing and snapshot preview, cover reuse and failed-image retry, draft retention, tasks and metrics, refresh/loading/retry, journal and audit navigation, 5 responsive widths and reduced motion.');
} finally {
  await browser?.close();
  await server.close();
}
