import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { AuditService } from '../src/admin/audit.service';
import { ContentController } from '../src/content/content.controller';
import { normalizePublishAudioTracks } from '../src/content/journal-publication';
import type { IssueModule } from '../src/content/journal-content';
import { defaultDiscussionContent, validateDiscussionContent } from '../src/content/discussion-content';
import { plainTextFromRichText, sanitizeRichText } from '../src/content/rich-text';
import { DatabaseService } from '../src/database/database.service';
import { RedisService } from '../src/cache/redis.service';
import { StorageService } from '../src/storage/storage.service';
import { readDiscussionSupportSettings } from '../src/discussion/discussion-support-settings';

const request = { user: { sub: 'admin:test' } } as Request & { user: { sub: string } };
const objectKey = 'content/image/orphan.webp';

test('discussion defaults reproduce the editorial example and reject unsafe or duplicate entries', () => {
  const defaults = defaultDiscussionContent();
  assert.equal(defaults.copy.title, '事情过去以后，\n我们还在握紧什么？');
  assert.equal(defaults.copy.composeHeading, '从一件具体的事，\n开始说起。');
  assert.equal(defaults.copy.composePreviewAction, '预览并提交审核');
  assert.equal(defaults.copy.composeSaveAction, '确认提交审核');
  assert.equal(defaults.copy.detailTitle, '从这一段经历，\n继续谈起。');
  assert.equal(defaults.copy.replyContextExample, '回应 {author} 的示例');
  assert.equal(defaults.threads.length, 3);
  assert.equal(validateDiscussionContent(defaults).threads[0].replies.length, 2);
  const previousCopy = Object.fromEntries(Object.entries(defaults.copy).filter(([key]) => !key.startsWith('compose')));
  assert.equal(validateDiscussionContent({ ...defaults, copy: previousCopy }).copy.composeTitle, '写下你的经历');
  const detailOnlyKeys = ['detailNavTitle', 'detailKicker', 'detailTitle', 'detailNote', 'exampleLabel', 'communityLabel', 'featuredLabel', 'localLabel', 'repliesTitle', 'replyAction', 'reportAction', 'reportedAction', 'replyContextExample', 'replyContextCommunity', 'footerPrimary', 'footerSecondary', 'detailMoreTitle', 'detailMoreBody', 'detailLoading', 'detailRetry'];
  const previousDetailCopy = Object.fromEntries(Object.entries(defaults.copy).filter(([key]) => !detailOnlyKeys.includes(key)));
  const legacyDetail = validateDiscussionContent({ ...defaults, copy: previousDetailCopy });
  assert.equal(legacyDetail.copy.detailTitle, defaults.copy.detailTitle);
  assert.equal(legacyDetail.copy.replyContextCommunity, defaults.copy.replyContextCommunity);
  const richDetail = validateDiscussionContent({ ...defaults, copy: { ...defaults.copy, detailTitle: '富文本标题' }, copyRichText: {
    detailTitle: '<span style="font-size: 28px; color: #663124">富文本标题</span><script>alert(1)</script>',
  } });
  assert.equal(richDetail.copy.detailTitle, '富文本标题');
  assert.equal(richDetail.copyRichText?.detailTitle, '<span style="font-size:28px;color:#663124">富文本标题</span>');
  const legacy = validateDiscussionContent({ ...defaults, copy: {
    ...defaults.copy,
    prototypeNote: '原型演示 · 内容仅保存在本机，其他人无法看到。',
    composePrivacyNote: '请只分享你愿意表达的内容，隐去他人的姓名、联系方式等信息。这里不会进入你的主页或情绪观察记录。',
    composeSaveAction: '保存草稿并返回',
    exampleNotice: '以下读者经历与编辑追问均为排版示例，并非真实用户发言。你写下的内容会标为「本机演示」。',
  } });
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.copy, 'prototypeNote'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.copy, 'composePrivacyNote'), false);
  assert.equal(legacy.copy.composeSaveAction, defaults.copy.composeSaveAction);
  const legacyActions = validateDiscussionContent({ ...defaults, copy: {
    ...defaults.copy,
    composePreviewAction: '预览这段内容',
    composeSaveAction: '保存到后台并返回',
  } });
  assert.equal(legacyActions.copy.composePreviewAction, defaults.copy.composePreviewAction);
  assert.equal(legacyActions.copy.composeSaveAction, defaults.copy.composeSaveAction);
  assert.throws(() => validateDiscussionContent({ ...defaults, threads: [defaults.threads[0], { ...defaults.threads[1], id: defaults.threads[0].id }] }), BadRequestException);
  assert.throws(() => validateDiscussionContent({ ...defaults, copy: { ...defaults.copy, intro: '<script>alert(1)</script>' } }), BadRequestException);
});

test('public discussion is read from the requested issue publication snapshot', async () => {
  const snapshot = { issue: { code: 'ISSUE 02', label: '本期' }, discussion: defaultDiscussionContent() };
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const database = { query: async (sql: string, values: unknown[]) => { calls.push({ sql, values }); return { rows: [{ snapshot, version: 4 }] }; } } as unknown as DatabaseService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);
  const response = await controller.discussion('ISSUE 02');
  assert.equal(calls[0].values[0], 'ISSUE 02');
  assert.match(calls[0].sql, /publication\.snapshot->'issue'->>'code'/);
  assert.equal(response.publishedVersion, 4);
  assert.deepEqual(response.content, snapshot.discussion);
});

test('discussion support settings prefer the configured appeal contact and fall back to support contact', async () => {
  const configured = {
    query: async () => ({
      rows: [
        { key: 'support_contact', value: ' 客服微信：myriad-care ' },
        { key: 'discussion_appeal_contact', value: ' appeal@example.com ' },
      ],
    }),
  } as unknown as Parameters<typeof readDiscussionSupportSettings>[0];
  assert.deepEqual(await readDiscussionSupportSettings(configured), {
    supportContact: ' 客服微信：myriad-care ',
    appealContact: ' appeal@example.com ',
  });

  const fallback = {
    query: async () => ({
      rows: [
        { key: 'support_contact', value: '客服企业微信：myriad-service' },
        { key: 'discussion_appeal_contact', value: '   ' },
      ],
    }),
  } as unknown as Parameters<typeof readDiscussionSupportSettings>[0];
  assert.deepEqual(await readDiscussionSupportSettings(fallback), {
    supportContact: '客服企业微信：myriad-service',
    appealContact: '客服企业微信：myriad-service',
  });
});

test('public discussion rejects an authenticated user with an active discussion restriction before loading content', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const database = {
    query: async (sql: string, values: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes('from discussion_user_restrictions')) {
        return { rows: [{ id: 'restriction-id', reason: '不当言论', startsAt: new Date('2026-11-11T07:25:32.000Z'), endsAt: new Date('2026-11-12T07:25:00.000Z') }] };
      }
      if (sql.includes('from system_settings')) {
        return {
          rows: [
            { key: 'support_contact', value: '客服微信：myriad-care' },
            { key: 'discussion_appeal_contact', value: 'appeal@example.com' },
          ],
        };
      }
      throw new Error(`unexpected content query: ${sql}`);
    },
  } as unknown as DatabaseService;
  const jwt = { verifyAsync: async () => ({ sub: '0a1cf954-aaa2-4495-86be-f4ce6699ca4a', role: 'user', exp: Math.floor(Date.now() / 1000) + 60 }) } as unknown as JwtService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, jwt);
  const authenticatedRequest = { headers: { authorization: 'Bearer restricted-user-token' } } as Request;
  let restrictionError: unknown;
  try {
    await controller.discussion('ISSUE 02', authenticatedRequest);
  } catch (caught) {
    restrictionError = caught;
  }
  assert.ok(restrictionError instanceof ForbiddenException);
  assert.deepEqual(restrictionError.getResponse(), {
    code: 'discussion_restricted',
    message: '一起谈谈权限已停用，暂时不能查看或参与讨论',
    reason: '不当言论',
    endsAt: new Date('2026-11-12T07:25:00.000Z'),
    supportContact: '客服微信：myriad-care',
    appealContact: 'appeal@example.com',
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /from discussion_user_restrictions/);
  assert.deepEqual(calls[0].values, ['0a1cf954-aaa2-4495-86be-f4ce6699ca4a']);
  assert.match(calls[1].sql, /from system_settings/);
});
test('public discussion prefers an independently published discussion page', async () => {
  const snapshot = { issue: { code: 'ISSUE 02', label: '本期' }, discussion: defaultDiscussionContent() };
  const independent = defaultDiscussionContent();
  independent.copy.title = '独立发布的讨论问题';
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const database = {
    query: async (sql: string, values: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes('content_discussion_pages')) return { rows: [{ content: independent, version: 7 }] };
      return { rows: [{ snapshot, version: 4 }] };
    },
  } as unknown as DatabaseService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);
  const response = await controller.discussion('ISSUE 02');
  assert.equal(calls[1].values[0], 'ISSUE 02');
  assert.match(calls[1].sql, /content_discussion_pages/);
  assert.equal(response.publishedVersion, 7);
  assert.equal(response.content.copy.title, '独立发布的讨论问题');
});

function harness(input: { referenced?: boolean; failIntentAudit?: boolean; failCompletionAudit?: boolean; failDelete?: boolean; orphanModifiedAt?: Date | null; cleanupClaims?: { sub?: string; scope?: string; objectKey?: string } } = {}) {
  const events: string[] = [];
  const committedAuditActions: string[] = [];
  const signedTokens: Array<{ payload: object; options: object }> = [];
  const referenceSqls: string[] = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('select exists')) {
        referenceSqls.push(sql);
        events.push('references:checked');
        return { rows: [{ referenced: input.referenced ?? false }] };
      }
      if (sql.includes('insert into audit_logs')) {
        const action = String(values[2]);
        events.push(`audit:${action}`);
        if (action === 'content.media.deletion_requested' && input.failIntentAudit) throw new Error('intent_audit_unavailable');
        if (action === 'content.media.deleted' && input.failCompletionAudit) throw new Error('completion_audit_unavailable');
        committedAuditActions.push(action);
        return { rows: [] };
      }
      throw new Error(`Unexpected test query: ${sql}`);
    },
  } as unknown as PoolClient;
  const database = {
    withSessionAdvisoryLock: async (key: string, callback: (client: PoolClient) => Promise<unknown>) => {
      events.push(`lock:acquired:${key}`);
      try { return await callback(client); }
      finally { events.push('lock:released'); }
    },
    withClientTransaction: async (transactionClient: PoolClient, callback: (client: PoolClient) => Promise<unknown>) => {
      events.push('transaction:begin');
      try {
        const result = await callback(transactionClient);
        events.push('transaction:commit');
        return result;
      } catch (error) {
        events.push('transaction:rollback');
        throw error;
      }
    },
  } as unknown as DatabaseService;
  const storage = {
    maxUploadBytes: () => 1024,
    createUploadUrl: async () => ({ objectKey, uploadUrl: 'https://storage.invalid/upload', expiresIn: 600 }),
    objectMetadata: async (key: string) => {
      events.push(`object:metadata:${key}`);
      if (input.orphanModifiedAt === null) return null;
      return {
        contentType: 'image/webp',
        contentLength: 1,
        lastModified: input.orphanModifiedAt ?? new Date(Date.now() - 25 * 60 * 60 * 1000),
      };
    },
    deleteObject: async (key: string) => {
      events.push(`object:delete_attempt:${key}`);
      if (input.failDelete) throw new Error('storage_delete_unavailable');
      events.push(`object:deleted:${key}`);
    },
  } as unknown as StorageService;
  const jwt = {
    signAsync: async (payload: object, options: object) => {
      signedTokens.push({ payload, options });
      return 'valid-cleanup-token';
    },
    verifyAsync: async (value: string) => {
      if (value !== 'valid-cleanup-token') throw new Error('invalid_cleanup_token');
      return input.cleanupClaims ?? { sub: 'admin:test', scope: 'content_media_cleanup', objectKey };
    },
  } as unknown as JwtService;
  const controller = new ContentController(database, storage, new AuditService(database), new ConfigService({}), {} as RedisService, jwt);
  return { controller, events, committedAuditActions, signedTokens, referenceSqls };
}

function practiceHarness(options: { offlineActivitiesPublished?: boolean; draftContent?: Record<string, unknown>; draftEditVersion?: number } = {}) {
  const events: string[] = [];
  const issueCode = 'issue-02';
  const issuePracticeCopy = {
    copy: practiceUpdate().sharedPracticeCopy,
    offlineActivitiesPublished: options.offlineActivitiesPublished === true,
  };
  const page = { title: '实践', titleRichText: '日常实践', titleFontSize: 12, titleColor: '#8b6b58', intro: '先回到能承接真实经验的位置。', introRichText: '先回到能承接真实经验的位置。', introFontSize: 32, introColor: '#40362f', metaLeftRichText: '实践', metaLeftFontSize: 12, metaLeftColor: '#8b6b58', metaRightRichText: '此刻归安', metaRightFontSize: 12, metaRightColor: '#8b6b58', observationCopy: practiceUpdate().observationCopy, sharedPracticeCopy: practiceUpdate().sharedPracticeCopy, footerCopy: practiceUpdate().footerCopy, editVersion: 1 };
  const entries = [
    { key: 'observation', title: '此刻观察', description: '从现实处境开始，也可以从四时气韵开始', enabled: true, contextRichText: '一个人 · 随时可以开始', contextFontSize: 12, contextColor: '#8b6b58', titleRichText: '此刻观察', titleFontSize: 16, titleColor: '#40362f', descriptionRichText: '从现实处境开始，也可以从四时气韵开始', descriptionFontSize: 13, descriptionColor: '#40362f' },
    { key: 'shared-practice', title: '共同实践', description: '有真实活动时才开放', enabled: false, contextRichText: '与他人 · 从一个问题开始', contextFontSize: 12, contextColor: '#8b6b58', titleRichText: '共同实践', titleFontSize: 16, titleColor: '#40362f', descriptionRichText: '本期线上讨论 · 未来线下相见', descriptionFontSize: 13, descriptionColor: '#40362f' },
    { key: 'daily-goods', title: '日常之物', description: '正在研究·尚未开放', enabled: false, contextRichText: '支持实践的物', contextFontSize: 12, contextColor: '#8b6b58', titleRichText: '日常之物', titleFontSize: 16, titleColor: '#40362f', descriptionRichText: '正在研究·尚未开放', descriptionFontSize: 13, descriptionColor: '#40362f' },
  ];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('set transaction isolation level repeatable read')) {
        events.push('transaction:repeatable-read');
        return { rows: [] };
      }
      if (sql.includes("select code from content_issues where status = 'published'")) {
        return { rows: [{ code: issueCode }] };
      }
      if (sql.includes('select id from content_issues where code = $1')) {
        return { rows: [{ id: 'issue-02-id' }] };
      }
      if (sql.includes('from content_issue_practice_copy where issue_id = $1')) {
        return { rows: [{ ...issuePracticeCopy, copy: { ...issuePracticeCopy.copy } }] };
      }
      if (sql.includes('select title, title_rich_text as "titleRichText"')) {
        return { rows: [{ ...page }] };
      }
      if (sql.includes('select key, target, title, description, enabled,')) {
        return { rows: entries.map((entry) => ({ ...entry })) };
      }
      if (sql.includes('select key from content_practice_entries')) {
        return { rows: entries.map((entry) => ({ key: entry.key })) };
      }
      if (sql.includes("delete from admin_content_drafts where content_key = 'practice'")) {
        events.push('draft:deleted');
        return { rows: [] };
      }
      if (sql.includes('select edit_version as "editVersion" from admin_content_drafts where content_key = \'practice\' for update')) {
        return { rows: [] };
      }
      if (sql.includes('select edit_version as "editVersion" from content_practice_page where id = 1 for update')) {
        return { rows: [{ editVersion: page.editVersion }] };
      }
      if (sql.includes('delete from content_practice_entries where key <> all')) {
        const keep = new Set(values[0] as string[]);
        for (let index = entries.length - 1; index >= 0; index -= 1) if (!keep.has(entries[index].key)) entries.splice(index, 1);
        events.push('entries:deleted-unsubmitted');
        return { rows: [] };
      }
      if (sql.includes('update content_practice_entries set sort_order = 1000')) {
        events.push('entries:reordered');
        return { rows: [] };
      }
      if (sql.includes('update content_practice_page')) {
        page.title = String(values[0]);
        page.titleRichText = String(values[1]);
        page.titleFontSize = Number(values[2]);
        page.titleColor = String(values[3]);
        page.intro = String(values[4]);
        page.introRichText = String(values[5]);
        page.introFontSize = Number(values[6]);
        page.introColor = String(values[7]);
        page.metaLeftRichText = String(values[8]);
        page.metaLeftFontSize = Number(values[9]);
        page.metaLeftColor = String(values[10]);
        page.metaRightRichText = String(values[11]);
        page.metaRightFontSize = Number(values[12]);
        page.metaRightColor = String(values[13]);
        page.observationCopy = JSON.parse(String(values[14]));
        page.sharedPracticeCopy = JSON.parse(String(values[15]));
        page.footerCopy = JSON.parse(String(values[16]));
        page.editVersion += 1;
        events.push('page:updated');
        return { rows: [{ ...page }] };
      }
      if (sql.includes('insert into content_practice_entries')) {
        const existing = entries.find((item) => item.key === values[0]);
        const entry = existing ?? { key: String(values[0]), enabled: false } as typeof entries[number];
        if (!existing) entries.push(entry);
        entry.title = String(values[1]);
        entry.description = String(values[2]);
        entry.enabled = Boolean(values[3]);
        entry.contextRichText = String(values[5]);
        entry.contextFontSize = Number(values[6]);
        entry.contextColor = String(values[7]);
        entry.titleRichText = String(values[8]);
        entry.titleFontSize = Number(values[9]);
        entry.titleColor = String(values[10]);
        entry.descriptionRichText = String(values[11]);
        entry.descriptionFontSize = Number(values[12]);
        entry.descriptionColor = String(values[13]);
        events.push(`entry:updated:${entry.key}`);
        return { rows: [{ key: entry.key }] };
      }
      throw new Error(`Unexpected practice query: ${sql}`);
    },
  } as unknown as PoolClient;
  const database = {
    query: async (sql: string) => {
      if (sql.includes("from admin_content_drafts where content_key = 'practice'")) {
        return {
          rows: options.draftContent
            ? [{ content: options.draftContent, editVersion: options.draftEditVersion ?? 1 }]
            : [],
        };
      }
      if (sql.includes('content_practice_page')) return { rows: [{ ...page }] };
      if (sql.includes('content_practice_entries')) return { rows: entries.map((entry) => ({ ...entry })) };
      throw new Error(`Unexpected practice query: ${sql}`);
    },
    withTransaction: async (callback: (transactionClient: PoolClient) => Promise<unknown>) => {
      events.push('transaction:begin');
      try {
        const result = await callback(client);
        events.push('transaction:commit');
        return result;
      } catch (error) {
        events.push('transaction:rollback');
        throw error;
      }
    },
  } as unknown as DatabaseService;
  const audit = {
    record: async (entry: { action: string }) => { events.push(`audit:${entry.action}`); },
  } as unknown as AuditService;
  const controller = new ContentController(database, {} as StorageService, audit, new ConfigService({}), {} as RedisService, {} as JwtService);
  return { controller, events, page, entries };
}

