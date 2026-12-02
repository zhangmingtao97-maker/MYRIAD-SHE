import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import ts from 'typescript';
import { AuditService } from '../src/admin/audit.service';
import type { RedisService } from '../src/cache/redis.service';
import { ContentController } from '../src/content/content.controller';
import { defaultDiscussionContent } from '../src/content/discussion-content';
import type { IssueDraftContent, JournalPublicationRow } from '../src/content/journal-content';
import type { DatabaseService } from '../src/database/database.service';
import type { StorageService } from '../src/storage/storage.service';

const issueId = '00000000-0000-4000-8000-000000000001';
const request = { user: { sub: 'editor' } } as Request & { user: { sub: string } };

// Load the actual client modules while keeping their build roots independent.
const clientRoot = resolve(__dirname, '../../..');
const clientModules = new Map<string, Record<string, any>>();
function loadClient(path: string, globals: Record<string, unknown> = {}, imports: Record<string, unknown> = {}) {
  const file = resolve(clientRoot, `${path}.ts`);
  if (!Object.keys(globals).length && !Object.keys(imports).length && clientModules.has(file)) return clientModules.get(file)!;
  const output = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  runInNewContext(output, {
    exports, URL, URLSearchParams, Headers, Response, ...globals,
    require: (id: string) => imports[id] ?? loadClient(resolve(dirname(file), id)),
  });
  if (!Object.keys(globals).length && !Object.keys(imports).length) clientModules.set(file, exports);
  return exports as Record<string, any>;
}

function draft(legacy = false): IssueDraftContent {
  const discussion = defaultDiscussionContent();
  discussion.copy.title = '在光线里停一下';
  return {
    discussion,
    sections: [
      { id: 'meta', type: 'issueMeta', order: 0, enabled: true, eyebrow: 'ISSUE 07', month: 'Nov 2026', monthRichText: '<strong>Nov 2026</strong>', introduction: '这一期，我们从窗边说起。', ...(!legacy ? { edition: 'AT THE WINDOW' } : {}) },
      { id: 'cover', type: legacy ? 'cover' : 'coverStory', order: 1, enabled: true, imageObjectKey: 'content/image/cover.webp', altText: '窗前的椅子', captionLeft: '', captionRight: '本期封面', ...(!legacy ? { title: '窗边的下午', titleRichText: '<em>窗边的下午</em>' } : {}) },
      { id: 'opening', type: 'opener', order: 2, enabled: legacy, title: '窗边的下午' },
      { id: 'question', type: 'question', order: 3, enabled: true, eyebrow: '', title: '你会在哪一刻停下来？', titleRichText: '<strong>你会在哪一刻停下来？</strong>' },
      { id: 'observation', type: 'observationAction', order: 4, enabled: true, title: '开始观察', linkType: 'page', linkPath: '/pages/observation/index?issueCode=issue-07' },
      { id: 'practice', type: 'sharedPracticeAction', order: 5, enabled: true, title: '共同实践' },
      { id: 'voices', type: 'audio', order: 6, enabled: true, tracks: [
        { id: 'voice-empty', title: '未传文件', duration: '', mediaType: 'audio', audioObjectKey: '', videoObjectKey: '', detailTitle: '', description: '', quote: '', subtitle: '', transcript: '' },
        { id: 'voice-video', title: '一段影像', duration: '01:10', mediaType: 'video', audioObjectKey: '', videoObjectKey: 'content/video/window.mp4', detailTitle: '窗前', description: '', quote: '', subtitle: '', transcript: '', actions: [{ id: 'share', kind: 'share', label: '分享这段影像' }] },
        { id: 'voice-audio', title: '一段声音', duration: '02:10', mediaType: 'audio', audioObjectKey: 'content/audio/window.mp3', videoObjectKey: '', detailTitle: '', description: '', quote: '', subtitle: '', transcript: '' },
      ] },
    ],
  };
}

