import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

function source(path: string) {
  return ts.transpileModule(readFileSync(resolve(__dirname, '../../../miniprogram', path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function draftPage() {
  const copy: Record<string, unknown> = {};
  runInNewContext(source('utils/content.ts'), { exports: copy });
  class ApiRequestError extends Error {
    constructor(message: string, readonly statusCode: number, readonly code?: string) { super(message); }
  }
  const app = { globalData: { accessToken: 'original', accessTokenExpiresAt: Date.now() + 120_000, userId: 'reader', authGeneration: 0, accountDeleted: false } };
  const calls: string[] = [];
  let modal: any;
  let page: any;
  runInNewContext(source('pages/observation/index.ts'), {
    exports: {},
    getApp: () => app,
    getCurrentPages: () => [{ route: 'pages/home/index' }, { route: 'pages/observation/index' }],
    Page: (definition: any) => { page = definition; },
    require: (path: string) => path.endsWith('/content') ? copy : {
      ApiRequestError,
      apiErrorMessage: (error: Error) => error.message,
      plainTextFromHtml: (value: string) => value,
    },
    wx: {
      enableAlertBeforeUnload: () => calls.push('warn'),
      disableAlertBeforeUnload: () => calls.push('clear'),
      navigateBack: () => calls.push('back'),
      navigateTo: () => calls.push('login'),
      showModal: (options: any) => { modal = options; },
      setStorageSync: () => { assert.fail('private draft must not enter persistent storage'); },
    },
  });
  page.setData = (values: Record<string, unknown>) => { Object.assign(page.data, values); };
  page.setData({ phase: 'form', selected: 'reality', step: 3, syncState: 'pending', answers: { nextAction: '还没同步的答复' } });
  page.draftOwnerId = 'reader';
  return { page, app, calls, ApiRequestError, getModal: () => modal };
}

test('unsynced draft stays on the page until the reader confirms leaving', () => {
  const { page, calls, getModal } = draftPage();
  page.updateLeaveWarning();
  page.handleBack();
  getModal().success({ confirm: false });
  getModal().complete();
  assert.deepEqual(calls, ['warn']);
  assert.equal(page.data.answers.nextAction, '还没同步的答复');
  page.handleBack();
  getModal().success({ confirm: true });
  assert.deepEqual(calls, ['warn', 'clear', 'back']);
});

test('authentication recovery retries only for the same reader and never auto-finishes the last step', async () => {
  const { page, app, calls, ApiRequestError } = draftPage();
  let synchronized = 0;
  page.flushAutosave = async () => { synchronized++; return true; };
  page.reportSyncFailure(new ApiRequestError('请登录', 401, 'profile_required'));
  page.retrySave();
  assert.ok(calls.includes('login'));
  app.globalData.accessToken = 'renewed';
  app.globalData.userId = 'other-reader';
  assert.equal(page.resumePendingSync(), false);
  app.globalData.userId = 'reader';
  page.finalSaveAwaitingRetry = true;
  assert.equal(page.resumePendingSync(), true);
  assert.equal(synchronized, 0);
  assert.equal(page.data.syncState, 'error');
  page.finalSaveAwaitingRetry = false;
  page.reportSyncFailure({ errMsg: 'request:fail network changed' });
  assert.equal(page.data.syncFailure, 'network');
  assert.equal(page.resumePendingSync(), true);
  assert.equal(synchronized, 1);
});

test('an automatic re-login cannot send the original reader’s draft to a different account', async () => {
  const apiError = {};
  runInNewContext(source('utils/api-error.ts'), { exports: apiError });
  const requestModule: { request?: (path: string, options: unknown, userId: string) => Promise<unknown> } = {};
  const app = {
    globalData: { apiBaseUrl: 'https://example.invalid', accessToken: 'original', userId: 'reader', authGeneration: 0, requestTimeoutMs: 1000 },
    async ensureLogin(force: boolean) {
      if (force) Object.assign(this.globalData, { accessToken: 'renewed', userId: 'other-reader' });
    },
  };
  const requests: string[] = [];
  runInNewContext(source('utils/request.ts'), {
    exports: requestModule,
    require: () => apiError,
    getApp: () => app,
    setTimeout,
    clearTimeout,
    wx: {
      getStorageSync: () => '',
      request: ({ header, success }: { header: { Authorization: string }; success: (response: unknown) => void }) => {
        requests.push(header.Authorization);
        success({ statusCode: 401, data: { message: '请重新登录' } });
      },
    },
  });
  await assert.rejects(requestModule.request!('/observations', { method: 'POST' }, 'reader'), { code: 'request_account_changed' });
  assert.deepEqual(requests, ['Bearer original']);
});