test('admin issue summary reports lifecycle counts and the current published issue', async () => {
  let statement = '';
  const database = {
    query: async (sql: string) => {
      statement = sql;
      return {
        rows: [{
          draftCount: '2', publishedCount: '1', archivedCount: '4',
          publishedCode: 'issue-09', publishedUpdatedAt: '2026-10-10T00:00:00.000Z',
        }],
      };
    },
  } as unknown as DatabaseService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  const result = await controller.issueSummary();

  assert.deepEqual(result, {
    draftCount: 2,
    publishedCount: 1,
    archivedCount: 4,
    publishedCode: 'issue-09',
    publishedUpdatedAt: '2026-10-10T00:00:00.000Z',
  });
  assert.match(statement, /count\(\*\) filter \(where status = 'published'\)/);
  assert.match(statement, /order by updated_at desc, id desc/);
});

test('public archive returns only published publication metadata', async () => {
  let statement = '';
  const issue = { code: 'issue-01', label: '第一期', month: '2026 春', theme: '留在没有答案的时刻', question: '一个人如何不再急着证明自己已经好了？', status: 'archived', version: 2, publishedAt: '2026-03-01T00:00:00.000Z' };
  const database = {
    query: async (sql: string) => { statement = sql; return { rows: [issue] }; },
  } as unknown as DatabaseService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);
  assert.deepEqual(await controller.publicArchive(), { issues: [issue] });
  assert.match(statement, /issue\.status in \('archived', 'published'\)/);
  assert.match(statement, /publication\.version = issue\.published_version/);
  assert.doesNotMatch(statement, /draft_content|publication\.snapshot->'sections'/);
});

function practiceUpdate() {
  const sharedCopyKeys = ['topbarTitle', 'metaLeft', 'metaRight', 'heroTitle', 'heroIntro', 'onlineNumber', 'onlineContext', 'onlinePreview', 'onlineIssueLabel', 'onlineIssueTheme', 'onlineQuestion', 'onlineCopy', 'onlineAction', 'offlineNumber', 'offlineContext', 'offlineTitle', 'offlineCopy', 'noticeLabel', 'noticeCode', 'rule1Number', 'rule1Title', 'rule1Copy', 'rule2Number', 'rule2Title', 'rule2Copy', 'rule3Number', 'rule3Title', 'rule3Copy', 'rule4Number', 'rule4Title', 'rule4Copy', 'nextAction'];
  const realityStage = (stageLabel: string, title: string, description: string, inputLabel: string, placeholder: string, nextLabel = '继续') => ({
    stageLabel: { richText: stageLabel, fontSize: 11, color: '#663124' },
    title: { richText: title, fontSize: 27, color: '#663124' },
    description: { richText: description, fontSize: 14, color: '#40362f' },
    inputLabel: { richText: inputLabel, fontSize: 12, color: '#8b6b58' },
    placeholder: { richText: placeholder, fontSize: 14, color: '#40362f' },
    nextLabel: { richText: nextLabel, fontSize: 14, color: '#663124' },
    previousLabel: { richText: '上一步', fontSize: 14, color: '#663124' },
    footer: { richText: '草稿仅自己可见；完成后仍可修改或删除。', fontSize: 11, color: '#76695f' },
    align: 'left' as 'left' | 'center' | 'right',
    spacing: 'standard' as 'compact' | 'standard' | 'roomy',
  });
  const seasonIntroCopy = () => ({
    navTitle: { richText: '四时气韵', fontSize: 15, color: '#4a3f38' },
    metaLeft: { richText: '四时气韵', fontSize: 11, color: '#8b6b58' },
    metaRight: { richText: '从生命牌开始', fontSize: 11, color: '#7b5a45' },
    heroTitle: { richText: '从一个生日，<br/>开启一次观察。', fontSize: 29, color: '#4a3f38' },
    heroDescription: { richText: '按生日找到对应的生命牌，借它的主题回看一件真实的事，再辨认其中的变化与自己的选择。', fontSize: 14, color: '#4a3f38' },
    guideTitle: { richText: '生命牌与四时气韵是什么？', fontSize: 16, color: '#4a3f38' },
    guideRequired: { richText: '必读', fontSize: 10, color: '#663124' },
    guideRead: { richText: '已读', fontSize: 10, color: '#8b6b58' },
    guideParagraphOne: { richText: '生命牌来自一种以生日对应纸牌的传统符号体系。在这里，MYRIAD SHE 把其中的主题转成观察问题，再借“生、长、收、藏”辨认一件具体的事正在怎样变化。', fontSize: 13, color: '#5b4c42' },
    guideParagraphTwo: { richText: '生日只用于查表。牌义不决定你是谁，也不能替你判断此刻的状态。你可以保留不同的经验与解释。', fontSize: 13, color: '#5b4c42' },
    guideSteps: { richText: '底色 → 此刻 → 选择 → 行动', fontSize: 12, color: '#7b5a45' },
    guideGateNote: { richText: '开始前，请先阅读以上说明并确认了解。', fontSize: 11, color: '#7b5a45' },
    guideConfirm: { richText: '我已了解，开始选择生日', fontSize: 14, color: '#fffaf4' },
    birthdayLabel: { richText: '你的公历生日', fontSize: 13, color: '#4a3f38' },
    monthLabel: { richText: '月', fontSize: 11, color: '#8b6b58' },
    dayLabel: { richText: '日', fontSize: 11, color: '#8b6b58' },
    monthPlaceholder: { richText: '选择月份', fontSize: 15, color: '#a1907f' },
    dayPlaceholder: { richText: '选择日期', fontSize: 15, color: '#a1907f' },
    birthdayNote: { richText: '只需月与日。同一天生日对应同一张生命牌。', fontSize: 11, color: '#8b6b58' },
    rememberTitle: { richText: '在这台设备记住生日', fontSize: 13, color: '#4a3f38' },
    rememberNote: { richText: '下次可直接继续观察；随时可以清除。', fontSize: 11, color: '#8b6b58' },
    primaryAction: { richText: '查看我的生命牌', fontSize: 15, color: '#fffaf4' },
    primaryLockedAction: { richText: '请先阅读并确认了解', fontSize: 15, color: '#fffaf4' },
    realityAction: { richText: '从现实处境开始', fontSize: 14, color: '#4a3f38' },
    skipAction: { richText: '暂不使用四时气韵', fontSize: 13, color: '#8b6b58' },
    align: 'left' as 'left' | 'center' | 'right',
    spacing: 'standard' as 'compact' | 'standard' | 'roomy',
  });
  const seasonCopyKeys = <Key extends string>(keys: readonly Key[], prefix: string) => Object.fromEntries(keys.map((key) => [
    key,
    { richText: `${prefix}-${key}`, fontSize: 14, color: '#5c493c' },
  ])) as Record<Key, { richText: string; fontSize: number; color: string }>;
  const seasonStagesCopy = () => ({
    card: {
      ...seasonCopyKeys(['stageLabel', 'birthdayLabel', 'emptyLabel', 'chooseBirthday', 'changeBirthday', 'eyebrow', 'themePrefix', 'footnote', 'noteLabel', 'sourceToggle', 'nextLabel', 'previousLabel', 'footer'], '底色'),
      align: 'left' as 'left' | 'center' | 'right',
      spacing: 'standard' as 'compact' | 'standard' | 'roomy',
    },
    now: {
      align: 'left' as 'left' | 'center' | 'right',
      spacing: 'standard' as 'compact' | 'standard' | 'roomy',
      recent: {
        ...seasonCopyKeys(['stepLabel', 'titleLine1', 'titleLine2', 'description', 'experienceLabel', 'experiencePlaceholder', 'relationLabel', 'noteLabel', 'optionalLabel', 'notePlaceholder', 'nextLabel', 'previousLabel'], '此刻最近'),
        relations: [
          { key: 'resonates' as const, label: { richText: '有共鸣', fontSize: 12, color: '#40362f' } },
          { key: 'partial' as const, label: { richText: '部分有关', fontSize: 12, color: '#40362f' } },
          { key: 'different' as const, label: { richText: '与我的经验不同', fontSize: 12, color: '#40362f' } },
          { key: 'unclear' as const, label: { richText: '暂时说不清', fontSize: 12, color: '#40362f' } },
        ],
      },
      change: {
        ...seasonCopyKeys(['stepLabel', 'titleLine1', 'titleLine2', 'description', 'insightLabel', 'optionalLabel', 'insightPlaceholder', 'footer', 'nextLabel', 'previousLabel'], '此刻变化'),
        states: [
          { key: '生' as const, label: { richText: '正在开始', fontSize: 14, color: '#40362f' }, hint: { richText: '什么正在开始？', fontSize: 12, color: '#8b6b58' } },
          { key: '长' as const, label: { richText: '继续培育', fontSize: 14, color: '#40362f' }, hint: { richText: '什么值得继续培育？', fontSize: 12, color: '#8b6b58' } },
          { key: '收' as const, label: { richText: '完成与取舍', fontSize: 14, color: '#40362f' }, hint: { richText: '什么需要完成或收束？', fontSize: 12, color: '#8b6b58' } },
          { key: '藏' as const, label: { richText: '暂停与保存', fontSize: 14, color: '#40362f' }, hint: { richText: '什么需要暂停与保存？', fontSize: 12, color: '#8b6b58' } },
          { key: '暂时说不清' as const, label: { richText: '暂时说不清', fontSize: 14, color: '#40362f' }, hint: { richText: '也可以不急着归类。', fontSize: 12, color: '#8b6b58' } },
        ],
      },
    },
    choice: {
      ...seasonCopyKeys(['stepLabel', 'titleLine1', 'titleLine2', 'leadLine1', 'leadLine2', 'keepLabel', 'keepPlaceholder', 'rejectLabel', 'optionalLabel', 'rejectPlaceholder', 'nextLabel', 'previousLabel', 'footer'], '选择'),
      align: 'left' as 'left' | 'center' | 'right',
      spacing: 'standard' as 'compact' | 'standard' | 'roomy',
    },
    action: {
      ...seasonCopyKeys(['stepLabel', 'titleLine1', 'titleLine2', 'leadLine1', 'leadLine2', 'actionLabel', 'actionPlaceholder', 'restLabel', 'previewLabel', 'previewEmpty', 'footer', 'nextLabel', 'previousLabel'], '行动'),
      align: 'left' as 'left' | 'center' | 'right',
      spacing: 'standard' as 'compact' | 'standard' | 'roomy',
    },
  });
  const observationRecordCopy = () => ({
    ...seasonCopyKeys(['navTitle', 'methodReality', 'methodSeason', 'statusDraft', 'statusSaved', 'stageBase', 'stageNow', 'stageChoice', 'stageAction', 'seasonActionTail', 'experienceLabel', 'changeLabel', 'keepLabel', 'keepLabelOptional', 'stageRejectLabel', 'perspectiveLabel', 'perspectiveNote', 'perspectiveEmpty', 'editAction', 'againAction', 'deleteAction', 'deletingAction', 'emptyValue', 'seasonCardSubtitle'], '观察记录'),
    align: 'left' as 'left' | 'center' | 'right',
    spacing: 'standard' as 'compact' | 'standard' | 'roomy',
  });

  return {
    editVersion: 1,
    title: '实践',
    titleRichText: '日常实践',
    titleFontSize: 12,
    titleColor: '#8b6b58',
    intro: '先回到能承接真实经验的位置。',
    introRichText: '先回到能承接真实经验的位置。',
    introFontSize: 32,
    introColor: '#40362f',
    metaLeftRichText: '实践', metaLeftFontSize: 12, metaLeftColor: '#8b6b58',
    metaRightRichText: '此刻归安', metaRightFontSize: 12, metaRightColor: '#8b6b58',
    observationCopy: {
      metaLeft: { richText: '此刻归安', fontSize: 12, color: '#8b6b58' }, metaRight: { richText: 'PRIVATE PRACTICE', fontSize: 12, color: '#663124' },
      introTitle: { richText: '先把正在发生的事，放在眼前。', fontSize: 28, color: '#663124' }, introDescription: { richText: '辨认感受、关系，以及此刻可以迈出的一步。两种路径都只提供观察，不替你作判断。', fontSize: 14, color: '#40362f' },
      realityContext: { richText: '从经验出发', fontSize: 12, color: '#8b6b58' }, realityTitle: { richText: '从现实处境开始', fontSize: 22, color: '#663124' }, realityDescription: { richText: '沿着正在发生的事，理清感受、需要，以及此刻真正能做的一步。', fontSize: 14, color: '#40362f' }, realityAction: { richText: '开始观察', fontSize: 14, color: '#663124' },
      seasonContext: { richText: '换一个观察角度', fontSize: 12, color: '#8b6b58' }, seasonTitle: { richText: '从四时气韵开始', fontSize: 22, color: '#663124' }, seasonDescription: { richText: '从生日对应的生命牌出发，回看真实经验，辨认一件事中的变化与自己的选择。', fontSize: 14, color: '#40362f' }, seasonGuide: { richText: '先了解四时气韵是什么', fontSize: 13, color: '#663124' }, seasonAction: { richText: '了解方法并开始', fontSize: 14, color: '#663124' },
      privacyLabel: { richText: '仅自己可见', fontSize: 13, color: '#663124' }, privacyCopy: { richText: '所有观察默认私密。你可以修改、删除或随时停止。', fontSize: 12, color: '#76695f' },
      realityStages: {
        situation: realityStage('底色', '此刻，真实发生了什么？', '只写事实也可以，不急着解释。', '写下这一刻', '例如：这周我反复答应了原本不想接下的事……'),
        body: realityStage('此刻', '你现在最明显的感受是什么？', '可以是一种情绪、身体感受，或“暂时说不清”。', '或者，用自己的话写下', '把最接近此刻的感受写下来……'),
        need: realityStage('选择', '此刻，你愿意把选择权放在哪里？', '不是解决全部，只是辨认一个现在可以选择的方向。', '或者，用自己的话写下', '例如：今天先不回复，明早再决定……'),
        nextAction: realityStage('行动', '接下来七天，你愿意做哪一件小事？', '让它小到真的可以发生。', '写下这一件小事', '例如：把那句话写下来，先不发送……', '私密保存这次观察'),
      },
      seasonIntro: seasonIntroCopy(),
      seasonStages: seasonStagesCopy(),
      record: observationRecordCopy(),
    },
    sharedPracticeCopy: Object.fromEntries(sharedCopyKeys.map((key) => [key, { richText: key, fontSize: 12, color: '#40362f' }])),
    footerCopy: {
      brand: { richText: 'MYRIAD SHE', fontSize: 11, color: '#5c493c' },
      line1: { richText: '看见真实经验', fontSize: 16, color: '#40362f' },
      label: { richText: '此刻归安', fontSize: 11, color: '#5c493c' },
      line2: { richText: '让一件小事发生', fontSize: 16, color: '#40362f' },
    },
    entries: [
      { key: 'observation', title: '此刻观察', description: '从现实处境开始，也可以从四时气韵开始', enabled: true, contextRichText: '一个人 · 随时可以开始', contextFontSize: 12, contextColor: '#8b6b58', titleRichText: '此刻观察', titleFontSize: 16, titleColor: '#40362f', descriptionRichText: '从现实处境开始，也可以从四时气韵开始', descriptionFontSize: 13, descriptionColor: '#40362f' },
      { key: 'shared-practice', title: '共同实践', description: '有真实活动时才开放', enabled: false, contextRichText: '与他人 · 从一个问题开始', contextFontSize: 12, contextColor: '#8b6b58', titleRichText: '共同实践', titleFontSize: 16, titleColor: '#40362f', descriptionRichText: '本期线上讨论 · 未来线下相见', descriptionFontSize: 13, descriptionColor: '#40362f' },
      { key: 'daily-goods', title: '日常之物', description: '正在研究·尚未开放', enabled: false, contextRichText: '支持实践的物', contextFontSize: 12, contextColor: '#8b6b58', titleRichText: '日常之物', titleFontSize: 16, titleColor: '#40362f', descriptionRichText: '正在研究·尚未开放', descriptionFontSize: 13, descriptionColor: '#40362f' },
    ],
  };
}

function minePageHarness(editVersion = 1) {
  const events: string[] = [];
  const content = {
    editVersion,
    title: '把正在经历的，留在自己这里。',
    intro: '观察记录保存在你的云端账户。',
    observationHeading: '我的观察',
    emptyTitle: '还没有观察记录。',
    emptyIntro: '从一件真实发生的事开始。',
    startButton: '开始第一次观察',
    discussionHeading: '我参与的讨论',
    discussionCount: '0条本机发言',
    discussionEmptyAction: '还没有留下发言',
    discussionIntro: '示例装载的发言不会计入你的参与。',
    practiceHeading: '线下实践',
    practiceCount: '0 次',
    practiceEmptyTitle: '尚未参加共同实践',
    practiceIntro: '活动开放并真实参与后，会记录在这里。',
    privacyHeading: '选择与隐私',
    privacyAction: '通知与隐私',
  };
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('select edit_version as "editVersion" from content_mine_page')) return { rows: [{ editVersion: content.editVersion }] };
      if (sql.includes('update content_mine_page')) {
        content.title = String(values[0]);
        content.intro = String(values[1]);
        content.observationHeading = String(values[2]);
        content.emptyTitle = String(values[3]);
        content.emptyIntro = String(values[4]);
        content.startButton = String(values[5]);
        content.discussionHeading = String(values[6]);
        content.discussionCount = String(values[7]);
        content.discussionEmptyAction = String(values[8]);
        content.discussionIntro = String(values[9]);
        content.practiceHeading = String(values[10]);
        content.practiceCount = String(values[11]);
        content.practiceEmptyTitle = String(values[12]);
        content.practiceIntro = String(values[13]);
        content.privacyHeading = String(values[14]);
        content.privacyAction = String(values[15]);
        content.editVersion += 1;
        events.push('page:updated');
        return { rows: [{ ...content }] };
      }
      throw new Error(`Unexpected mine page query: ${sql}`);
    },
  } as unknown as PoolClient;
  const database = {
    query: async () => ({ rows: [{ ...content }] }),
    withTransaction: async (callback: (transactionClient: PoolClient) => Promise<unknown>) => callback(client),
  } as unknown as DatabaseService;
  const audit = { record: async (entry: { action: string }) => { events.push(`audit:${entry.action}`); } } as unknown as AuditService;
  const controller = new ContentController(database, {} as StorageService, audit, new ConfigService({}), {} as RedisService, {} as JwtService);
  return { controller, content, events };
}