function journalHarness() {
  type Row = NonNullable<JournalPublicationRow['snapshot']['issue']> & { id: string; editVersion: number; publishedVersion: number; status: string; draftContent: IssueDraftContent };
  const initial: Row = {
    id: issueId, code: 'issue-07', editVersion: 3, publishedVersion: 0, status: 'draft', draftContent: draft(),
    label: 'ISSUE 07', month: 'Nov 2026', theme: '旧的编辑主题', question: '旧的编辑问题',
    labelRichText: '', monthRichText: '', themeRichText: '', questionRichText: '', microVoiceTitle: null, microVoiceDuration: null,
    homeMetaRichText: '', homeMetaColor: '#40362f', homeMetaFontSize: 16, homeCoverCaptionLeft: '原图注', homeCoverCaptionRight: '本期封面',
    homeCoverCaptionLeftRichText: '', homeCoverCaptionRightRichText: '', coverObjectKey: null, microVoiceObjectKey: null, homeBackgroundObjectKey: 'content/image/background.webp',
  };
  let issue = structuredClone(initial);
  let publication: JournalPublicationRow | null = null;
  let cache: unknown = null;
  let cacheAvailable = true;
  const auditActions: string[] = [];
  const transactionEvents: string[] = [];
  const db = {
    withTransaction: async (run: (client: PoolClient) => Promise<unknown>) => {
      const workingIssue = structuredClone(issue);
      let workingPublication = publication;
      const audit: string[] = [];
      transactionEvents.push('begin');
      const client = { query: async (sql: string, values: unknown[]) => {
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('for update')) return { rows: [workingIssue] };
        if (sql.includes('insert into content_issues')) {
          Object.assign(workingIssue, {
            code: values[0], label: values[1], labelRichText: values[2], month: values[3], monthRichText: values[4],
            theme: values[5], themeRichText: values[6], question: values[7], questionRichText: values[8], coverObjectKey: values[11],
            draftContent: JSON.parse(String(values.at(-1))), editVersion: 1,
          });
          return { rows: [workingIssue] };
        }
        if (sql.includes('draft_content =')) {
          // The draft save constructs its assignment order from the supplied fields.
          const index = Number(sql.match(/draft_content = \$(\d+)/)?.[1]);
          workingIssue.draftContent = JSON.parse(String(values[index - 1]));
          workingIssue.editVersion++;
          return { rows: [workingIssue] };
        }
        if (sql.includes("status = 'archived'")) return { rows: [{ id: 'prior-issue' }] };
        if (sql.includes('insert into content_issue_publications')) {
          workingPublication = { version: Number(values[1]), snapshot: JSON.parse(String(values[2])) };
          return { rows: [] };
        }
        if (sql.includes("status = 'published'")) {
          workingIssue.status = 'published'; workingIssue.editVersion++; workingIssue.publishedVersion = Number(values[1]);
          return { rows: [] };
        }
        if (sql.includes('insert into audit_logs')) { audit.push(String(values[2])); return { rows: [] }; }
        throw new Error(`Unexpected query ${sql}`);
      } } as unknown as PoolClient;
      try {
        const result = await run(client);
        issue = workingIssue; publication = workingPublication; auditActions.push(...audit); transactionEvents.push('commit');
        return result;
      } catch (error) {
        transactionEvents.push('rollback');
        throw error;
      }
    },
    withSessionAdvisoryLock: async (_: string, run: (client: { query: typeof query }) => Promise<unknown>) => run({ query }),
    query,
  } as unknown as DatabaseService;
  async function query(sql: string) {
    if (sql.includes('select publication.snapshot, publication.version')) return { rows: publication ? [publication] : [] };
    if (sql.includes('as "questionRichText"')) {
      const { code, label, labelRichText, month, monthRichText, theme, themeRichText, question, questionRichText } = publication!.snapshot.issue!;
      return { rows: [{ code, label, labelRichText, month, monthRichText, theme, themeRichText, question, questionRichText }] };
    }
    throw new Error(`Unexpected query ${sql}`);
  }
  const redis = {
    getJson: async () => cache,
    setJson: async (_: string, payload: unknown) => { cache = JSON.parse(JSON.stringify(payload)); return true; },
    delete: async () => { if (cacheAvailable) cache = null; return cacheAvailable; },
  } as unknown as RedisService;
  const storage = {
    maxUploadBytes: () => 1024,
    objectMetadata: async (key: string) => ({ contentType: key.endsWith('.mp3') ? 'audio/mpeg' : key.endsWith('.mp4') ? 'video/mp4' : 'image/webp', contentLength: 1 }),
    createPublicUrl: (key: string) => `https://media.example/${key}`,
    createDownloadUrl: async (key: string) => ({ url: `https://media.example/${key}` }),
  } as unknown as StorageService;
  const controller = new ContentController(db, storage, new AuditService(db), new ConfigService({}), redis, {} as JwtService);
  async function fetch(path: string, init?: RequestInit) {
    try {
      if (path === '/content/issues' && init?.method === 'POST') return Response.json(await controller.createIssue(request, JSON.parse(String(init.body))));
      if (path === `/content/issues/${issueId}` && init?.method === 'PATCH') return Response.json(await controller.updateIssue(request, issueId, JSON.parse(String(init.body))));
      if (path === `/content/issues/${issueId}/publish` && init?.method === 'POST') return Response.json(await controller.publishIssue(request, issueId, JSON.parse(String(init.body))));
      if (path === '/content/home') return Response.json(await controller.home());
      if (path === '/content/archive/issue-07') return Response.json(await controller.publicArchiveIssue('issue-07'));
      if (path === '/content/issues/issue-07') return Response.json(await controller.publishedIssue('issue-07'));
      throw new Error(`Unexpected request ${path}`);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      return Response.json(error.getResponse(), { status: error.getStatus() });
    }
  }
  return { fetch, auditActions, transactionEvents, get issue() { return issue; }, get publication() { return publication; }, setCacheAvailable(value: boolean) { cacheAvailable = value; } };
}