test('mine page settings are publicly readable and updates are audited with optimistic concurrency', async () => {
  const { controller, content, events } = minePageHarness();
  assert.deepEqual(await controller.minePage(), content);

  const updated = await controller.updateMinePageContent(request, {
    editVersion: 1,
    title: '  新标题  ',
    intro: ' 新说明 ',
    observationHeading: ' 我的观察记录 ',
    emptyTitle: ' 空标题 ',
    emptyIntro: ' 空说明 ',
    startButton: ' 开始观察 ',
    discussionHeading: ' 我参与的讨论 ',
    discussionCount: ' 0条本机发言 ',
    discussionEmptyAction: ' 还没有留下发言 ',
    discussionIntro: ' 讨论说明 ',
    practiceHeading: ' 线下实践 ',
    practiceCount: ' 0 次 ',
    practiceEmptyTitle: ' 尚未参加共同实践 ',
    practiceIntro: ' 实践说明 ',
    privacyHeading: ' 选择与隐私 ',
    privacyAction: ' 通知与隐私 ',
  });
  assert.deepEqual(updated, {
    editVersion: 2,
    title: '  新标题  ',
    intro: ' 新说明 ',
    observationHeading: ' 我的观察记录 ',
    emptyTitle: ' 空标题 ',
    emptyIntro: ' 空说明 ',
    startButton: ' 开始观察 ',
    discussionHeading: ' 我参与的讨论 ',
    discussionCount: ' 0条本机发言 ',
    discussionEmptyAction: ' 还没有留下发言 ',
    discussionIntro: ' 讨论说明 ',
    practiceHeading: ' 线下实践 ',
    practiceCount: ' 0 次 ',
    practiceEmptyTitle: ' 尚未参加共同实践 ',
    practiceIntro: ' 实践说明 ',
    privacyHeading: ' 选择与隐私 ',
    privacyAction: ' 通知与隐私 ',
  });
  assert.deepEqual(await controller.minePage(), updated, 'saved spacing must survive the next public read');
  assert.ok(events.includes('audit:content.mine_page.updated'));

  await assert.rejects(controller.updateMinePageContent(request, {
    editVersion: 1,
    title: '再改一次',
    intro: '说明',
    observationHeading: '我的观察',
    emptyTitle: '空标题',
    emptyIntro: '空说明',
    startButton: '开始观察',
    discussionHeading: '我参与的讨论',
    discussionCount: '0条本机发言',
    discussionEmptyAction: '还没有留下发言',
    discussionIntro: '讨论说明',
    practiceHeading: '线下实践',
    practiceCount: '0 次',
    practiceEmptyTitle: '尚未参加共同实践',
    practiceIntro: '实践说明',
    privacyHeading: '选择与隐私',
    privacyAction: '通知与隐私',
  }), (error: unknown) => {
    if (!(error instanceof ConflictException)) return false;
    const response = error.getResponse();
    return Boolean(response && typeof response === 'object' && 'code' in response && response.code === 'mine_page_content_changed');
  });
});

test('mine page rich text keeps allowed formatting, color, and font size while removing unsafe markup', async () => {
  const { controller, content } = minePageHarness();
  const updated = await controller.updateMinePageContent(request, {
    ...content,
      title: '<p><strong>新标题</strong><span style="font-size: 32px; color: rgb(255, 0, 32); background-image: url(javascript:alert(1))">红色文字</span><script>alert(1)</script></p>',
  });
    assert.equal(updated.title, '<p><strong>新标题</strong><span style="font-size:32px;color:#ff0020">红色文字</span></p>');
  assert.equal(updated.intro, content.intro);
});

test('rich text sanitizer preserves typography while removing unsafe styles and out-of-range values', () => {
  const html = sanitizeRichText(
    '<p style="text-align:center;line-height:1.8;background:red">标题</p>'
      + '<span style="font-size:18px;color:#663124;text-align:right;line-height:2;background:blue">文字</span>'
      + '<p style="text-align:justify;line-height:9">正文</p>'
      + '<span style="font-size:8px;color:javascript:alert(1);text-align:center">越界</span>'
      + '<ol><li style="text-align:center">一</li><li>二</li></ol>',
    1000,
    '测试富文本',
  );
  assert.equal(
    html,
    '<p style="text-align:center;line-height:1.8">标题</p>'
      + '<span style="font-size:18px;color:#663124;text-align:right;line-height:2">文字</span>'
      + '<p style="text-align:justify">正文</p>'
      + '<span style="text-align:center">越界</span>'
      + '<ol><li style="text-align:center">一</li><li>二</li></ol>',
  );
});

test('rich text preserves authored whitespace across sanitizing, formatting, and plain-text fallback', () => {
  const source = '  <p>  开头  <strong onclick="alert(1)">中间   文字</strong>  </p><p>　第二行&nbsp; </p>  ';
  const sanitized = sanitizeRichText(source, 100, '排版文案');
  assert.equal(sanitized, source.replace(' onclick="alert(1)"', ''));
  assert.equal(plainTextFromRichText(sanitized, true), '  \n  开头  中间   文字  \n　第二行    ');
  assert.equal(plainTextFromRichText(sanitized), '开头 中间 文字 第二行');
  assert.equal(plainTextFromRichText('第一行<div>  第二行  </div>', true), '第一行\n  第二行  ');
  assert.equal(plainTextFromRichText('<p>一</p><p></p><p>二<br/></p>', true), '一\n\n二\n');
});

test('preserving whitespace still rejects empty copy and counts spaces toward text limits', () => {
  assert.throws(() => sanitizeRichText(' <p>&nbsp;　 </p> ', 20, '标题'), BadRequestException);
  assert.throws(() => sanitizeRichText('  字  ', 4, '标题'), BadRequestException);
  assert.equal(sanitizeRichText('  字  ', 5, '标题'), '  字  ');
  const { controller } = issueEditHarness(1);
  const normalize = (label: string) => (controller as unknown as { normalizeIssueInput: (body: unknown, required: boolean) => unknown }).normalizeIssueInput({ label }, false);
  assert.throws(() => normalize(' '.repeat(120) + '标签'), BadRequestException);
  assert.throws(() => normalize('   '), BadRequestException);
});

test('mine page rich text drops unsafe and out-of-range font sizes', async () => {
  const { controller, content } = minePageHarness();
  const updated = await controller.updateMinePageContent(request, {
    ...content,
    title: '<span style="font-size: 120px">大字</span><span style="font-size: 16em">相对尺寸</span>',
  });
  assert.equal(updated.title, '<span>大字</span><span>相对尺寸</span>');
});

test('mine page rich text rejects empty markup and visible text beyond the field limit', async () => {
  const { controller, content } = minePageHarness();
  await assert.rejects(controller.updateMinePageContent(request, { ...content, title: '<p><br></p>' }), BadRequestException);
  await assert.rejects(controller.updateMinePageContent(request, { ...content, title: `<p>${'字'.repeat(101)}</p>` }), BadRequestException);
});

function issueEditHarness(editVersion: number, cacheInvalidation = true) {
  const events: string[] = [];
  const issue = {
    id: '00000000-0000-4000-8000-000000000001',
    coverObjectKey: null,
    microVoiceObjectKey: null,
    homeBackgroundObjectKey: null,
    code: 'issue-03',
    status: 'draft' as const,
    editVersion,
  };
  const client = {
    query: async (sql: string) => {
      if (sql.includes('pg_advisory_xact_lock')) {
        events.push('content:locked');
        return { rows: [] };
      }
      if (sql.includes('from content_issues where id = $1 for update')) {
        events.push('issue:locked');
        return { rows: [{ ...issue }] };
      }
      if (sql.startsWith('update content_issues set')) {
        events.push(sql);
        return { rows: [{ ...issue, editVersion: issue.editVersion + 1 }] };
      }
      if (sql.includes('insert into audit_logs')) {
        events.push('audit:recorded');
        return { rows: [] };
      }
      throw new Error(`Unexpected test query: ${sql}`);
    },
  } as unknown as PoolClient;
  const database = {
    withTransaction: async (callback: (transactionClient: PoolClient) => Promise<unknown>) => {
      events.push('transaction:begin');
      try {
        const result = await callback(client);
        events.push('transaction:commit');
        return result;
      } catch (error) {
        events.push('transaction:rollback');
        throw error;
      }
    },
  } as unknown as DatabaseService;
  const redis = { delete: async () => { events.push('cache:deleted'); return cacheInvalidation; } } as unknown as RedisService;
  const controller = new ContentController(database, {} as StorageService, new AuditService(database), new ConfigService({}), redis, {} as JwtService);
  return { controller, events, issue };
}

type IssueLifecycleHarnessOptions = {
  status?: 'draft' | 'published' | 'archived';
  editVersion?: number;
  cacheInvalidation?: boolean;
  missing?: boolean;
};

function issueLifecycleHarness(options: IssueLifecycleHarnessOptions = {}) {
  const events: string[] = [];
  const auditEntries: Array<Record<string, unknown>> = [];
  const issue = {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'issue-03',
    status: options.status ?? 'published',
    editVersion: options.editVersion ?? 3,
    publishedVersion: 2,
  };
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('from content_issues where id = $1 for update')) {
        events.push('issue:locked');
        return { rows: options.missing ? [] : [{ ...issue }] };
      }
      if (sql.startsWith('update content_issues set status = $1')) {
        events.push('issue:updated');
        return { rows: [{ ...issue, status: values[0], editVersion: issue.editVersion + 1 }] };
      }
      if (sql.startsWith('delete from content_issue_publications')) {
        events.push('publications:deleted');
        return { rows: [] };
      }
      if (sql.startsWith('delete from content_issues')) {
        events.push('issue:deleted');
        return { rows: [] };
      }
      throw new Error(`Unexpected test query: ${sql}`);
    },
  } as unknown as PoolClient;
  const database = {
    withTransaction: async (callback: (transactionClient: PoolClient) => Promise<unknown>) => {
      events.push('transaction:begin');
      try {
        const result = await callback(client);
        events.push('transaction:commit');
        return result;
      } catch (error) {
        events.push('transaction:rollback');
        throw error;
      }
    },
  } as unknown as DatabaseService;
  const audit = {
    record: async (entry: Record<string, unknown>) => {
      auditEntries.push(entry);
      events.push(`audit:${String(entry.action)}`);
    },
  } as unknown as AuditService;
  const redis = {
    delete: async () => {
      events.push('cache:deleted');
      return options.cacheInvalidation ?? true;
    },
  } as unknown as RedisService;
  const controller = new ContentController(database, {} as StorageService, audit, new ConfigService({}), redis, {} as JwtService);
  return { controller, events, auditEntries };
}

test('public practice content is read from the cloud database', async () => {
  const { controller, events } = practiceHarness();
  const result = await controller.practice();

  assert.equal(result.title, '实践');
  assert.equal(result.entries.length, 3);
  assert.equal(result.entries[0].enabled, true);
  assert.ok(events.includes('transaction:repeatable-read'));
});

test('practice page footer falls back to the published defaults when old data has no footer', async () => {
  const { controller, page } = practiceHarness();
  (page as unknown as { footerCopy?: unknown }).footerCopy = undefined;

  const result = await controller.practice();

  assert.deepEqual(result.footerCopy, {
    brand: { richText: 'MYRIAD SHE', fontSize: 11, color: '#5c493c' },
    line1: { richText: '看见真实经验', fontSize: 16, color: '#40362f' },
    label: { richText: '此刻归安', fontSize: 11, color: '#5c493c' },
    line2: { richText: '让一件小事发生', fontSize: 16, color: '#40362f' },
  });
});

test('admin practice refresh normalizes a legacy draft without footer copy', async () => {
  const draft = practiceUpdate();
  const draftContent = { ...draft } as Record<string, unknown>;
  delete draftContent.footerCopy;
  const { controller } = practiceHarness({ draftContent, draftEditVersion: 30 });

  const result = await controller.managePractice();

  assert.equal(result.draft, true);
  assert.equal(result.editVersion, 30);
  assert.equal(result.entries.length, 3);
  assert.deepEqual(result.footerCopy, draft.footerCopy);
});

test('practice page footer preserves rich text, font size, and color', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.footerCopy.brand = { richText: '<strong>MYRIAD</strong><br/>SHE<script>alert(1)</script>', fontSize: 13, color: '#663124' };
  update.footerCopy.line1 = { richText: '<em>看见真实经验</em>', fontSize: 18, color: '#5C493C' };
  update.footerCopy.label = { richText: '此刻归安', fontSize: 12, color: '#8b6b58' };
  update.footerCopy.line2 = { richText: '让一件小事发生', fontSize: 20, color: '#40362f' };

  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.footerCopy.brand.richText, '<strong>MYRIAD</strong><br/>SHE');
  assert.equal(result.footerCopy.brand.fontSize, 13);
  assert.equal(result.footerCopy.brand.color, '#663124');
  assert.equal(result.footerCopy.line1.richText, '<em>看见真实经验</em>');
  assert.equal(result.footerCopy.line1.fontSize, 18);
  assert.equal(result.footerCopy.label.fontSize, 12);
  assert.equal(result.footerCopy.line2.fontSize, 20);
});

test('orphan media listing rejects malformed pagination before storage access', async () => {
  const storage = { listObjects: async () => { throw new Error('storage should not be accessed'); } } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  await assert.rejects(controller.listOrphanMedia('many'), BadRequestException);
});

test('orphan media listing trims continuation tokens before storage access', async () => {
  let receivedToken: string | undefined;
  const storage = { listObjects: async (_prefix: string, _limit: number, token?: string) => {
    receivedToken = token;
    return { items: [], continuationToken: null, hasMore: false };
  } } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);
  await controller.listOrphanMedia(undefined, '  next-token  ');
  assert.equal(receivedToken, 'next-token');
});

test('orphan media listing ignores unmanaged content prefixes', async () => {
  let queriedKeys: unknown[] = [];
  const storage = {
    listObjects: async () => ({
      items: [
        { objectKey: 'content/private/report.json', size: 1, lastModified: new Date(Date.now() - 25 * 60 * 60 * 1000) },
        { objectKey: 'content/image/old.webp', size: 1, lastModified: new Date(Date.now() - 25 * 60 * 60 * 1000) },
      ], continuationToken: null, hasMore: false,
    }),
  } as unknown as StorageService;
  const database = {
    query: async (_sql: string, values: unknown[]) => {
      queriedKeys = values;
      return { rows: [] };
    },
  } as unknown as DatabaseService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  const result = await controller.listOrphanMedia();

  assert.deepEqual(result.items.map((item) => item.objectKey), ['content/image/old.webp']);
  assert.deepEqual(queriedKeys, [['content/image/old.webp']]);
});

test('audio library lists every managed uploaded audio object with pagination metadata', async () => {
  let received: { prefix: string; limit: number; token?: string } | null = null;
  const storage = {
    listObjects: async (prefix: string, limit: number, token?: string) => {
      received = { prefix, limit, token };
      return {
        items: [
          { objectKey: 'content/audio/first.mp3', size: 12, lastModified: new Date('2026-10-01T00:00:00Z') },
          { objectKey: 'content/audio/', size: 0, lastModified: null },
          { objectKey: 'content/image/not-audio.webp', size: 8, lastModified: null },
        ], continuationToken: 'next-page', hasMore: true,
      };
    },
  } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  const result = await controller.listAudioMedia('25', '  cursor  ');

  assert.deepEqual(received, { prefix: 'content/audio/', limit: 25, token: 'cursor' });
  assert.deepEqual(result, {
    items: [{ objectKey: 'content/audio/first.mp3', size: 12, lastModified: '2026-10-01T00:00:00.000Z' }],
    continuationToken: 'next-page', hasMore: true,
  });
  await assert.rejects(controller.listAudioMedia('many'), BadRequestException);
  await assert.rejects(controller.listAudioMedia(undefined, 'x'.repeat(2049)), BadRequestException);
});

test('audio objects are retained and never enter the orphan cleanup list', async () => {
  let deleteCalled = false;
  const storage = {
    listObjects: async () => ({ items: [{ objectKey: 'content/audio/kept.mp3', size: 12, lastModified: new Date(Date.now() - 48 * 60 * 60 * 1000) }], continuationToken: null, hasMore: false }),
    objectMetadata: async () => ({ contentType: 'audio/mpeg', contentLength: 12, lastModified: new Date(Date.now() - 48 * 60 * 60 * 1000) }),
    deleteObject: async () => { deleteCalled = true; },
  } as unknown as StorageService;
  const database = { query: async () => ({ rows: [] }) } as unknown as DatabaseService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual((await controller.listOrphanMedia()).items, []);
  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey: 'content/audio/kept.mp3', purpose: 'orphan' }), ConflictException);
  assert.equal(deleteCalled, false);
});

test('published issue lookup trims a valid code and rejects invalid lengths', async () => {
  const queried: unknown[] = [];
  const database = {
    query: async (_sql: string, values: unknown[]) => {
      queried.push(...values);
      return { rows: [{ code: 'issue-02', label: 'ISSUE 02', question: '问题' }] };
    },
  } as unknown as DatabaseService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual(await controller.publishedIssue('  issue-02  '), { code: 'issue-02', label: 'ISSUE 02', question: '问题' });
  assert.deepEqual(queried, ['issue-02']);
  await assert.rejects(controller.publishedIssue(' '), BadRequestException);
  await assert.rejects(controller.publishedIssue('x'.repeat(65)), BadRequestException);
});

test('public media view rejects oversized object keys before database access', async () => {
  const database = { query: async () => { throw new Error('database should not be queried'); } } as unknown as DatabaseService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  await assert.rejects(controller.mediaViewUrl(`content/image/${'x'.repeat(600)}`), BadRequestException);
  await assert.rejects(controller.mediaViewUrl('content/image/'), BadRequestException);
  await assert.rejects(controller.mediaViewUrl('content/audio/'), BadRequestException);
  await assert.rejects(controller.mediaViewUrl('content/image/../private/file.webp'), BadRequestException);
  await assert.rejects(controller.mediaViewUrl('content/image/./file.webp'), BadRequestException);
  await assert.rejects(controller.mediaViewUrl('content/image/file.webp?raw=1'), BadRequestException);
});

test('admin image preview reuses a stable cacheable URL after metadata validation', async () => {
  const validatedKeys: string[] = [];
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async (key: string) => { validatedKeys.push(key); return { contentType: 'image/webp', contentLength: 1, lastModified: new Date() }; },
    createPublicUrl: (key: string) => {
      assert.equal(validatedKeys.at(-1), key);
      return `https://storage.invalid/${key}`;
    },
    createDownloadUrl: async () => { throw new Error('Images must not receive a new signed URL'); },
  } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  const expected = { url: 'https://storage.invalid/content/image/draft.webp', expiresIn: 3600 };
  assert.deepEqual(await controller.mediaPreviewUrl('  content/image/draft.webp  '), expected);
  assert.deepEqual(await controller.mediaPreviewUrl('content/image/draft.webp'), expected);
  assert.deepEqual(validatedKeys, ['content/image/draft.webp', 'content/image/draft.webp']);
  await assert.rejects(controller.mediaPreviewUrl('content/image/../private.webp'), BadRequestException);
});

test('admin audio and video previews keep signed URLs', async () => {
  const signedKeys: string[] = [];
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async (key: string) => ({ contentType: key.startsWith('content/audio/') ? 'audio/mpeg' : 'video/mp4', contentLength: 1, lastModified: new Date() }),
    createPublicUrl: () => { throw new Error('Private media must not receive public URLs'); },
    createDownloadUrl: async (key: string) => { signedKeys.push(key); return { url: 'https://storage.invalid/signed-preview', expiresIn: 3600 }; },
  } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);
  for (const key of ['content/audio/draft.mp3', 'content/video/draft.mp4']) {
    assert.deepEqual(await controller.mediaPreviewUrl(key), { url: 'https://storage.invalid/signed-preview', expiresIn: 3600 });
  }
  assert.deepEqual(signedKeys, ['content/audio/draft.mp3', 'content/video/draft.mp4']);
});

test('admin media preview refuses invalid metadata without generating a URL', async () => {
  let generated = false;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'application/octet-stream', contentLength: 2048, lastModified: new Date() }),
    createPublicUrl: () => { generated = true; return 'https://storage.invalid/should-not-publish'; },
    createDownloadUrl: async () => { generated = true; return { url: 'https://storage.invalid/should-not-sign', expiresIn: 3600 }; },
  } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  await assert.rejects(controller.mediaPreviewUrl('content/image/invalid.bin'), NotFoundException);
  assert.equal(generated, false);
});

test('media deletion rejects directory marker object keys', async () => {
  const controller = new ContentController({} as DatabaseService, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey: 'content/image/', purpose: 'orphan' }), BadRequestException);
  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey: 'content/audio/', purpose: 'orphan' }), BadRequestException);
});

test('issue media validation rejects directory marker object keys before storage lookup', async () => {
  let metadataLookups = 0;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => { metadataLookups += 1; return { contentType: 'image/webp', contentLength: 1 }; },
  } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);
  const validate = (controller as unknown as { validateMediaKeys: (input: { coverObjectKey?: string; microVoiceObjectKey?: string; homeBackgroundObjectKey?: string }) => Promise<void> }).validateMediaKeys.bind(controller);

  await assert.rejects(validate({ coverObjectKey: 'content/image/' }), BadRequestException);
  await assert.rejects(validate({ microVoiceObjectKey: 'content/audio/' }), BadRequestException);
  await assert.rejects(validate({ homeBackgroundObjectKey: 'content/audio/background.mp3' }), BadRequestException);
  assert.equal(metadataLookups, 0);
});

test('home cache misses recheck Redis under the content lock', async () => {
  const events: string[] = [];
  const cached = {
    issue: null,
    question: '',
    sections: ['人物与档案', '实践与观察', '共同实践', '日常之物'],
  };
  let cacheReads = 0;
  const database = {
    withSessionAdvisoryLock: async (key: string, callback: (client: PoolClient) => Promise<unknown>) => {
      events.push(`lock:${key}`);
      return callback({ query: async () => { throw new Error('database should not be queried after the locked cache hit'); } } as unknown as PoolClient);
    },
  } as unknown as DatabaseService;
  const redis = {
    getJson: async () => {
      cacheReads += 1;
      return cacheReads === 2 ? cached : null;
    },
    setJson: async () => { throw new Error('cache hit should not be overwritten'); },
  } as unknown as RedisService;
  const controller = new ContentController(
    database,
    {} as StorageService,
    {} as AuditService,
    new ConfigService({}),
    redis,
    {} as JwtService,
  );

  assert.deepEqual(await controller.home(), {
    issue: null,
    question: '',
    coverUrl: '',
    microVoice: { title: '', duration: '', url: '', enabled: false },
    sections: cached.sections,
    publishedVersion: 0,
    modules: [],
  });
  assert.equal(cacheReads, 2);
  assert.deepEqual(events, ['lock:myriad-she-content-media']);
});

test('home cache hits use stable public image URLs and freshly signed audio URLs', async () => {
  const cached = {
    issue: {
      code: 'issue-02', label: 'ISSUE 02', month: 'Sep 2026', theme: '松开', question: '最近有什么不想再握紧的？',
      labelRichText: '', monthRichText: '', themeRichText: '', questionRichText: '',
      microVoiceTitle: '微声音 01', microVoiceDuration: '01:12',
      homeMetaRichText: '', homeMetaFontSize: 16, homeMetaColor: '#40362f',
      homeCoverCaptionLeft: '人物纪实·时雨', homeCoverCaptionRight: '本期封面',
      homeCoverCaptionLeftRichText: '', homeCoverCaptionRightRichText: '',
      coverObjectKey: 'content/image/2026-09/cover.webp', microVoiceObjectKey: 'content/audio/2026-09/voice.mp3',
      homeBackgroundObjectKey: 'content/image/2026-09/background.webp',
    },
    question: '最近有什么不想再握紧的？',
    sections: ['人物与档案', '实践与观察', '共同实践', '日常之物'],
    modules: [{
      id: 'module-cover', type: 'cover', order: 0, enabled: true,
      imageObjectKey: 'content/image/2026-09/module-cover.webp',
    }],
  };
  let signed = 0;
  const redis = { getJson: async () => cached } as unknown as RedisService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async (key: string) => ({
      contentType: key.includes('/image/') ? 'image/webp' : 'audio/mpeg',
      contentLength: 1,
    }),
    createDownloadUrl: async (key: string) => ({ url: `${key}?signature=${++signed}`, expiresIn: 3600 }),
    createPublicUrl: (key: string) => `https://public.invalid/${key}`,
  } as unknown as StorageService;
  const database = {
    withSessionAdvisoryLock: async (_key: string, callback: (client: PoolClient) => Promise<unknown>) => {
      return callback({ query: async () => { throw new Error('database should not be queried after the locked cache hit'); } } as unknown as PoolClient);
    },
  } as unknown as DatabaseService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), redis, {} as JwtService);

  const first = await controller.home();
  const second = await controller.home();

  assert.equal(first.coverUrl, 'https://public.invalid/content/image/2026-09/cover.webp');
  assert.equal(first.issue?.homeBackgroundUrl, 'https://public.invalid/content/image/2026-09/background.webp');
  assert.equal(first.microVoice.url.endsWith('signature=1'), true);
  assert.equal(second.coverUrl, first.coverUrl);
  assert.equal(second.issue?.homeBackgroundUrl, first.issue?.homeBackgroundUrl);
  assert.equal(second.microVoice.url.endsWith('signature=2'), true);
  assert.equal((first.modules[0] as unknown as { imageUrl: string }).imageUrl, 'https://public.invalid/content/image/2026-09/module-cover.webp');
  assert.equal((second.modules[0] as unknown as { imageUrl: string }).imageUrl, 'https://public.invalid/content/image/2026-09/module-cover.webp');
  assert.equal(signed, 2);
});

test('home cache entries created before background support remain readable', async () => {
  const cached = {
    issue: {
      code: 'issue-02', label: 'ISSUE 02', month: 'Sep 2026', theme: '松开', question: '最近有什么不想再握紧的？',
      labelRichText: '', monthRichText: '', themeRichText: '', questionRichText: '',
      microVoiceTitle: null, microVoiceDuration: null,
      homeMetaRichText: '', homeMetaFontSize: 16, homeMetaColor: '#40362f',
      homeCoverCaptionLeft: '人物纪实·时雨', homeCoverCaptionRight: '本期封面',
      homeCoverCaptionLeftRichText: '', homeCoverCaptionRightRichText: '',
      coverObjectKey: null, microVoiceObjectKey: null,
    },
    question: '最近有什么不想再握紧的？',
    sections: ['人物与档案'],
    publishedVersion: 3,
    modules: [],
  };
  const database = {
    withSessionAdvisoryLock: async (_key: string, callback: (client: PoolClient) => Promise<unknown>) => {
      return callback({ query: async () => { throw new Error('database should not be queried after the locked cache hit'); } } as unknown as PoolClient);
    },
  } as unknown as DatabaseService;
  const controller = new ContentController(
    database,
    {} as StorageService,
    {} as AuditService,
    new ConfigService({}),
    { getJson: async () => cached } as unknown as RedisService,
    {} as JwtService,
  );

  const result = await controller.home();

  assert.equal(result.issue?.homeBackgroundUrl, '');
  assert.equal(result.publishedVersion, 3);
});

test('home cache rejects unsafe media object keys before signing', () => {
  const controller = new ContentController({} as DatabaseService, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);
  const isCache = (controller as unknown as { isPublicHomeCache: (value: unknown) => boolean }).isPublicHomeCache.bind(controller);
  const cached = {
    issue: {
      code: 'issue-02', label: 'ISSUE 02', month: 'Sep 2026', theme: '松开', question: '最近有什么不想再握紧的？',
      labelRichText: '', monthRichText: '', themeRichText: '', questionRichText: '',
      microVoiceTitle: null, microVoiceDuration: null,
      homeMetaRichText: '', homeMetaFontSize: 16, homeMetaColor: '#40362f',
      homeCoverCaptionLeft: '人物纪实·时雨', homeCoverCaptionRight: '本期封面',
      homeCoverCaptionLeftRichText: '', homeCoverCaptionRightRichText: '',
      coverObjectKey: 'content/image/../private/cover.webp', microVoiceObjectKey: null,
    },
    question: '最近有什么不想再握紧的？',
    sections: ['人物与档案'],
  };
  assert.equal(isCache(cached), false);
});

test('practice content allows every directory switch', async () => {
  const { controller, events } = practiceHarness();
  const disabledObservation = practiceUpdate();
  disabledObservation.entries[0].enabled = false;
  const savedObservation = await controller.updatePracticeContent(request, disabledObservation);
  assert.equal(savedObservation.entries.find((entry) => entry.key === 'observation')?.enabled, false);
  const enabledSharedPractice = practiceUpdate();
  enabledSharedPractice.editVersion = 2;
  enabledSharedPractice.entries[1].enabled = true;
  const saved = await controller.updatePracticeContent(request, enabledSharedPractice);
  assert.equal(saved.entries.find((entry) => entry.key === 'shared-practice')?.enabled, true);
  const enabledGoods = practiceUpdate();
  enabledGoods.editVersion = 3;
  enabledGoods.entries[2].enabled = true;
  const savedGoods = await controller.updatePracticeContent(request, enabledGoods);
  assert.equal(savedGoods.entries.find((entry) => entry.key === 'daily-goods')?.enabled, true);
  assert.equal(events.filter((event) => event === 'audit:content.practice.updated').length, 3);
});

test('publishing a practice draft preserves the independently saved daily-goods switch', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.entries[2].enabled = true;
  const adminRequest = { user: { sub: 'admin:test', role: 'super_admin' } } as Request & { user: { sub: string; role: string } };

  const result = await controller.updatePracticeContent(adminRequest, update, true);

  assert.equal(result.entries.find((entry) => entry.key === 'daily-goods')?.enabled, true);
});

test('practice copy updates save atomically with metadata audit while entries stay gated', async () => {
  const { controller, events } = practiceHarness();
  const update = practiceUpdate();
  update.title = '回到实践';
  update.titleRichText = '回到实践';
  update.entries[1].title = '真实相遇';
  update.entries[1].titleRichText = '真实相遇';
  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.title, '回到实践');
  assert.equal(result.entries.find((entry) => entry.key === 'shared-practice')?.title, '真实相遇');
  assert.equal(result.entries.find((entry) => entry.key === 'shared-practice')?.enabled, false);
  assert.equal(result.entries.find((entry) => entry.key === 'shared-practice')?.titleRichText, '真实相遇');
  assert.equal(result.editVersion, 2);
  assert.equal(events.at(-2), 'audit:content.practice.published');
  assert.equal(events.at(-1), 'transaction:commit');
  assert.equal(events.filter((event) => event.startsWith('entry:updated:')).length, 3);
});

test('practice directory deletion removes only omitted directories', async () => {
  const { controller, entries, events } = practiceHarness();
  const update = practiceUpdate();
  update.entries.splice(1, 1);
  update.entries.push({
    key: 'new-directory-01', title: '慢慢练习', description: '从日常开始', enabled: false,
    contextRichText: '给自己一点时间', contextFontSize: 12, contextColor: '#8b6b58',
    titleRichText: '慢慢练习', titleFontSize: 18, titleColor: '#40362f',
    descriptionRichText: '从日常开始', descriptionFontSize: 13, descriptionColor: '#40362f',
  });

  const result = await controller.updatePracticeContent(request, update);

  assert.deepEqual(result.entries.map((entry) => entry.key), ['observation', 'daily-goods', 'new-directory-01']);
  assert.deepEqual(entries.map((entry) => entry.key), ['observation', 'daily-goods', 'new-directory-01']);
  assert.equal(events.includes('entries:deleted-unsubmitted'), true);
  assert.equal(events.includes('entries:reordered'), true);
});

test('practice directory persists separate rich-text lines with typography', async () => {
  const { controller, events } = practiceHarness();
  const update = practiceUpdate();
  update.entries[0].contextRichText = '<strong>独处</strong> · 随时可以开始<script>alert(1)</script>';
  update.entries[0].contextFontSize = 15;
  update.entries[0].contextColor = '#8B6B58';
  update.entries[0].titleRichText = '<em>回到此刻</em>';
  update.entries[0].titleFontSize = 20;
  update.entries[0].titleColor = '#663124';
  update.entries[0].descriptionRichText = '从真实处境开始<br/>允许自己慢一点';
  update.entries[0].descriptionFontSize = 14;
  update.entries[0].descriptionColor = '#40362f';

  const result = await controller.updatePracticeContent(request, update);
  const entry = result.entries.find((item) => item.key === 'observation')!;
  assert.equal(entry.contextRichText, '<strong>独处</strong> · 随时可以开始');
  assert.equal(entry.contextFontSize, 15);
  assert.equal(entry.titleRichText, '<em>回到此刻</em>');
  assert.equal(entry.title, '回到此刻');
  assert.equal(entry.descriptionRichText, '从真实处境开始<br/>允许自己慢一点');
  assert.equal(entry.descriptionFontSize, 14);
  assert.ok(events.includes('entry:updated:observation'));
});

test('practice page description preserves line breaks and typography', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.introRichText = '<strong>先回到能承接真实经验的</strong><br/>位置。';
  update.introFontSize = 32;
  update.introColor = '#663124';

  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.introRichText, '<strong>先回到能承接真实经验的</strong><br/>位置。');
  assert.equal(result.intro, '先回到能承接真实经验的\n位置。');
  assert.equal(result.introFontSize, 32);
  assert.equal(result.introColor, '#663124');
});

test('practice page header labels preserve rich text, line breaks, font size, and color', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.metaLeftRichText = '<strong>实</strong><br/>践';
  update.metaLeftFontSize = 14;
  update.metaLeftColor = '#663124';
  update.metaRightRichText = '<em>此刻归安</em>';
  update.metaRightFontSize = 13;
  update.metaRightColor = '#8b6b58';

  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.metaLeftRichText, '<strong>实</strong><br/>践');
  assert.equal(result.metaLeftFontSize, 14);
  assert.equal(result.metaLeftColor, '#663124');
  assert.equal(result.metaRightRichText, '<em>此刻归安</em>');
  assert.equal(result.metaRightFontSize, 13);
  assert.equal(result.metaRightColor, '#8b6b58');
});

test('practice observation copy keeps text and line breaks while enforcing the fixed presentation', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.observationCopy.introTitle = { richText: '<strong>先把正在</strong><br/>发生的事<script>alert(1)</script>', fontSize: 32, color: '#663124' };
  update.observationCopy.realityAction = { richText: '<span style="color:#ff0000;font-size:18px">现在开始</span>', fontSize: 16, color: '#663124' };

  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.observationCopy.introTitle.richText, '先把正在<br/>发生的事');
  assert.equal(result.observationCopy.introTitle.fontSize, 32);
  assert.equal(result.observationCopy.introTitle.color, '#663124');
  assert.equal(result.observationCopy.realityAction.richText, '现在开始');
});

test('reality stage copy preserves safe rich text, sizing, color, and layout', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.observationCopy.realityStages.situation.title = {
    richText: '<strong>此刻，真实</strong><br/><span style="color:#663124;font-size:34px">发生了什么？</span><script>alert(1)</script>',
    fontSize: 30,
    color: '#40362f',
  };
  update.observationCopy.realityStages.need.align = 'center';
  update.observationCopy.realityStages.need.spacing = 'roomy';

  const result = await controller.updatePracticeContent(request, update);

  assert.match(result.observationCopy.realityStages.situation.title.richText, /<strong>此刻，真实<\/strong><br\/>/);
  assert.match(result.observationCopy.realityStages.situation.title.richText, /<span style="font-size:34px;color:#663124">发生了什么？<\/span>/);
  assert.doesNotMatch(result.observationCopy.realityStages.situation.title.richText, /script|alert/);
  assert.equal(result.observationCopy.realityStages.situation.title.fontSize, 30);
  assert.equal(result.observationCopy.realityStages.situation.title.color, '#40362f');
  assert.equal(result.observationCopy.realityStages.need.align, 'center');
  assert.equal(result.observationCopy.realityStages.need.spacing, 'roomy');
});

test('reality stage copy fills legacy data and rejects unsupported layout values', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  delete (update.observationCopy as Record<string, unknown>).realityStages;

  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.observationCopy.realityStages.situation.stageLabel.richText, '底色');
  assert.equal(result.observationCopy.realityStages.nextAction.title.richText, '接下来七天，你愿意做哪一件小事？');
  assert.equal(result.observationCopy.realityStages.nextAction.nextLabel.richText, '私密保存这次观察');

  const { controller: invalidController } = practiceHarness();
  const invalid = practiceUpdate();
  (invalid.observationCopy.realityStages.body as unknown as Record<string, unknown>).align = 'justify';
  (invalid.observationCopy.realityStages.body as unknown as Record<string, unknown>).spacing = 'dense';
  const fallback = await invalidController.updatePracticeContent(request, invalid);

  assert.equal(fallback.observationCopy.realityStages.body.align, 'left');
  assert.equal(fallback.observationCopy.realityStages.body.spacing, 'standard');
});

test('season intro copy preserves rich text, sizing, color, and page layout', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.observationCopy.seasonIntro.heroTitle = {
    richText: '<strong>从一个生日，</strong><br/><span style="font-size:34px;color:#663124">开启一次观察。</span><script>alert(1)</script>',
    fontSize: 30,
    color: '#40362f',
  };
  update.observationCopy.seasonIntro.guideParagraphOne = {
    richText: '<em>生命牌</em>来自一种以生日对应纸牌的传统符号体系。',
    fontSize: 12,
    color: '#663124',
  };
  update.observationCopy.seasonIntro.align = 'center';
  update.observationCopy.seasonIntro.spacing = 'roomy';

  const result = await controller.updatePracticeContent(request, update);

  assert.match(result.observationCopy.seasonIntro.heroTitle.richText, /<strong>从一个生日，<\/strong><br\/>/);
  assert.match(result.observationCopy.seasonIntro.heroTitle.richText, /<span style="font-size:34px;color:#663124">开启一次观察。<\/span>/);
  assert.doesNotMatch(result.observationCopy.seasonIntro.heroTitle.richText, /script|alert/);
  assert.match(result.observationCopy.seasonIntro.guideParagraphOne.richText, /<em>生命牌<\/em>/);
  assert.equal(result.observationCopy.seasonIntro.heroTitle.fontSize, 30);
  assert.equal(result.observationCopy.seasonIntro.heroTitle.color, '#40362f');
  assert.equal(result.observationCopy.seasonIntro.guideParagraphOne.color, '#663124');
  assert.equal(result.observationCopy.seasonIntro.align, 'center');
  assert.equal(result.observationCopy.seasonIntro.spacing, 'roomy');
});

test('season intro copy fills legacy data and rejects unsupported layout values', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  delete (update.observationCopy as Record<string, unknown>).seasonIntro;

  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.observationCopy.seasonIntro.navTitle.richText, '四时气韵');
  assert.equal(result.observationCopy.seasonIntro.heroTitle.richText, '从一个生日，<br/>开启一次观察。');
  assert.equal(result.observationCopy.seasonIntro.primaryAction.richText, '查看我的生命牌');
  assert.equal(result.observationCopy.seasonIntro.align, 'left');
  assert.equal(result.observationCopy.seasonIntro.spacing, 'standard');

  const { controller: invalidController } = practiceHarness();
  const invalid = practiceUpdate();
  (invalid.observationCopy.seasonIntro as unknown as Record<string, unknown>).align = 'justify';
  (invalid.observationCopy.seasonIntro as unknown as Record<string, unknown>).spacing = 'dense';
  const fallback = await invalidController.updatePracticeContent(request, invalid);

  assert.equal(fallback.observationCopy.seasonIntro.align, 'left');
  assert.equal(fallback.observationCopy.seasonIntro.spacing, 'standard');
});