test('admin draft save and publish round-trip into the actual archive preview and mini-program readers', async () => {
  const server = journalHarness();
  const { createJournalApi, readPublishedJournal } = loadClient('management/src/journal-api');
  const miniContent = loadClient('miniprogram/utils/content');
  const api = createJournalApi(server.fetch);
  const initial = await (await server.fetch('/content/home')).json();
  assert.ok(miniContent.isPublicHomeContent(initial));
  assert.equal(initial.issue, null);
  const saved = await api.saveDraft(issueId, { code: 'issue-07', label: 'ISSUE 07', labelRichText: '', editVersion: 3, draftContent: draft() });
  assert.equal(saved.editVersion, 4);
  assert.equal(server.issue.draftContent.sections.at(-1)?.id, 'voices');
  assert.equal((await (await server.fetch('/content/home')).json()).issue, null);
  assert.equal(await api.publish(issueId, saved.editVersion), 1);
  const home = await (await server.fetch('/content/home')).json();
  const preview = await readPublishedJournal(server.fetch, 'issue-07');
  assert.ok(miniContent.isPublicHomeContent(home));
  assert.deepEqual(preview, home);
  assert.equal(preview.publishedVersion, 1);
  assert.equal(preview.issue.theme, '窗边的下午');
  assert.equal(preview.issue.themeRichText, '<em>窗边的下午</em>');
  assert.equal(preview.issue.homeCoverCaptionLeft, '');
  assert.equal(preview.issue.homeBackgroundUrl, 'https://media.example/content/image/background.webp');
  assert.equal(preview.coverUrl, 'https://media.example/content/image/cover.webp');
  assert.equal(preview.modules.some((module: { id: string }) => module.id === 'opening'), false);
  const audio = preview.modules.find((module: { type: string }) => module.type === 'audio');
  assert.equal(audio.id, 'voices');
  assert.deepEqual(audio.tracks.map((track: { id: string }) => track.id), ['voice-video', 'voice-audio']);
  assert.equal(audio.tracks[0].videoUrl, 'https://media.example/content/video/window.mp4');
  assert.equal(audio.tracks[1].audioUrl, 'https://media.example/content/audio/window.mp3');
  assert.equal(audio.tracks[0].actions[0].label, '分享这段影像');
  assert.ok(!JSON.stringify(preview).includes('ObjectKey'));
  assert.equal(server.publication?.snapshot.discussion?.copy.title, '在光线里停一下');
  assert.deepEqual(server.auditActions, ['content.issue.updated', 'content.issue.auto_archived', 'content.issue.published']);
  const observation = await (await server.fetch('/content/issues/issue-07')).json();
  assert.ok(miniContent.isPublishedIssue(observation));
  assert.equal(observation.question, home.question);
  assert.equal(observation.questionRichText, '<strong>你会在哪一刻停下来？</strong>');

  let miniHomePage: any;
  loadClient('miniprogram/pages/home/index', { Page: (definition: unknown) => { miniHomePage = definition; } }, {
    '../../utils/request': { request: async () => home }, '../../utils/brand-popup': {}, '../../utils/audio-source': {},
  });
  miniHomePage.setData = (patch: unknown) => Object.assign(miniHomePage.data, patch);
  miniHomePage.applyHomeContent(home);
  const heading = miniContent.journalIssueHeading(preview.modules[0], preview.issue);
  assert.equal(miniHomePage.data.issueHeader.edition, `${heading.month}${heading.editionSuffix}`);
  assert.equal(miniHomePage.data.issueHeader.edition, 'NOVEMBER 2026 · AT THE WINDOW');
  assert.equal(miniHomePage.data.homeIntroduction, '这一期，我们从窗边说起。');
  assert.equal(miniHomePage.data.modules.find((module: { id: string }) => module.id === 'voices').primaryTrack.id, 'voice-video');

  const nextDraft = draft();
  nextDraft.sections.find((module) => module.type === 'issueMeta')!.introduction = '这句还没发布';
  await api.saveDraft(issueId, { code: 'issue-07', editVersion: 5, draftContent: nextDraft });
  assert.deepEqual(await readPublishedJournal(server.fetch, 'issue-07'), preview);
  await assert.rejects(api.publish(issueId, 5), { status: 409, code: 'content_issue_changed' });
  const malformed = { ...preview, issue: { ...preview.issue, monthRichText: null } };
  assert.equal(miniContent.isPublicHomeContent(malformed), false);
  await assert.rejects(readPublishedJournal(async () => Response.json(malformed), 'issue-07'), /无法确认该期线上内容/);
});

test('legacy cover and opener keep the default edition, and a failed publish leaves the previous snapshot intact', async () => {
  const server = journalHarness();
  const { createJournalApi, readPublishedJournal } = loadClient('management/src/journal-api');
  const miniContent = loadClient('miniprogram/utils/content');
  const api = createJournalApi(server.fetch);
  await api.saveDraft(issueId, { code: 'issue-07', editVersion: 3, draftContent: draft(true) });
  await api.publish(issueId, 4);
  const current = await readPublishedJournal(server.fetch, 'issue-07');
  assert.ok(miniContent.isPublicHomeContent(current));
  assert.equal(miniContent.journalIssueHeading(current.modules[0], current.issue).editionSuffix, ' · A CURATED EDITION');
  const cover = miniContent.journalHomeModules(current.modules).find((module: { type: string }) => module.type === 'coverStory');
  assert.equal(cover.title, current.issue.theme);
  assert.equal(cover.imageUrl, current.coverUrl);

  const nextDraft = draft();
  nextDraft.sections[0].edition = '';
  nextDraft.sections[0].introduction = '';
  await api.saveDraft(issueId, { code: 'issue-07', editVersion: 5, draftContent: nextDraft });
  server.setCacheAvailable(false);
  await assert.rejects(api.publish(issueId, 6), { status: 503, code: 'content_home_cache_unavailable' });
  assert.equal(server.transactionEvents.at(-1), 'rollback');
  assert.equal(server.issue.editVersion, 6);
  assert.equal(server.issue.publishedVersion, 1);
  assert.equal(server.auditActions.filter((action) => action === 'content.issue.published').length, 1);
  assert.deepEqual(await readPublishedJournal(server.fetch, 'issue-07'), current);
  server.setCacheAvailable(true);
  assert.equal(await api.publish(issueId, 6), 2);
  const updated = await readPublishedJournal(server.fetch, 'issue-07');
  const heading = miniContent.journalIssueHeading(updated.modules[0], updated.issue);
  assert.equal(heading.editionSuffix, '');
  assert.equal(heading.introduction, '');
});

test('plain-only drafts can publish, and overlong public copy is rejected on save', async () => {
  const server = journalHarness();
  const { createJournalApi, readPublishedJournal } = loadClient('management/src/journal-api');
  const api = createJournalApi(server.fetch);
  const draftWithLongMonth = draft();
  draftWithLongMonth.sections[0].monthRichText = `<strong>${'长'.repeat(41)}</strong>`;
  await assert.rejects(api.saveDraft(issueId, { code: 'issue-07', editVersion: 3, draftContent: draftWithLongMonth }), /字段 month/);
  assert.equal(server.issue.editVersion, 3);

  const saved = await api.saveDraft('', {
    code: 'issue-07', label: 'ISSUE 07', month: 'Nov 2026', theme: '窗边的下午', question: '你会在哪一刻停下来？',
    labelRichText: '', monthRichText: '', themeRichText: '', questionRichText: '', coverObjectKey: 'content/image/cover.webp',
  });
  assert.equal(await api.publish(saved.id, saved.editVersion), 1);
  const preview = await readPublishedJournal(server.fetch, 'issue-07');
  assert.equal(preview.issue.theme, '窗边的下午');
  assert.equal(preview.question, '你会在哪一刻停下来？');
  assert.ok(preview.modules.some((module: { type: string }) => module.type === 'sharedPracticeAction'));
});