test('season stages preserve rich copy, typography, layout, and fixed option order', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  const seasonStages = update.observationCopy.seasonStages;
  seasonStages.card.stageLabel = {
    richText: '<strong>新的底色</strong><br/><span style="color:#663124;font-size:34px">阶段名</span><script>alert(1)</script>',
    fontSize: 32,
    color: '#123456',
  };
  seasonStages.card.align = 'center';
  seasonStages.card.spacing = 'roomy';
  seasonStages.now.align = 'right';
  seasonStages.now.spacing = 'compact';
  seasonStages.choice.align = 'center';
  seasonStages.choice.spacing = 'standard';
  seasonStages.action.align = 'left';
  seasonStages.action.spacing = 'roomy';

  const relations = seasonStages.now.recent.relations;
  relations[0] = { ...relations[0], key: '有共鸣' as never };
  relations[1] = {
    ...relations[1],
    label: { richText: '<em>部分有关</em><script>alert(1)</script>', fontSize: 16, color: '#663124' },
  };
  seasonStages.now.recent.relations = [relations[3], relations[0], relations[2], relations[1]];
  seasonStages.now.change.states = [...seasonStages.now.change.states].reverse();
  seasonStages.now.change.states[0].label = { richText: '<strong>暂时说不清</strong>', fontSize: 18, color: '#7b5a45' };
  seasonStages.now.change.states[0].hint = { richText: '<em>也可以不急着归类。</em><script>alert(1)</script>', fontSize: 13, color: '#40362f' };

  const result = await controller.updatePracticeContent(request, update);
  const saved = result.observationCopy.seasonStages;

  assert.match(saved.card.stageLabel.richText, /<strong>新的底色<\/strong><br\/>/);
  assert.match(saved.card.stageLabel.richText, /<span style="font-size:34px;color:#663124">阶段名<\/span>/);
  assert.doesNotMatch(saved.card.stageLabel.richText, /script|alert/);
  assert.equal(saved.card.stageLabel.fontSize, 32);
  assert.equal(saved.card.stageLabel.color, '#123456');
  assert.equal(saved.card.align, 'center');
  assert.equal(saved.card.spacing, 'roomy');
  assert.equal(saved.now.align, 'right');
  assert.equal(saved.now.spacing, 'compact');
  assert.equal(saved.choice.align, 'center');
  assert.equal(saved.choice.spacing, 'standard');
  assert.equal(saved.action.align, 'left');
  assert.equal(saved.action.spacing, 'roomy');
  assert.deepEqual(saved.now.recent.relations.map((option) => option.key), ['resonates', 'partial', 'different', 'unclear']);
  assert.equal(saved.now.recent.relations[1].label.richText, '<em>部分有关</em>');
  assert.equal(saved.now.recent.relations[1].label.fontSize, 16);
  assert.equal(saved.now.recent.relations[1].label.color, '#663124');
  assert.deepEqual(saved.now.change.states.map((option) => option.key), ['生', '长', '收', '藏', '暂时说不清']);
  assert.equal(saved.now.change.states[4].label.richText, '<strong>暂时说不清</strong>');
  assert.equal(saved.now.change.states[4].label.fontSize, 18);
  assert.equal(saved.now.change.states[4].hint.richText, '<em>也可以不急着归类。</em>');
  assert.equal(saved.now.change.states[4].hint.fontSize, 13);
  assert.equal(saved.now.change.states[4].hint.color, '#40362f');
});

test('season stages fill legacy data with editable defaults', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  delete (update.observationCopy as Record<string, unknown>).seasonStages;

  const result = await controller.updatePracticeContent(request, update);
  const saved = result.observationCopy.seasonStages;

  assert.equal(saved.card.stageLabel.richText, '按生日对应的生命牌');
  assert.equal(saved.now.recent.titleLine1.richText, '最近，');
  assert.equal(saved.now.change.description.richText, '借四时的变化，回看刚才的事。几种状态可以同时存在，也可以暂时说不清。');
  assert.equal(saved.choice.titleLine1.richText, '哪些解释，');
  assert.equal(saved.action.previewLabel.richText, '这次留下的');
  assert.deepEqual(saved.now.recent.relations.map((option) => option.key), ['resonates', 'partial', 'different', 'unclear']);
  assert.deepEqual(saved.now.change.states.map((option) => option.key), ['生', '长', '收', '藏', '暂时说不清']);
  assert.equal(saved.card.align, 'left');
  assert.equal(saved.card.spacing, 'standard');
  assert.equal(saved.now.align, 'left');
  assert.equal(saved.now.spacing, 'standard');
  assert.equal(saved.choice.align, 'left');
  assert.equal(saved.choice.spacing, 'standard');
  assert.equal(saved.action.align, 'left');
  assert.equal(saved.action.spacing, 'standard');
});

test('season stages reject unsupported layout values without losing contents', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  const seasonStages = update.observationCopy.seasonStages;
  (seasonStages.card as unknown as Record<string, unknown>).align = 'justify';
  (seasonStages.card as unknown as Record<string, unknown>).spacing = 'dense';
  (seasonStages.now as unknown as Record<string, unknown>).align = 'stretch';
  (seasonStages.now as unknown as Record<string, unknown>).spacing = 'wide';
  (seasonStages.choice as unknown as Record<string, unknown>).align = 'middle';
  (seasonStages.choice as unknown as Record<string, unknown>).spacing = 'tight';
  (seasonStages.action as unknown as Record<string, unknown>).align = 'end';
  (seasonStages.action as unknown as Record<string, unknown>).spacing = 'none';
  seasonStages.action.titleLine1 = { richText: '仍然保留的行动标题', fontSize: 24, color: '#663124' };

  const result = await controller.updatePracticeContent(request, update);
  const saved = result.observationCopy.seasonStages;

  assert.equal(saved.card.align, 'left');
  assert.equal(saved.card.spacing, 'standard');
  assert.equal(saved.now.align, 'left');
  assert.equal(saved.now.spacing, 'standard');
  assert.equal(saved.choice.align, 'left');
  assert.equal(saved.choice.spacing, 'standard');
  assert.equal(saved.action.align, 'left');
  assert.equal(saved.action.spacing, 'standard');
  assert.equal(saved.action.titleLine1.richText, '仍然保留的行动标题');
  assert.equal(saved.action.titleLine1.fontSize, 24);
  assert.equal(saved.action.titleLine1.color, '#663124');
});

test('observation record copy preserves rich text, typography, and layout', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.observationCopy.record.navTitle = {
    richText: '<strong>我的观察</strong><br/><span style="color:#663124;font-size:30px">记录</span><script>alert(1)</script>',
    fontSize: 20,
    color: '#123456',
  };
  update.observationCopy.record.align = 'center';
  update.observationCopy.record.spacing = 'roomy';

  const result = await controller.updatePracticeContent(request, update);
  const saved = result.observationCopy.record;

  assert.match(saved.navTitle.richText, /<strong>我的观察<\/strong><br\/>/);
  assert.match(saved.navTitle.richText, /<span style="font-size:30px;color:#663124">记录<\/span>/);
  assert.doesNotMatch(saved.navTitle.richText, /script|alert/);
  assert.equal(saved.navTitle.fontSize, 20);
  assert.equal(saved.navTitle.color, '#123456');
  assert.equal(saved.align, 'center');
  assert.equal(saved.spacing, 'roomy');
});

test('observation record copy fills legacy data and rejects unsupported layout values', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  delete (update.observationCopy as Record<string, unknown>).record;

  const result = await controller.updatePracticeContent(request, update);
  const saved = result.observationCopy.record;

  assert.equal(saved.navTitle.richText, '观察记录');
  assert.equal(saved.stageBase.richText, '01 · 底色');
  assert.equal(saved.perspectiveNote.richText, '这份判断可以随时修改；你的经验始终拥有解释权。');
  assert.equal(saved.editAction.richText, '修改这次观察');
  assert.equal(saved.align, 'left');
  assert.equal(saved.spacing, 'standard');

  const { controller: invalidController } = practiceHarness();
  const invalid = practiceUpdate();
  (invalid.observationCopy.record as unknown as Record<string, unknown>).align = 'justify';
  (invalid.observationCopy.record as unknown as Record<string, unknown>).spacing = 'dense';
  invalid.observationCopy.record.navTitle = { richText: '仍然保留的导航标题', fontSize: 24, color: '#663124' };
  const fallback = await invalidController.updatePracticeContent(request, invalid);

  assert.equal(fallback.observationCopy.record.align, 'left');
  assert.equal(fallback.observationCopy.record.spacing, 'standard');
  assert.equal(fallback.observationCopy.record.navTitle.richText, '仍然保留的导航标题');
  assert.equal(fallback.observationCopy.record.navTitle.fontSize, 24);
  assert.equal(fallback.observationCopy.record.navTitle.color, '#663124');
});

type SharedCopyResult = {
  sharedPracticeCopy: Record<string, { richText: string; fontSize: number; color: string }>;
};

test('shared practice copy preserves editable text, font sizing, and color', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.sharedPracticeCopy.heroTitle = { richText: '<strong>一起谈谈，</strong><br/>也在生活中相见。', fontSize: 34, color: '#663124' };
  update.sharedPracticeCopy.onlineAction = { richText: '<span style="color:#ff0000;font-size:18px">开始相见</span>', fontSize: 16, color: '#663124' };

  const result = await controller.updatePracticeContent(request, update) as unknown as SharedCopyResult;

  assert.equal(result.sharedPracticeCopy.heroTitle.richText, '<strong>一起谈谈，</strong><br/>也在生活中相见。');
  assert.equal(result.sharedPracticeCopy.heroTitle.fontSize, 34);
  assert.equal(result.sharedPracticeCopy.heroTitle.color, '#663124');
  assert.equal(result.sharedPracticeCopy.onlineAction.richText, '<span style="font-size:18px;color:#ff0000">开始相见</span>');
  assert.equal(result.sharedPracticeCopy.onlineAction.fontSize, 16);
});

test('shared practice issue copy is editable as rich text', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.sharedPracticeCopy.onlineIssueLabel = { richText: '<strong>ISSUE 03</strong>', fontSize: 12, color: '#663124' };
  update.sharedPracticeCopy.onlineQuestion = { richText: '事情过去以后，<br/>我们还在松开什么？', fontSize: 22, color: '#5c493c' };

  const result = await controller.updatePracticeContent(request, update) as unknown as SharedCopyResult;

  assert.equal(result.sharedPracticeCopy.onlineIssueLabel.richText, '<strong>ISSUE 03</strong>');
  assert.equal(result.sharedPracticeCopy.onlineQuestion.richText, '事情过去以后，<br/>我们还在松开什么？');
  assert.equal(result.sharedPracticeCopy.onlineQuestion.fontSize, 22);
});

test('shared practice copy does not expose shopping bag copy settings', async () => {
  const { controller } = practiceHarness();
  const result = await controller.practice();
  assert.equal(Object.keys(result.sharedPracticeCopy).some((key) => key.toLowerCase().includes('bag')), false);
});

test('shared practice keeps offline activities hidden by default', async () => {
  const { controller } = practiceHarness();
  const result = await controller.practice();
  assert.equal(result.offlineActivitiesPublished, false);
});

test('shared practice exposes offline activities when the issue is explicitly published', async () => {
  const { controller } = practiceHarness({ offlineActivitiesPublished: true });
  const result = await controller.practice();
  assert.equal(result.offlineActivitiesPublished, true);
});

test('practice editor requests pass the actual PATCH validation after reading published or draft content', async () => {
  const modules = new Map<string, Record<string, any>>();
  function frontendModule(name: string): Record<string, any> {
    const cached = modules.get(name);
    if (cached) return cached;
    const exports = {};
    const source = readFileSync(resolve(__dirname, '../../../management/src', `${name}.ts`), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
    assert.equal(compiled.diagnostics?.length, 0);
    runInNewContext(compiled.outputText, { exports, require: (path: string) => frontendModule(path.replace(/^\.\//, '')) });
    modules.set(name, exports);
    return exports;
  }
  const { practiceContentPayload } = frontendModule('practice-content-payload');
  const metatype = Reflect.getMetadata('design:paramtypes', ContentController.prototype, 'updatePracticeContent')[1];
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const metadata = { type: 'body' as const, metatype };
  for (const draft of [false, true]) {
    const { controller } = practiceHarness(draft ? { draftContent: practiceUpdate(), draftEditVersion: 3 } : {});
    const content = await controller.managePractice();
    assert.equal(content.draft, draft);
    assert.equal(content.offlineActivitiesPublished, false);
    // Reproduce the reported rejection with the valid write body plus the GET-only field.
    const payload = JSON.parse(JSON.stringify(practiceContentPayload(content)));
    await assert.rejects(pipe.transform({ ...payload, offlineActivitiesPublished: false }, metadata), (error: unknown) => {
      assert.ok(error instanceof BadRequestException);
      assert.match(JSON.stringify(error.getResponse()), /property offlineActivitiesPublished should not exist/);
      return true;
    });
    const validated = await pipe.transform(payload, metadata);
    assert.equal(validated.title, content.title);
    assert.equal(validated.editVersion, content.editVersion);
    assert.equal(validated.entries.length, content.entries.length);
    assert.deepEqual(JSON.parse(JSON.stringify(validated.observationCopy)), content.observationCopy);
    // Publication state and preview data stay available in the loaded editor.
    assert.equal(content.offlineActivitiesPublished, false);
    assert.ok(Array.isArray(content.sharedPracticeCopy.rules));
    assert.ok(!Object.hasOwn(payload, 'draft'));
    assert.ok(!Object.hasOwn(payload, 'offlineActivitiesPublished'));
  }
});

test('practice page title preserves rich text, line breaks, font size, and color', async () => {
  const { controller } = practiceHarness();
  const update = practiceUpdate();
  update.titleRichText = '<strong>日常</strong><br/>实践';
  update.titleFontSize = 15;
  update.titleColor = '#663124';

  const result = await controller.updatePracticeContent(request, update);

  assert.equal(result.titleRichText, '<strong>日常</strong><br/>实践');
  assert.equal(result.title, '日常\n实践');
  assert.equal(result.titleFontSize, 15);
  assert.equal(result.titleColor, '#663124');
});

test('a stale practice edit cannot overwrite newer page copy', async () => {
  const { controller, events, page } = practiceHarness();
  page.editVersion = 2;

  await assert.rejects(controller.updatePracticeContent(request, practiceUpdate()), ConflictException);

  assert.equal(events.includes('page:updated'), false);
  assert.equal(events.some((event) => event.startsWith('entry:updated:')), false);
  assert.equal(events.includes('audit:content.practice.updated'), false);
});

test('a stale issue edit cannot overwrite newer issue content', async () => {
  const { controller, events } = issueEditHarness(5);

  await assert.rejects(controller.updateIssue(request, '00000000-0000-4000-8000-000000000001', {
    editVersion: 4,
    question: '旧页面的问题',
  }), ConflictException);
  assert.equal(events.some((event) => event.startsWith('update content_issues set')), false);
  assert.equal(events.includes('audit:recorded'), false);
});

test('a current issue edit advances its version and records the edit', async () => {
  const { controller, events } = issueEditHarness(7);

  const result = await controller.updateIssue(request, '00000000-0000-4000-8000-000000000001', {
    editVersion: 7,
    question: '更新后的问题',
  });
  assert.equal(result.editVersion, 8);
  assert.ok(events.some((event) => event.includes('edit_version = edit_version + 1')));
  assert.ok(events.indexOf('audit:recorded') < events.indexOf('cache:deleted'));
  assert.ok(events.indexOf('cache:deleted') < events.indexOf('transaction:commit'));
});

test('publishing preserves the homepage background, introduction, and empty question eyebrow in the immutable snapshot', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const publishedSnapshots: Array<Record<string, any>> = [];
  const issue = {
    id,
    code: 'issue-03',
    label: 'ISSUE 03',
    month: 'Nov 2026',
    theme: '松开',
    question: '最近有什么不想再握紧的？',
    microVoiceTitle: null,
    microVoiceDuration: null,
    coverObjectKey: 'content/image/cover.webp',
    microVoiceObjectKey: null,
    homeBackgroundObjectKey: 'content/image/background.webp',
    homeMetaRichText: '',
    homeMetaFontSize: 16,
    homeMetaColor: '#40362f',
    homeCoverCaptionLeft: '人物纪实·时雨',
    homeCoverCaptionRight: '本期封面',
    draftContent: {
      sections: [
        { id: 'issue-meta', type: 'issueMeta', order: 0, enabled: true, eyebrow: '本期策展', month: 'Nov 2026', edition: 'A CURATED EDITION', introduction: '每一种生活，都值得被认真看见' },
        { id: 'cover', type: 'cover', order: 1, enabled: true, imageObjectKey: 'content/image/cover.webp', altText: '封面人物', captionLeft: '纪实', captionRight: '本期封面' },
        { id: 'opener', type: 'opener', order: 2, enabled: true, eyebrow: '本期主题', title: '松开以后', body: '' },
        { id: 'question', type: 'question', order: 3, enabled: true, eyebrow: '', eyebrowRichText: '', title: '最近有什么不想再握紧的？', body: '' },
        { id: 'observation-action', type: 'observationAction', order: 4, enabled: true, title: '留给自己观察', body: '' },
        { id: 'shared-practice-action', type: 'sharedPracticeAction', order: 5, enabled: true, title: '一起实践', body: '' },
      ],
      discussion: defaultDiscussionContent(),
    },
    editVersion: 3,
    publishedVersion: 0,
    status: 'draft',
  };
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('from content_issues where id = $1 for update')) return { rows: [issue] };
      if (sql.includes("update content_issues set status = 'archived'")) return { rows: [] };
      if (sql.includes('insert into content_issue_publications')) {
        publishedSnapshots.push(JSON.parse(String(values[2])));
        return { rows: [] };
      }
      if (sql.includes("update content_issues set status = 'published'")) return { rows: [] };
      if (sql.includes('insert into audit_logs')) return { rows: [] };
      throw new Error(`Unexpected test query: ${sql}`);
    },
  } as unknown as PoolClient;
  const database = {
    withTransaction: async (callback: (transactionClient: PoolClient) => Promise<unknown>) => callback(client),
  } as unknown as DatabaseService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'image/webp', contentLength: 1 }),
  } as unknown as StorageService;
  const redis = { delete: async () => true } as unknown as RedisService;
  const controller = new ContentController(database, storage, new AuditService(database), new ConfigService({}), redis, {} as JwtService);

  const result = await controller.publishIssue(request, id, { editVersion: 3 });

  assert.deepEqual(result, { published: true, version: 1 });
  assert.equal(publishedSnapshots.length, 1);
  const publishedQuestion = publishedSnapshots[0].sections.find((module: Record<string, unknown>) => module.type === 'question');
  assert.equal(publishedQuestion.eyebrow, '');
  assert.equal(publishedQuestion.eyebrowRichText, '');
  assert.equal(publishedSnapshots[0].issue.homeBackgroundObjectKey, 'content/image/background.webp');
  issue.draftContent.sections[0].introduction = '这句还没有发布';
  issue.draftContent.sections[0].edition = ' THIS UNSAVED EDITION ';
  const publishedMeta = publishedSnapshots[0].sections.find((module: Record<string, unknown>) => module.type === 'issueMeta');
  assert.equal(publishedMeta.introduction, '每一种生活，都值得被认真看见');
  assert.equal(publishedMeta.edition, 'A CURATED EDITION');
  const publicController = new ContentController(database, storage, new AuditService(database), new ConfigService({}), {
    getJson: async () => ({ issue: null, question: '', sections: [], publishedVersion: 1, modules: [publishedMeta, publishedQuestion] }),
  } as unknown as RedisService, {} as JwtService);
  const home = await publicController.home();
  assert.equal(home.modules[0].introduction, '每一种生活，都值得被认真看见');
  assert.equal(home.modules[0].edition, 'A CURATED EDITION');
  assert.equal(home.modules[1].eyebrow, '');
  assert.equal(home.modules[1].eyebrowRichText, '');
});

test('homepage introduction accepts a short sentence or an explicit empty value and rejects invalid copy', () => {
  const { controller } = issueEditHarness(1);
  const validate = (introduction: unknown) => (controller as unknown as {
    validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> };
  }).validateIssueDraft({ sections: [{ id: 'issue-meta', type: 'issueMeta', order: 0, enabled: true, introduction }] });
  assert.equal(validate('  看见生活里的每一种可能  ').sections[0].introduction, '  看见生活里的每一种可能  ');
  assert.equal(validate('').sections[0].introduction, '');
  for (const value of ['字'.repeat(121), '第一行\n第二行', '<strong>介绍</strong>', null, 123]) {
    assert.throws(() => validate(value), BadRequestException);
  }
});

test('homepage edition preserves authored spacing and an explicit empty value while rejecting unsafe copy', () => {
  const { controller } = issueEditHarness(1);
  const validate = (edition: unknown) => (controller as unknown as {
    validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> };
  }).validateIssueDraft({ sections: [{ id: 'issue-meta', type: 'issueMeta', order: 0, enabled: true, edition }] });
  assert.equal(validate(undefined).sections[0].edition, undefined);
  assert.equal(validate('  A CURATED EDITION  ').sections[0].edition, '  A CURATED EDITION  ');
  assert.equal(validate('').sections[0].edition, '');
  const maximum = '字'.repeat(40);
  assert.equal(validate(maximum).sections[0].edition, maximum);
  for (const value of ['字'.repeat(41), '第一行\n第二行', '<strong>刊期标识</strong>', null, 123]) {
    assert.throws(() => validate(value), BadRequestException);
  }
});

test('issue writes invalidate the public home cache before committing', async () => {
  const { controller, events } = issueEditHarness(1);

  await controller.updateIssue(request, '00000000-0000-4000-8000-000000000001', {
    editVersion: 1,
    question: '更新后的问题',
  });

  assert.ok(events.indexOf('cache:deleted') >= 0);
  assert.ok(events.indexOf('cache:deleted') < events.indexOf('transaction:commit'));
});

test('issue writes roll back when public cache invalidation cannot be confirmed', async () => {
  const { controller, events } = issueEditHarness(1, false);

  let caught: unknown;
  try {
    await controller.updateIssue(request, '00000000-0000-4000-8000-000000000001', {
      editVersion: 1,
      question: '缓存不可用时不应提交',
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ServiceUnavailableException);
  assert.deepEqual((caught as ServiceUnavailableException).getResponse(), {
    code: 'content_home_cache_unavailable',
    message: '公开内容缓存暂时无法失效，请稍后重试',
  });

  assert.ok(events.includes('cache:deleted'));
  assert.ok(events.includes('transaction:rollback'));
  assert.equal(events.includes('transaction:commit'), false);
});

test('published issues can be archived and archived issues can be restored to draft', async () => {
  const archived = issueLifecycleHarness({ status: 'published', editVersion: 3 });
  const archivedResult = await archived.controller.updateIssueLifecycle(request, '00000000-0000-4000-8000-000000000001', {
    editVersion: 3,
    status: 'archived',
  });
  assert.equal(archivedResult.status, 'archived');
  assert.equal(archivedResult.editVersion, 4);
  assert.ok(archived.events.includes('audit:content.issue.archived'));
  assert.ok(archived.events.indexOf('cache:deleted') < archived.events.indexOf('transaction:commit'));

  const restored = issueLifecycleHarness({ status: 'archived', editVersion: 4 });
  const restoredResult = await restored.controller.updateIssueLifecycle(request, '00000000-0000-4000-8000-000000000001', {
    editVersion: 4,
    status: 'draft',
  });
  assert.equal(restoredResult.status, 'draft');
  assert.equal(restoredResult.editVersion, 5);
  assert.ok(restored.events.includes('audit:content.issue.restored'));
});

test('issue lifecycle rejects invalid state transitions with a stable error code', async () => {
  const { controller } = issueLifecycleHarness({ status: 'draft', editVersion: 2 });
  let caught: unknown;
  try {
    await controller.updateIssueLifecycle(request, '00000000-0000-4000-8000-000000000001', {
      editVersion: 2,
      status: 'archived',
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ConflictException);
  assert.deepEqual((caught as ConflictException).getResponse(), {
    code: 'content_issue_transition_invalid',
    message: '当前期刊状态不支持该操作，请刷新列表后重试',
  });
});

test('issue lifecycle and deletion reject stale edit versions', async () => {
  const { controller } = issueLifecycleHarness({ status: 'archived', editVersion: 4 });
  await assert.rejects(
    controller.updateIssueLifecycle(request, '00000000-0000-4000-8000-000000000001', { editVersion: 3, status: 'draft' }),
    (error: unknown) => error instanceof ConflictException
      && (error.getResponse() as { code?: string }).code === 'content_issue_changed',
  );
  await assert.rejects(
    controller.deleteIssue(request, '00000000-0000-4000-8000-000000000001', { editVersion: 3 }),
    (error: unknown) => error instanceof ConflictException
      && (error.getResponse() as { code?: string }).code === 'content_issue_changed',
  );
});

test('published issue deletion removes publication snapshots before the issue and records an audit entry', async () => {
  const { controller, events, auditEntries } = issueLifecycleHarness({ status: 'published', editVersion: 3 });
  const result = await controller.deleteIssue(request, '00000000-0000-4000-8000-000000000001', { editVersion: 3 });

  assert.deepEqual(result, { deleted: true, id: '00000000-0000-4000-8000-000000000001', code: 'issue-03' });
  assert.ok(events.indexOf('publications:deleted') < events.indexOf('issue:deleted'));
  assert.ok(events.indexOf('issue:deleted') < events.indexOf('audit:content.issue.deleted'));
  assert.ok(events.indexOf('cache:deleted') < events.indexOf('transaction:commit'));
  assert.equal(auditEntries[0].resourceId, '00000000-0000-4000-8000-000000000001');
  assert.deepEqual(auditEntries[0].metadata, { code: 'issue-03', status: 'published', publishedVersion: 2 });
});

test('issue deletion rolls back when public cache invalidation cannot be confirmed', async () => {
  const { controller, events } = issueLifecycleHarness({ status: 'published', cacheInvalidation: false });
  await assert.rejects(
    controller.deleteIssue(request, '00000000-0000-4000-8000-000000000001', { editVersion: 3 }),
    ServiceUnavailableException,
  );
  assert.ok(events.includes('transaction:rollback'));
  assert.equal(events.includes('transaction:commit'), false);
});

test('issue lifecycle and deletion return 404 when the issue does not exist', async () => {
  const { controller } = issueLifecycleHarness({ missing: true });
  await assert.rejects(
    controller.updateIssueLifecycle(request, '00000000-0000-4000-8000-000000000001', { editVersion: 3, status: 'archived' }),
    NotFoundException,
  );
  await assert.rejects(
    controller.deleteIssue(request, '00000000-0000-4000-8000-000000000001', { editVersion: 3 }),
    NotFoundException,
  );
});

test('issue unique conflicts return stable operation-specific error codes', async () => {
  const { controller } = issueEditHarness(1);
  const mapConflict = (constraint: string) => (controller as unknown as { contentConflict: (error: unknown) => unknown }).contentConflict({ code: '23505', constraint });
  const codeConflict = mapConflict('content_issues_code_key') as ConflictException;
  const publishConflict = mapConflict('content_issues_single_published_idx') as ConflictException;
  assert.equal((codeConflict.getResponse() as { code?: string }).code, 'content_issue_code_exists');
  assert.equal((publishConflict.getResponse() as { code?: string }).code, 'content_issue_publish_conflict');
});

test('issue input preserves editorial spacing while normalizing identifiers and empty media fields', async () => {
  const { controller } = issueEditHarness(1);
  const normalized = (controller as unknown as { normalizeIssueInput: (body: unknown, required: boolean) => Record<string, unknown> }).normalizeIssueInput({
    code: ' issue-03 ', label: ' 标签 ', month: ' Oct ', theme: ' 主题 ', question: ' 问题 ',
    microVoiceTitle: '  ', microVoiceDuration: ' 01:12 ', coverObjectKey: ' ', microVoiceObjectKey: null, homeBackgroundObjectKey: ' ',
    homeMetaRichText: ' <strong onclick="alert(1)">SEP 2026</strong><img src="https://bad.example/x"/><script>alert(1)</script> ',
    homeMetaFontSize: 24, homeMetaColor: '#AB7852',
  }, true);
  assert.equal(normalized.code, 'issue-03');
  assert.equal(normalized.label, ' 标签 ');
  assert.equal(normalized.theme, ' 主题 ');
  assert.equal(normalized.question, ' 问题 ');
  assert.equal(normalized.microVoiceTitle, null);
  assert.equal(normalized.microVoiceDuration, '01:12');
  assert.equal(normalized.coverObjectKey, null);
  assert.equal(normalized.microVoiceObjectKey, null);
  assert.equal(normalized.homeBackgroundObjectKey, null);
  assert.equal(normalized.homeMetaRichText, ' <strong>SEP 2026</strong> ');
  assert.equal(normalized.homeMetaFontSize, 24);
  assert.equal(normalized.homeMetaColor, '#ab7852');
  assert.equal(normalized.homeCoverCaptionLeft, '人物纪实·时雨');
  assert.equal(normalized.homeCoverCaptionRight, '本期封面');
});

test('cover story draft preserves title line breaks and validates typography controls', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const story = validate([{ id: 'cover-story', type: 'coverStory', order: 0, enabled: true, title: '手指一根\n一根松开', titleFontSize: 72, titleColor: '#59483d', body: '关于一个人怎样离开危机，也学习不再用危机的方式生活。', bodyFontSize: 30, bodyColor: '#40362f' }]);
  assert.equal(story.sections[0].title, '手指一根\n一根松开');
  assert.equal(story.sections[0].body, '关于一个人怎样离开危机，也学习不再用危机的方式生活。');
  assert.equal(story.sections[0].titleFontSize, 72);
  assert.throws(() => validate([{ id: 'cover-story', type: 'coverStory', order: 0, enabled: true, titleFontSize: 10 }]), BadRequestException);
  assert.throws(() => validate([{ id: 'cover-story', type: 'coverStory', order: 0, enabled: true, bodyColor: 'brown' }]), BadRequestException);
});

test('story modules accept detail-page fields and story actions must target an existing module', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const draft = validate([
    { id: 'story', type: 'story', order: 0, enabled: true, eyebrow: '人物纪实', title: '一段经历', body: '正文', imageObjectKey: 'content/image/story.webp', altText: '人物在窗边', captionLeft: '纪实', captionRight: '本期人物', detailCaptionLeft: '时雨，拨于一个普通的下午', detailCaptionRight: '人物纪实', detailSource: '原载于 MYRIAD SHE 公众号·小程序策展节选', detailParagraph1: '第一段正文。', detailParagraph2: '第二段正文。', detailQuote: '一直握紧也会疼。', officialArticleUrl: 'https://mp.weixin.qq.com/s/example' },
    { id: 'story-action', type: 'storyAction', order: 1, enabled: true, title: '进入本期人物', targetId: 'story' },
  ]);
  assert.equal(draft.sections[0].imageObjectKey, 'content/image/story.webp');
  assert.equal(draft.sections[0].detailParagraph2, '第二段正文。');
  assert.equal(draft.sections[0].officialArticleUrl, 'https://mp.weixin.qq.com/s/example');
  assert.equal(draft.sections[1].targetId, 'story');
  assert.throws(() => validate([
    { id: 'story', type: 'story', order: 0, enabled: true, officialArticleUrl: 'https://example.com/article' },
  ]), BadRequestException);
  assert.throws(() => validate([
    { id: 'story', type: 'story', order: 0, enabled: true, officialArticleUrl: 'https://mp.weixin.qq.com/s/<script>' },
  ]), BadRequestException);
  assert.throws(() => validate([
    { id: 'story', type: 'story', order: 0, enabled: true, detailQuote: '<b>禁止 HTML</b>' },
  ]), BadRequestException);
  assert.throws(() => validate([
    { id: 'story-action', type: 'storyAction', order: 0, enabled: true, title: '进入本期人物', targetId: 'missing' },
  ]), BadRequestException);
});

test('every homepage module can link to a mini-program page or an HTTPS website', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const draft = validate([
    { id: 'issue-meta', type: 'issueMeta', order: 0, enabled: true, linkType: 'page', linkPath: '/pages/story-detail/index?id=story', linkLabel: '读人物故事' },
    { id: 'quote', type: 'quote', order: 1, enabled: true, text: '一句引言', linkType: 'web', linkUrl: 'https://example.com/essay', linkLabel: '阅读全文' },
    { id: 'brand-footer', type: 'brandFooter', order: 2, enabled: true, body: '页脚', linkType: 'none', linkPath: '/pages/ignored/index', linkLabel: '忽略' },
  ]);
  assert.equal(draft.sections[0].linkType, 'page');
  assert.equal(draft.sections[0].linkPath, '/pages/story-detail/index?id=story');
  assert.equal(draft.sections[0].linkLabel, '读人物故事');
  assert.equal(draft.sections[1].linkType, 'web');
  assert.equal(draft.sections[1].linkUrl, 'https://example.com/essay');
  assert.equal(draft.sections[2].linkType, undefined);
  assert.equal(draft.sections[2].linkPath, undefined);
  assert.throws(() => validate([
    { id: 'story', type: 'story', order: 0, enabled: true, linkType: 'page', linkPath: '/pages/../admin' },
  ]), BadRequestException);
  assert.throws(() => validate([
    { id: 'story', type: 'story', order: 0, enabled: true, linkType: 'web', linkUrl: 'http://example.com/essay' },
  ]), BadRequestException);
  assert.throws(() => validate([
    { id: 'story', type: 'story', order: 0, enabled: true, linkType: 'web', linkUrl: 'https://example.com/essay', linkLabel: '<b>阅读</b>' },
  ]), BadRequestException);
});

test('audio and question modules accept the editorial copy fields used by the mobile layout', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const draft = validate([
    { id: 'audio', type: 'audio', order: 0, enabled: true, title: '微声音 01', duration: '01:12', audioObjectKey: '', quote: '“松开以后，手里并不是空的。”', subtitle: '时雨读离开危机后的第一个普通早晨', transcript: '她第一次没有立刻回应所有人的需要。' },
    { id: 'question', type: 'question', order: 1, enabled: true, eyebrow: '从她的经验，回到你的此刻', title: '最近，有什么是你已经不想再握紧的？', body: '可以留一点时间，辨认自己的经验。' },
  ]);
  assert.equal(draft.sections[0].quote, '“松开以后，手里并不是空的。”');
  assert.equal(draft.sections[0].subtitle, '时雨读离开危机后的第一个普通早晨');
  assert.equal(draft.sections[1].eyebrow, '从她的经验，回到你的此刻');
  assert.throws(() => validate([
    { id: 'audio', type: 'audio', order: 0, enabled: true, unknownCopy: 'not registered' },
  ]), BadRequestException);
});

test('audio modules support up to twenty validated tracks and keep first-track legacy fields synchronized', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const tracks = [1, 2, 3, 4].map((number) => ({
    id: `voice-0${number}`, title: `微声音 0${number}`, duration: '01:12', audioObjectKey: `content/audio/voice-0${number}.mp3`,
    quote: `引言 ${number}`, subtitle: `说明 ${number}`, transcript: `文字稿 ${number}`,
  }));
  const [audio] = validate([{ id: 'audio', type: 'audio', order: 0, enabled: true, tracks }]).sections;
  assert.equal((audio.tracks as unknown[]).length, 4);
  assert.equal(audio.audioObjectKey, tracks[0].audioObjectKey);
  assert.equal(audio.title, tracks[0].title);
  const tooManyTracks = Array.from({ length: 21 }, (_, index) => ({
    id: `voice-${String(index + 1).padStart(2, '0')}`,
    title: `微声音 ${index + 1}`,
    duration: '00:30',
    audioObjectKey: `content/audio/voice-${String(index + 1).padStart(2, '0')}.mp3`,
    quote: '', subtitle: '', transcript: '',
  }));
  assert.throws(() => validate([{ id: 'audio', type: 'audio', order: 0, enabled: true, tracks: tooManyTracks }]), BadRequestException);
  assert.throws(() => validate([{ id: 'audio', type: 'audio', order: 0, enabled: true, tracks: [tracks[0], { ...tracks[1], id: tracks[0].id }] }]), BadRequestException);
  assert.throws(() => validate([{ id: 'audio', type: 'audio', order: 0, enabled: true, tracks: [{ ...tracks[0], audioObjectKey: 'content/image/not-audio.webp' }] }]), BadRequestException);
});

test('micro voice tracks preserve multiple page, web, and share actions in order', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const actions = [
    { id: 'action-page', label: '阅读本期人物', kind: 'page', path: '/pages/story-detail/index?id=story' },
    { id: 'action-web', label: '打开官方网站', kind: 'web', url: 'https://example.com/story' },
    { id: 'action-share', label: '分享给朋友', kind: 'share' },
  ];
  const audio = (sections: unknown[]) => validate(sections).sections[0];
  const track = (audio([{
    id: 'audio', type: 'audio', order: 0, enabled: true,
    tracks: [{ id: 'voice-01', title: '微声音 01', duration: '00:30', audioObjectKey: 'content/audio/voice-01.mp3', quote: '', subtitle: '', transcript: '', actions }],
  }]).tracks as Array<Record<string, unknown>>)[0];
  assert.deepEqual(track.actions, actions);

  const rejectActions = (invalidActions: unknown[]) => assert.throws(() => audio([{
    id: 'audio', type: 'audio', order: 0, enabled: true,
    tracks: [{ id: 'voice-01', title: '微声音 01', duration: '00:30', audioObjectKey: 'content/audio/voice-01.mp3', quote: '', subtitle: '', transcript: '', actions: invalidActions }],
  }]), BadRequestException);
  rejectActions([actions[0], { ...actions[0], label: '重复编号' }]);
  rejectActions([{ ...actions[0], path: '/pages/../admin' }]);
  rejectActions([{ ...actions[1], url: 'http://example.com/story' }]);
  rejectActions([{ ...actions[2], label: '<b>分享</b>' }]);
  rejectActions([{ ...actions[2], label: 'x'.repeat(41) }]);
  rejectActions([{ ...actions[2], url: 'https://example.com/share' }]);
  rejectActions(Array.from({ length: 9 }, (_, index) => ({ id: `action-${index + 1}`, label: `入口 ${index + 1}`, kind: 'share' })));
});

test('issue draft validation names the module, track, action, and unregistered field', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const expectMessage = (sections: unknown[], expected: RegExp) => assert.throws(() => validate(sections), (error: unknown) => {
    assert.ok(error instanceof BadRequestException);
    assert.match(error.message, expected);
    return true;
  });

  expectMessage([
    { id: 'audio', type: 'audio', order: 0, enabled: true, unknownCopy: '未登记' },
  ], /第 1 个栏目（类型：audio，ID：audio）包含未登记字段：unknownCopy/);

  expectMessage([{
    id: 'audio', type: 'audio', order: 0, enabled: true,
    tracks: [{ id: 'voice-01', title: '微声音 01', unknownTrack: '未登记' }],
  }], /第 1 个栏目（类型：audio，ID：audio）字段 tracks 第 1 段微声音（ID：voice-01）包含未登记字段：unknownTrack/);

  expectMessage([{
    id: 'audio', type: 'audio', order: 0, enabled: true,
    tracks: [{
      id: 'voice-01', title: '微声音 01',
      actions: [{ id: 'action-share', label: '分享给朋友', kind: 'share', unknownAction: '未登记' }],
    }],
  }], /第 1 个栏目（类型：audio，ID：audio）字段 tracks 第 1 段微声音（ID：voice-01）的第 1 个操作模块包含未登记字段：unknownAction/);
});

test('legacy top-level audio actions migrate to the first track and are not persisted', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const actions = [{ id: 'action-share', label: '分享给朋友', kind: 'share' }];

  const merged = validate([{
    id: 'audio', type: 'audio', order: 0, enabled: true, actions,
    tracks: [{ id: 'voice-01', title: '微声音 01' }],
  }]).sections[0];
  assert.equal(Object.prototype.hasOwnProperty.call(merged, 'actions'), false);
  assert.deepEqual((merged.tracks as Array<Record<string, unknown>>)[0].actions, actions);

  const trackActions = [{ id: 'action-page', label: '阅读本期人物', kind: 'page', path: '/pages/story-detail/index?id=story' }];
  const preserved = validate([{
    id: 'audio', type: 'audio', order: 0, enabled: true, actions,
    tracks: [{ id: 'voice-01', title: '微声音 01', actions: trackActions }],
  }]).sections[0];
  assert.equal(Object.prototype.hasOwnProperty.call(preserved, 'actions'), false);
  assert.deepEqual((preserved.tracks as Array<Record<string, unknown>>)[0].actions, trackActions);
});

test('micro voice tracks accept video media and detail-page copy', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const [audio] = validate([{
    id: 'audio', type: 'audio', order: 0, enabled: true,
    tracks: [{
      id: 'voice-video', title: '一段影像', duration: '00:42', mediaType: 'video',
      videoObjectKey: 'content/video/2026-01-01/voice-video.mp4',
      detailTitle: '她说的第一句话', description: '这段影像记录了一个普通的下午。',
      quote: '先坐下来。', subtitle: '影像说明', transcript: '文字稿',
    }],
  }]).sections;
  const track = (audio.tracks as Array<Record<string, unknown>>)[0];
  assert.equal(track.mediaType, 'video');
  assert.equal(track.videoObjectKey, 'content/video/2026-01-01/voice-video.mp4');
  assert.equal(track.detailTitle, '她说的第一句话');
  assert.equal(track.description, '这段影像记录了一个普通的下午。');
  assert.equal(audio.mediaType, 'video');
  assert.throws(() => validate([{
    id: 'audio', type: 'audio', order: 0, enabled: true,
    tracks: [{ id: 'voice-bad', title: '错误路径', mediaType: 'video', videoObjectKey: 'content/audio/not-video.mp3' }],
  }]), BadRequestException);
});

test('publishing keeps playable micro voice videos and synchronizes the first media', () => {
  const normalize = (sections: unknown[]) => normalizePublishAudioTracks(sections as IssueModule[]);
  const audio = {
    id: 'audio', type: 'audio', order: 0, enabled: true, title: '草稿标题', duration: '00:01',
    audioObjectKey: 'content/audio/voice-01.mp3', mediaType: 'audio', videoObjectKey: '', detailTitle: '', description: '', quote: '', subtitle: '', transcript: '',
    tracks: [
      { id: 'voice-empty', title: '未完成', duration: '00:01', mediaType: 'audio', audioObjectKey: '', videoObjectKey: '', detailTitle: '', description: '', quote: '', subtitle: '', transcript: '' },
      { id: 'voice-mismatch', title: '类型不匹配', duration: '00:02', mediaType: 'audio', audioObjectKey: '', videoObjectKey: 'content/video/ignored.mp4', detailTitle: '', description: '', quote: '', subtitle: '', transcript: '' },
      { id: 'voice-video', title: '视频标题', duration: '00:42', mediaType: 'video', audioObjectKey: '', videoObjectKey: 'content/video/voice-video.mp4', detailTitle: '详情标题', description: '详情解释', quote: '引言', subtitle: '说明', transcript: '文字稿' },
    ],
  };
  normalize([audio]);
  assert.equal(audio.tracks.length, 1);
  assert.equal(audio.mediaType, 'video');
  assert.equal(audio.videoObjectKey, 'content/video/voice-video.mp4');
  assert.equal(audio.audioObjectKey, '');
  assert.equal(audio.detailTitle, '详情标题');
  assert.equal(audio.description, '详情解释');
});

test('home signs published micro voice video tracks and strips storage object keys', async () => {
  const cached = {
    issue: null,
    question: '',
    sections: [],
    publishedVersion: 1,
    modules: [{
      id: 'audio', type: 'audio', order: 0, enabled: true,
      audioObjectKey: '', videoObjectKey: 'content/video/voice-video.mp4',
      tracks: [{
        id: 'voice-video', title: '视频标题', duration: '00:42', mediaType: 'video',
        audioObjectKey: '', videoObjectKey: 'content/video/voice-video.mp4',
        detailTitle: '详情标题', description: '详情解释', quote: '', subtitle: '', transcript: '',
      }],
    }],
  };
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async (key: string) => ({ contentType: key.startsWith('content/video/') ? 'video/mp4' : 'audio/mpeg', contentLength: 1 }),
    createDownloadUrl: async (key: string) => ({ url: `https://media.example/${key}`, expiresIn: 3600 }),
  } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), { getJson: async () => cached } as unknown as RedisService, {} as JwtService);
  const result = await controller.home();
  const module = result.modules[0] as Record<string, unknown>;
  const track = (module.tracks as Array<Record<string, unknown>>)[0];
  assert.equal(track.mediaType, 'video');
  assert.equal(track.videoUrl, 'https://media.example/content/video/voice-video.mp4');
  assert.equal(track.detailTitle, '详情标题');
  assert.equal(track.description, '详情解释');
  assert.equal('videoObjectKey' in track, false);
});

test('publishing audio keeps any uploaded subset and drops unfinished drafts', () => {
  const normalize = (sections: unknown[]) => normalizePublishAudioTracks(sections as IssueModule[]);
  const audio = {
    id: 'audio', type: 'audio', order: 0, enabled: true, title: '草稿标题', duration: '00:01',
    audioObjectKey: 'content/audio/voice-01.mp3', quote: '草稿引言', subtitle: '', transcript: '',
    tracks: [
      { id: 'voice-01', title: '草稿一', duration: '00:01', audioObjectKey: '', quote: '待补', subtitle: '', transcript: '' },
      { id: 'voice-02', title: '微声音 02', duration: '00:28', audioObjectKey: 'content/audio/voice-02.mp3', quote: '第二段引言', subtitle: '说明', transcript: '文字稿' },
      { id: 'voice-03', title: '草稿三', duration: '00:01', audioObjectKey: '   ', quote: '待补', subtitle: '', transcript: '' },
    ],
  };
  normalize([audio]);
  assert.equal(audio.tracks.length, 1);
  assert.equal(audio.tracks[0].audioObjectKey, 'content/audio/voice-02.mp3');
  assert.equal(audio.audioObjectKey, 'content/audio/voice-02.mp3');
  assert.equal(audio.title, '微声音 02');

  const single = {
    id: 'audio', type: 'audio', order: 0, enabled: true, title: '微声音 01', duration: '00:28', audioObjectKey: 'content/audio/voice-01.mp3',
    quote: '', subtitle: '', transcript: '',
    tracks: [{ id: 'voice-01', title: '微声音 01', duration: '00:28', audioObjectKey: 'content/audio/voice-01.mp3', quote: '', subtitle: '', transcript: '' }],
  };
  normalize([single]);
  assert.equal(single.tracks.length, 1);
});

test('home signs every published audio track and strips storage object keys', async () => {
  const cached = {
    issue: null,
    question: '',
    sections: [],
    publishedVersion: 1,
    modules: [{
      id: 'audio', type: 'audio', order: 0, enabled: true,
      audioObjectKey: 'content/audio/voice-01.mp3',
      linkType: 'page', linkPath: '/pages/audio/index', linkLabel: '听更多',
      tracks: [
        {
          id: 'voice-01', title: '微声音 01', duration: '01:12', audioObjectKey: 'content/audio/voice-01.mp3', quote: '', subtitle: '', transcript: '',
          actions: [
            { id: 'action-page', label: '阅读本期人物', kind: 'page', path: '/pages/story-detail/index?id=story' },
            { id: 'action-share', label: '分享给朋友', kind: 'share' },
          ],
        },
        { id: 'voice-02', title: '微声音 02', duration: '00:45', audioObjectKey: 'content/audio/voice-02.mp3', quote: '', subtitle: '', transcript: '' },
      ],
    }],
  };
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'audio/mpeg', contentLength: 1 }),
    createDownloadUrl: async (key: string) => ({ url: `https://media.example/${key}`, expiresIn: 3600 }),
  } as unknown as StorageService;
  const controller = new ContentController({} as DatabaseService, storage, {} as AuditService, new ConfigService({}), { getJson: async () => cached } as unknown as RedisService, {} as JwtService);
  const result = await controller.home();
  const module = result.modules[0] as Record<string, unknown>;
  const tracks = module.tracks as Array<Record<string, unknown>>;
  assert.equal(module.audioUrl, 'https://media.example/content/audio/voice-01.mp3');
  assert.equal(tracks[1].audioUrl, 'https://media.example/content/audio/voice-02.mp3');
  assert.equal('audioObjectKey' in module, false);
  assert.equal(module.linkType, 'page');
  assert.equal(module.linkPath, '/pages/audio/index');
  assert.equal(module.linkLabel, '听更多');
  assert.equal('audioObjectKey' in tracks[0], false);
  assert.deepEqual(tracks[0].actions, [
    { id: 'action-page', label: '阅读本期人物', kind: 'page', path: '/pages/story-detail/index?id=story' },
    { id: 'action-share', label: '分享给朋友', kind: 'share' },
  ]);
});

test('contents and archive modules accept only their registered editorial entry fields', () => {
  const { controller } = issueEditHarness(1);
  const validate = (sections: unknown[]) => (controller as unknown as { validateIssueDraft: (value: unknown) => { sections: Array<Record<string, unknown>> } }).validateIssueDraft({ sections });
  const draft = validate([
    { id: 'contents', type: 'contents', order: 0, enabled: true, title: '本期目录', entry1Label: '人物纪实', entry1Summary: '手指一根一根松开', entry2Label: '微声音', entry2Summary: '第一个普通早晨', entry3Label: '此刻观察', entry3Summary: '从本期问题继续', entry4Label: '本期讨论', entry4Summary: '一起听见不同的经历' },
    { id: 'archive', type: 'archive', order: 1, enabled: true, title: '策展档案', entryLabel: 'ISSUE 01 · 往期精彩示意', entryTitle: '留住没有答案的时刻' },
  ]);
  assert.equal(draft.sections[0].entry4Summary, '一起听见不同的经历');
  assert.equal(draft.sections[1].entryTitle, '留住没有答案的时刻');
  assert.throws(() => validate([
    { id: 'archive', type: 'archive', order: 0, enabled: true, title: '策展档案', targetUrl: '/anything' },
  ]), BadRequestException);
});

test('issue home metadata rejects unsafe typography values and overlong rich text', () => {
  const { controller } = issueEditHarness(1);
  const normalize = (input: Record<string, unknown>) => (controller as unknown as {
    normalizeIssueInput: (body: unknown, required: boolean) => Record<string, unknown>;
  }).normalizeIssueInput(input, false);

  assert.throws(() => normalize({ homeMetaFontSize: 49 }), BadRequestException);
  assert.throws(() => normalize({ homeMetaColor: 'red' }), BadRequestException);
  assert.throws(() => normalize({ homeMetaRichText: 'x'.repeat(24001) }), BadRequestException);
  assert.throws(() => normalize({ homeCoverCaptionLeft: 'x'.repeat(81) }), BadRequestException);
  assert.throws(() => normalize({ homeCoverCaptionRight: '两行\n文字' }), BadRequestException);
});

test('upload URL returns a cleanup token bound to the administrator and exact object key', async () => {
  const { controller, signedTokens } = harness();
  const result = await controller.mediaUploadUrl(request, { fileName: 'cover.webp', contentType: 'image/webp', fileSize: 100, kind: 'image' });

  assert.equal(result.cleanupToken, 'valid-cleanup-token');
  assert.deepEqual(signedTokens[0], {
    payload: { sub: 'admin:test', scope: 'content_media_cleanup', objectKey },
    options: { expiresIn: 24 * 60 * 60 },
  });
});

test('media deletion commits its intent before deleting the object under the content lock', async () => {
  const { controller, events, committedAuditActions } = harness();
  const result = await controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary', cleanupToken: 'valid-cleanup-token' });

  assert.deepEqual(result, { deleted: true, auditIntentRecorded: true, auditRecorded: true });
  assert.ok(events.indexOf('audit:content.media.deletion_requested') < events.indexOf(`object:deleted:${objectKey}`));
  assert.ok(events.indexOf(`object:deleted:${objectKey}`) < events.indexOf('audit:content.media.deleted'));
  assert.equal(events.at(-1), 'lock:released');
  assert.deepEqual(committedAuditActions, ['content.media.deletion_requested', 'content.media.deleted']);
});

test('a referenced media object is not deleted or audited', async () => {
  const { controller, events, committedAuditActions, referenceSqls } = harness({ referenced: true });

  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary', cleanupToken: 'valid-cleanup-token' }), ConflictException);
  assert.match(referenceSqls[0], /home_background_object_key/);
  assert.match(referenceSqls[0], /homeBackgroundObjectKey/);
  assert.equal(events.some((event) => event.startsWith('object:deleted:')), false);
  assert.deepEqual(committedAuditActions, []);
  assert.equal(events.at(-1), 'lock:released');
});

test('media deletion stops when its intent audit cannot be committed', async () => {
  const { controller, events, committedAuditActions } = harness({ failIntentAudit: true });

  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary', cleanupToken: 'valid-cleanup-token' }), /intent_audit_unavailable/);
  assert.equal(events.some((event) => event.startsWith('object:deleted:')), false);
  assert.deepEqual(committedAuditActions, []);
  assert.equal(events.at(-1), 'lock:released');
});

test('media deletion failure is audited while preserving the intent record', async () => {
  const { controller, events, committedAuditActions } = harness({ failDelete: true });

  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary', cleanupToken: 'valid-cleanup-token' }), /storage_delete_unavailable/);
  assert.deepEqual(committedAuditActions, ['content.media.deletion_requested', 'content.media.deletion_failed']);
  assert.equal(events.some((event) => event.startsWith('object:deleted:')), false);
  assert.equal(events.at(-1), 'lock:released');
});

test('a failed completion audit leaves the committed deletion intent visible', async () => {
  const { controller, events, committedAuditActions } = harness({ failCompletionAudit: true });
  const result = await controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary', cleanupToken: 'valid-cleanup-token' });

  assert.deepEqual(result, { deleted: true, auditIntentRecorded: true, auditRecorded: false });
  assert.deepEqual(committedAuditActions, ['content.media.deletion_requested']);
  assert.equal(events.at(-1), 'lock:released');
});

test('a young orphan remains protected when deletion is called directly', async () => {
  const { controller, events, committedAuditActions } = harness({ orphanModifiedAt: new Date() });

  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey, purpose: 'orphan' }), ConflictException);
  assert.ok(events.includes(`object:metadata:${objectKey}`));
  assert.equal(events.some((event) => event.startsWith('object:deleted:')), false);
  assert.deepEqual(committedAuditActions, []);
  assert.equal(events.at(-1), 'lock:released');
});

test('temporary media deletion requires a valid object-bound cleanup token', async () => {
  const { controller, events } = harness({ cleanupClaims: { sub: 'admin:other', scope: 'content_media_cleanup', objectKey } });

  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary' }), ForbiddenException);
  await assert.rejects(controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary', cleanupToken: 'valid-cleanup-token' }), ForbiddenException);
  assert.equal(events.some((event) => event.startsWith('object:deleted:')), false);
  assert.equal(events.includes('lock:acquired:myriad-she-content-media'), false);

  const wrongObject = harness({ cleanupClaims: { sub: 'admin:test', scope: 'content_media_cleanup', objectKey: 'content/image/another.webp' } });
  await assert.rejects(wrongObject.controller.deleteUnusedMedia(request, { objectKey, purpose: 'temporary', cleanupToken: 'valid-cleanup-token' }), ForbiddenException);
  assert.equal(wrongObject.events.includes('lock:acquired:myriad-she-content-media'), false);
});

test('an old orphan is rechecked and then deleted', async () => {
  const { controller, events } = harness({ orphanModifiedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
  const result = await controller.deleteUnusedMedia(request, { objectKey, purpose: 'orphan' });

  assert.deepEqual(result, { deleted: true, auditIntentRecorded: true, auditRecorded: true });
  assert.ok(events.indexOf(`object:metadata:${objectKey}`) < events.indexOf('references:checked'));
  assert.ok(events.indexOf('references:checked') < events.indexOf(`object:deleted:${objectKey}`));
});

test('session advisory locks are released even when the protected operation fails', async () => {
  const events: string[] = [];
  const client = {
    query: async (sql: string) => { events.push(sql); return { rows: [] }; },
    release: (error?: Error) => { events.push(error ? 'release:error' : 'release'); },
  };
  const database = Object.create(DatabaseService.prototype) as DatabaseService;
  Object.defineProperty(database, 'pool', { value: { connect: async () => client } });

  await assert.rejects(database.withSessionAdvisoryLock('content-lock', async () => {
    events.push('callback');
    throw new Error('operation_failed');
  }), /operation_failed/);

  assert.deepEqual(events, [
    'select pg_advisory_lock(hashtext($1))',
    'callback',
    'select pg_advisory_unlock(hashtext($1))',
    'release',
  ]);
});

test('a connection with an unconfirmed advisory lock is discarded', async () => {
  const events: string[] = [];
  const client = {
    query: async (sql: string) => {
      events.push(sql);
      throw new Error('connection_lost');
    },
    release: (error?: Error) => { events.push(error ? 'release:error' : 'release'); },
  };
  const database = Object.create(DatabaseService.prototype) as DatabaseService;
  Object.defineProperty(database, 'pool', { value: { connect: async () => client } });

  await assert.rejects(database.withSessionAdvisoryLock('content-lock', async () => undefined), /connection_lost/);
  assert.deepEqual(events, ['select pg_advisory_lock(hashtext($1))', 'release:error']);
});

function storeGateHarness(options: {
  store: boolean; entry: boolean; products?: unknown[]; content?: Record<string, unknown>; storage?: StorageService;
  offers?: { id: string; price: number; inStock: boolean }[];
}) {
  const queried: string[] = [];
  const products = options.products ?? [
    { id: '01', name: '日常之物 01', english: 'daily-01', image: '/assets/shop/shop-item-01.svg', price: '¥100.00', priceLabel: '含税', description: '说明', optionDetails: '', dailyUseDetails: '', deliveryDetails: '', enabled: true },
    { id: '02', name: '日常之物 02', english: 'daily-02', image: '/assets/shop/shop-item-02.svg', price: '¥80.00', priceLabel: '含税', description: '说明', optionDetails: '', dailyUseDetails: '', deliveryDetails: '', enabled: true },
  ];
  const content = {
    brandName: 'Hitherbreath', brandSubtitle: '此刻归安', title: '日常之物', intro: '日常之物说明', previewNote: '', supportLabel: '联系支持',
    products,
    ...options.content,
  };
  const database = {
    query: async (sql: string) => {
      queried.push(sql);
      if (sql.includes('store_enabled')) return { rows: [{ store: options.store, entryEnabled: options.entry }], rowCount: 1 };
      if (sql.includes('from content_daily_objects')) {
        return { rows: [{ editVersion: 3, content }], rowCount: 1 };
      }
      if (sql.includes('from store_inventory')) return { rows: options.offers ?? [] };
      return { rows: [], rowCount: 0 };
    },
  } as unknown as DatabaseService;
  const storage = options.storage ?? ({
    objectMetadata: async () => { throw new Error('storage must not be used for local assets'); },
    createDownloadUrl: async () => { throw new Error('storage must not be used for local assets'); },
  } as unknown as StorageService);
  const controller = new ContentController(database, storage, {} as AuditService,
    new ConfigService({ APP_ENV: 'local', STORE_CHECKOUT_ENABLED: String(Boolean(options.offers)) }), {} as RedisService, {} as JwtService);
  return { controller, queried };
}

function dailyObjectsDto(overrides: Record<string, unknown> = {}) {
  return {
    editVersion: 3,
    brandName: 'Hitherbreath', brandSubtitle: '此刻归安', bagLabel: '购物袋', bagCount: '00',
    eyebrow: 'PRACTICE / DAILY OBJECTS', title: '日常之物', intro: '日常之物说明', previewNote: '仅供预览', supportLabel: '联系支持',
    landingTitle: '物不是答案。\n它只在日常里，\n支持一个动作发生。', landingIntro: '从具体的使用场景出发。', landingStatus: '正在研究 · 尚未开放',
    herDaysTitle: '她的日常', herDaysEnglish: 'HER DAYS', articleLabel: '日常文章节选',
    articleTitle: '在窗边坐一会儿', articleExcerpt: '今天把杯子放回桌面，也把自己放回当下。', articleImage: '', articleImageAlt: '窗边的人物日常',
    articleCaption: '一个普通的下午', officialArticleUrl: 'https://mp.weixin.qq.com/s/example', officialArticleButton: '前往公众号阅读完整文章',
    everydayObjectsTitle: '日常好物探索', everydayObjectsEnglish: 'EVERYDAY OBJECTS', everydayObjectsIntro: '基于观察到的人物日常，对日常好物的思考及探索。',
    products: [{ id: '01', name: '日常之物 01', english: 'daily-01', image: '/assets/shop/shop-item-01.svg', price: '¥100.00', priceLabel: '含税', description: '说明', optionDetails: '', dailyUseDetails: '', deliveryDetails: '', enabled: true }],
    ...overrides,
  };
}

test('store status reports closed when the system flag is off even if the practice entry is open', async () => {
  const { controller } = storeGateHarness({ store: false, entry: true });
  assert.deepEqual(await controller.storeStatus(), { open: false });
});

test('store status reports closed when the daily-goods entry is disabled even if the system flag is on', async () => {
  const { controller } = storeGateHarness({ store: true, entry: false });
  assert.deepEqual(await controller.storeStatus(), { open: false });
});

test('store status reports open only when both the system flag and the practice entry are enabled', async () => {
  const { controller } = storeGateHarness({ store: true, entry: true });
  assert.deepEqual(await controller.storeStatus(), { open: true });
});

test('daily objects withholds every product while the store is closed', async () => {
  const { controller } = storeGateHarness({ store: false, entry: true });
  const result = await controller.dailyObjects();
  assert.equal(result.products.length, 0);
  assert.equal((result as unknown as { title?: string }).title, '日常之物');
});

test('daily objects legacy content receives the configurable landing-page defaults', async () => {
  const { controller } = storeGateHarness({ store: false, entry: true });
  const result = await controller.dailyObjects();
  assert.equal(result.landingTitle, '物不是答案。\n它只在日常里，\n支持一个动作发生。');
  assert.equal(result.landingIntro, '这些物从具体的使用场景出发，帮助一个动作变得更容易，而不是替生活提供答案。');
  assert.equal(result.landingStatus, '正在研究 · 尚未开放');
  assert.equal(result.herDaysTitle, '她的日常');
  assert.equal(result.herDaysEnglish, 'HER DAYS');
  assert.equal(result.articleLabel, '日常文章节选');
  assert.equal(result.everydayObjectsTitle, '日常好物探索');
  assert.equal(result.everydayObjectsEnglish, 'EVERYDAY OBJECTS');
  assert.equal(result.everydayObjectsIntro, '基于观察到的人物日常，对日常好物的思考及探索。');
  assert.equal(result.articleImageUrl, '');
});

test('daily objects legacy drafts replace blank required copy while preserving optional article blanks', async () => {
  const published = dailyObjectsDto();
  const draft = {
    ...dailyObjectsDto(),
    landingTitle: '',
    landingIntro: '',
    landingStatus: '',
    herDaysTitle: '',
    herDaysEnglish: '',
    articleLabel: '',
    articleTitle: '',
    articleExcerpt: '',
    articleImage: '',
    articleImageAlt: '',
    articleCaption: '',
    officialArticleUrl: '',
    officialArticleButton: '',
    everydayObjectsTitle: '',
    everydayObjectsEnglish: '',
    everydayObjectsIntro: '',
  };
  const database = {
    query: async (sql: string) => {
      if (sql.includes('from content_daily_objects')) return { rows: [{ editVersion: 3, content: published }], rowCount: 1 };
      if (sql.includes('from admin_content_drafts')) return { rows: [{ editVersion: 6, content: draft }], rowCount: 1 };
      throw new Error(`Unexpected daily objects query: ${sql}`);
    },
  } as unknown as DatabaseService;
  const controller = new ContentController(database, {} as StorageService, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  const managed = await controller.manageDailyObjects();
  assert.equal(managed.draft, true);
  assert.equal(managed.landingTitle, '物不是答案。\n它只在日常里，\n支持一个动作发生。');
  assert.equal(managed.landingIntro, '这些物从具体的使用场景出发，帮助一个动作变得更容易，而不是替生活提供答案。');
  assert.equal(managed.landingStatus, '正在研究 · 尚未开放');
  assert.equal(managed.herDaysTitle, '她的日常');
  assert.equal(managed.herDaysEnglish, 'HER DAYS');
  assert.equal(managed.articleLabel, '日常文章节选');
  assert.equal(managed.officialArticleButton, '前往公众号阅读完整文章');
  assert.equal(managed.everydayObjectsTitle, '日常好物探索');
  assert.equal(managed.everydayObjectsEnglish, 'EVERYDAY OBJECTS');
  assert.equal(managed.everydayObjectsIntro, '基于观察到的人物日常，对日常好物的思考及探索。');
  assert.equal(managed.articleTitle, '');
  assert.equal(managed.articleExcerpt, '');
  assert.equal(managed.articleCaption, '');
  assert.equal(managed.officialArticleUrl, '');
});

test('daily objects uses a public article image even while products are withheld', async () => {
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'image/webp', contentLength: 1, lastModified: new Date() }),
    createPublicUrl: () => 'https://storage.invalid/article.webp',
    createDownloadUrl: async () => { throw new Error('daily object images must not be signed'); },
  } as unknown as StorageService;
  const { controller } = storeGateHarness({ store: false, entry: true, content: { articleImage: 'content/image/article.webp' }, storage });
  const result = await controller.dailyObjects();
  assert.equal(result.articleImageUrl, 'https://storage.invalid/article.webp');
  assert.equal(result.products.length, 0);
});

test('daily objects rejects unsafe article images and non-WeChat official article links', async () => {
  const { controller } = storeGateHarness({ store: true, entry: true });
  const update = (body: Record<string, unknown>) => controller.updateDailyObjects(request, body as never);
  await assert.rejects(update(dailyObjectsDto({ articleImage: 'ftp://example.com/article.webp' })), /日常文章配图/);
  await assert.rejects(update(dailyObjectsDto({ articleImage: '', officialArticleUrl: 'https://example.com/s/article' })), /mp.weixin.qq.com/);
});

test('daily objects draft save and manage read preserve the landing-page configuration', async () => {
  const published = dailyObjectsDto();
  let draft: Record<string, unknown> | null = null;
  let draftVersion = 3;
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes('from content_daily_objects where id = 1 for update')) {
        return { rows: [{ editVersion: 3, content: published }], rowCount: 1 };
      }
      if (sql.includes('from admin_content_drafts where content_key = \'daily-objects\' for update')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('insert into admin_content_drafts')) {
        draft = JSON.parse(String(values[0])) as Record<string, unknown>;
        draftVersion = Number(values[1]);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected daily objects query: ${sql}`);
    },
  } as unknown as PoolClient;
  const database = {
    query: async (sql: string) => {
      if (sql.includes('from content_daily_objects')) return { rows: [{ editVersion: 3, content: published }], rowCount: 1 };
      if (sql.includes('from admin_content_drafts')) return { rows: draft ? [{ editVersion: draftVersion, content: draft }] : [], rowCount: draft ? 1 : 0 };
      return { rows: [], rowCount: 0 };
    },
    withTransaction: async (callback: (transactionClient: PoolClient) => Promise<unknown>) => callback(client),
  } as unknown as DatabaseService;
  const audit = { record: async () => undefined } as unknown as AuditService;
  const controller = new ContentController(database, {} as StorageService, audit, new ConfigService({}), {} as RedisService, {} as JwtService);

  const product = { id: ' 01 ', name: '  日常  之物  ', english: ' daily  object ', image: ' /assets/shop/shop-item-01.svg ', price: ' ¥100 ', priceLabel: ' 含税 ', description: '  第一段  说明\n　第二段  ', optionDetails: '  规格  ', dailyUseDetails: '  使用  ', deliveryDetails: '  配送  ', enabled: true };
  const saved = await controller.updateDailyObjects(request, dailyObjectsDto({ articleTitle: '  在窗边  坐一会儿  ', products: [product] }) as never);
  assert.equal(saved.articleTitle, '  在窗边  坐一会儿  ');
  assert.equal(saved.everydayObjectsIntro, '基于观察到的人物日常，对日常好物的思考及探索。');
  const managed = await controller.manageDailyObjects();
  assert.equal(managed.articleTitle, saved.articleTitle);
  assert.deepEqual(managed.products[0], { ...product, id: '01', image: '/assets/shop/shop-item-01.svg' });
  assert.equal(managed.draft, true);
  assert.equal(managed.landingTitle, '物不是答案。\n它只在日常里，\n支持一个动作发生。');
  assert.equal(managed.officialArticleUrl, 'https://mp.weixin.qq.com/s/example');
  assert.equal(managed.officialArticleButton, '前往公众号阅读完整文章');
});

test('daily objects serves product images through the public immutable URL path', async () => {
  const products = [{
    id: '01', name: '日常之物 01', english: 'daily-01', image: 'content/image/2026-11/product.webp',
    price: '¥100.00', priceLabel: '含税', description: '说明', optionDetails: '', dailyUseDetails: '', deliveryDetails: '', enabled: true,
  }];
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'image/webp', contentLength: 1, lastModified: new Date() }),
    createPublicUrl: (key: string) => `https://storage.invalid/${key}`,
    createDownloadUrl: async () => { throw new Error('daily object images must not be signed'); },
  } as unknown as StorageService;
  const { controller } = storeGateHarness({ store: true, entry: true, products, storage });
  const result = await controller.dailyObjects();

  assert.equal(result.products[0].image, 'https://storage.invalid/content/image/2026-11/product.webp');
});

test('daily objects returns products once the store is open', async () => {
  const { controller } = storeGateHarness({ store: true, entry: true });
  const result = await controller.dailyObjects();
  assert.equal(result.products.length, 2);
  assert.equal(result.products[0].id, '01');
});

test('daily objects publishes checkout prices and shows when a configured product is out of stock', async () => {
  const { controller } = storeGateHarness({
    store: true, entry: true, offers: [{ id: '01', price: 8850, inStock: false }],
  });
  assert.deepEqual(await controller.storeStatus(), { open: true, checkoutEnabled: true });
  const [configured, displayOnly] = (await controller.dailyObjects()).products;
  assert.deepEqual([configured.price, configured.salePriceCents, configured.inStock], ['¥88.50', 8850, false]);
  assert.equal(displayOnly.salePriceCents, undefined);
});
test('daily objects never returns hidden products through the public route', async () => {
  const visible = dailyObjectsDto().products[0];
  const { controller } = storeGateHarness({
    store: true, entry: true, products: [visible, { ...visible, id: '02', enabled: false }],
  });
  assert.deepEqual((await controller.dailyObjects()).products.map(item => item.id), ['01']);
});
test('public brand popup is disabled when launch display is off', async () => {
  const database = {
    query: async () => ({ rows: [
      { key: 'brand_popup_enabled', value: false },
      { key: 'brand_popup_image', value: 'content/image/brand.webp' },
    ] }),
  } as unknown as DatabaseService;
  const storage = {
    objectMetadata: async () => { throw new Error('disabled popup must not inspect media'); },
    createDownloadUrl: async () => { throw new Error('disabled popup must not sign media'); },
  } as unknown as StorageService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual(await controller.brandPopup(), { enabled: false });
});

test('public brand popup returns a public image and display settings', async () => {
  let publicKey = '';
  const database = {
    query: async () => ({ rows: [
      { key: 'brand_popup_enabled', value: true },
      { key: 'brand_popup_image', value: 'content/image/brand.webp' },
      { key: 'brand_popup_duration', value: 6 },
      { key: 'brand_popup_frequency', value: 'once' },
      { key: 'brand_popup_alt', value: '  MYRIAD SHE 品牌图  ' },
      { key: 'brand_popup_closable', value: false },
    ] }),
  } as unknown as DatabaseService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'image/webp', contentLength: 128, lastModified: new Date() }),
    createPublicUrl: (key: string) => { publicKey = key; return 'https://storage.invalid/brand.webp'; },
    createDownloadUrl: async () => { throw new Error('brand popup images must not be signed'); },
  } as unknown as StorageService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual(await controller.brandPopup(), {
    enabled: true,
    imageUrl: 'https://storage.invalid/brand.webp',
    durationSeconds: 6,
    frequency: 'once',
    altText: 'MYRIAD SHE 品牌图',
    closable: false,
  });
  assert.equal(publicKey, 'content/image/brand.webp');
});

test('daily objects brand popup uses its own image and display settings', async () => {
  const queriedKeys: string[][] = [];
  const database = {
    query: async (_sql: string, values: unknown[]) => {
      queriedKeys.push(values[0] as string[]);
      return { rows: [
        { key: 'daily_objects_brand_popup_enabled', value: true },
        { key: 'daily_objects_brand_popup_image', value: 'content/image/daily-objects.webp' },
        { key: 'daily_objects_brand_popup_duration', value: 9 },
        { key: 'daily_objects_brand_popup_frequency', value: 'daily' },
        { key: 'daily_objects_brand_popup_alt', value: '  日常之物品牌图  ' },
        { key: 'daily_objects_brand_popup_closable', value: true },
      ] };
    },
  } as unknown as DatabaseService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'image/webp', contentLength: 128, lastModified: new Date() }),
    createPublicUrl: () => 'https://storage.invalid/daily-objects.webp',
    createDownloadUrl: async () => { throw new Error('daily object popup images must not be signed'); },
  } as unknown as StorageService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual(await controller.brandPopup('daily-objects'), {
    enabled: true,
    imageUrl: 'https://storage.invalid/daily-objects.webp',
    durationSeconds: 9,
    frequency: 'daily',
    altText: '日常之物品牌图',
    closable: true,
  });
  assert.deepEqual(queriedKeys, [[
    'daily_objects_brand_popup_enabled',
    'daily_objects_brand_popup_image',
    'daily_objects_brand_popup_duration',
    'daily_objects_brand_popup_frequency',
    'daily_objects_brand_popup_alt',
    'daily_objects_brand_popup_closable',
  ]]);
});

test('daily objects brand popup falls back to the legacy shared image until configured', async () => {
  let queryCount = 0;
  const database = {
    query: async () => {
      queryCount += 1;
      return queryCount === 1 ? { rows: [] } : { rows: [
        { key: 'brand_popup_enabled', value: true },
        { key: 'brand_popup_image', value: 'content/image/home.webp' },
        { key: 'brand_popup_duration', value: 5 },
        { key: 'brand_popup_frequency', value: 'once' },
        { key: 'brand_popup_alt', value: '首页品牌图' },
      ] };
    },
  } as unknown as DatabaseService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'image/webp', contentLength: 128, lastModified: new Date() }),
    createPublicUrl: () => 'https://storage.invalid/home.webp',
    createDownloadUrl: async () => { throw new Error('legacy popup images must not be signed'); },
  } as unknown as StorageService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual(await controller.brandPopup('daily-objects'), {
    enabled: true,
    imageUrl: 'https://storage.invalid/home.webp',
    durationSeconds: 5,
    frequency: 'once',
    altText: '首页品牌图',
    closable: true,
  });
  assert.equal(queryCount, 2);
});

test('public brand popup falls back to safe duration and frequency values', async () => {
  const database = {
    query: async () => ({ rows: [
      { key: 'brand_popup_enabled', value: true },
      { key: 'brand_popup_image', value: 'content/image/brand.webp' },
      { key: 'brand_popup_duration', value: 99 },
      { key: 'brand_popup_frequency', value: 'weekly' },
    ] }),
  } as unknown as DatabaseService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'image/webp', contentLength: 128, lastModified: new Date() }),
    createPublicUrl: () => 'https://storage.invalid/brand.webp',
    createDownloadUrl: async () => { throw new Error('popup images must not be signed'); },
  } as unknown as StorageService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual(await controller.brandPopup(), {
    enabled: true,
    imageUrl: 'https://storage.invalid/brand.webp',
    durationSeconds: 3,
    frequency: 'every_launch',
    altText: '',
    closable: true,
  });
});

test('public brand popup falls back safely and never signs invalid media', async () => {
  let signed = false;
  const database = {
    query: async () => ({ rows: [
      { key: 'brand_popup_enabled', value: true },
      { key: 'brand_popup_image', value: 'content/image/brand.webp' },
      { key: 'brand_popup_duration', value: 99 },
      { key: 'brand_popup_frequency', value: 'weekly' },
      { key: 'brand_popup_closable', value: true },
    ] }),
  } as unknown as DatabaseService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async () => ({ contentType: 'application/octet-stream', contentLength: 128, lastModified: new Date() }),
    createDownloadUrl: async () => { signed = true; return { url: 'https://storage.invalid/brand.webp', expiresIn: 3600 }; },
  } as unknown as StorageService;
  const controller = new ContentController(database, storage, {} as AuditService, new ConfigService({}), {} as RedisService, {} as JwtService);

  assert.deepEqual(await controller.brandPopup(), { enabled: false });
  assert.equal(signed, false);
});
