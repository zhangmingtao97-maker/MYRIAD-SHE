import { responseMessage } from './admin-api';
import { isIssueLifecycle, isManagedIssueList, type IssueLifecycle, type ManagedIssue, type PublicHome } from './api-shapes';
import { isPublicHomeContent } from '../../miniprogram/utils/content';

type JournalRequest = (path: string, init?: RequestInit) => Promise<Response>;
export type JournalLifecycleAction = 'archive' | 'restore' | 'delete';

export interface JournalPublication {
  version: number;
  publishedAt: string;
  publishedBy: string | null;
  snapshot: unknown;
}

export class JournalRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

function issuePath(id: string) { return `/content/issues/${encodeURIComponent(id)}`; }

function json(method: 'POST' | 'PATCH' | 'DELETE', body: object): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

async function readResponse(response: Response, fallback: string) {
  if (!response.ok) {
    const payload = await response.clone().json().catch(() => null);
    throw new JournalRequestError(await responseMessage(response, fallback), response.status, typeof payload?.code === 'string' ? payload.code : undefined);
  }
  return response.json().catch(() => null);
}

export function createJournalApi(request: JournalRequest) {
  const list = async (fallback = '无法读取期刊列表') => {
    const items = await readResponse(await request('/content/issues'), fallback);
    if (!isManagedIssueList(items)) throw new Error('期刊列表格式无效，请刷新后台后重试');
    return items;
  };
  return {
    list,
    async dashboard() {
      const [home, issues, summary] = await Promise.all([
        request('/content/home').then((response) => readResponse(response, '暂时无法读取线上首页')),
        list(),
        request('/content/issues/summary').then((response) => readResponse(response, '暂时无法读取期刊摘要')),
      ]);
      if (!isPublicHomeContent(home)) throw new Error('首页内容格式无效');
      if (!isIssueDashboardConsistent(summary, issues, home)) throw new Error('期刊列表、生命周期摘要与首页发布内容不一致，请刷新后核实');
      return { home, issues, summary };
    },
    async saveDraft(id: string, payload: { code: string; editVersion?: number }) {
      const saved = await readResponse(await request(id ? issuePath(id) : '/content/issues', json(id ? 'PATCH' : 'POST', payload)), '保存期刊失败');
      if (!saved || typeof saved.id !== 'string' || !saved.id || saved.code !== payload.code.trim() || !Number.isSafeInteger(saved.editVersion) || saved.editVersion < 1 || (id && saved.id !== id)) {
        throw new Error('服务器未返回可确认的保存结果，本地修改已保留。请重新载入后核对草稿。');
      }
      const status = saved.status === 'draft' || saved.status === 'published' || saved.status === 'archived' ? saved.status as 'draft' | 'published' | 'archived' : undefined;
      return { id: saved.id as string, editVersion: saved.editVersion as number, status };
    },
    async publish(id: string, editVersion: number) {
      const result = await readResponse(await request(`${issuePath(id)}/publish`, json('POST', { editVersion })), '发布期刊失败');
      if (result?.published !== true || !Number.isSafeInteger(result.version) || result.version < 1) throw new Error('服务器未返回可确认的发布版本，请重新载入后核对线上内容。');
      return result.version as number;
    },
    async history(id: string): Promise<JournalPublication[]> {
      const items = await readResponse(await request(`${issuePath(id)}/history`), '无法读取发布历史');
      if (!Array.isArray(items) || !items.every((item) => item && typeof item === 'object' && Number.isSafeInteger(item.version) && item.version > 0
        && typeof item.publishedAt === 'string' && (item.publishedBy === null || typeof item.publishedBy === 'string') && 'snapshot' in item)) {
        throw new Error('发布历史格式无效，请重新读取');
      }
      return items;
    },
    async changeLifecycle(id: string, editVersion: number, action: JournalLifecycleAction, fallback: string) {
      const response = action === 'delete'
        ? await request(issuePath(id), json('DELETE', { editVersion }))
        : await request(`${issuePath(id)}/lifecycle`, json('PATCH', { editVersion, status: action === 'archive' ? 'archived' : 'draft' }));
      await readResponse(response, fallback);
    },
  };
}

export async function readPublishedJournal(request: JournalRequest, code: string): Promise<PublicHome> {
  const raw: unknown = await readResponse(await request(`/content/archive/${encodeURIComponent(code)}`, { cache: 'no-store' }), '暂时无法读取线上内容');
  if (!isPublicHomeContent(raw) || raw.issue?.code !== code) throw new Error('无法确认该期线上内容');
  return raw;
}

function isIssueDashboardConsistent(summary: unknown, issues: ManagedIssue[], homeValue: PublicHome): summary is IssueLifecycle {
  if (!isIssueLifecycle(summary)) return false;
  const publishedIssues = issues.filter((issue) => issue.status === 'published');
  const publishedIssue = publishedIssues[0] ?? null;
  const publicIssue = homeValue.issue;
  return summary.draftCount === issues.filter((issue) => issue.status === 'draft').length
    && summary.publishedCount === publishedIssues.length
    && summary.archivedCount === issues.filter((issue) => issue.status === 'archived').length
    && summary.publishedCode === (publishedIssue?.publishedCode ?? null)
    && summary.publishedUpdatedAt === (publishedIssue?.updatedAt ?? null)
    && homeValue.question === (publishedIssue?.publishedQuestion ?? '')
    && (publicIssue?.code ?? null) === (publishedIssue?.publishedCode ?? null)
    && (publicIssue?.label ?? null) === (publishedIssue?.publishedLabel ?? null)
    && (publicIssue?.month ?? null) === (publishedIssue?.publishedMonth ?? null)
    && (publicIssue?.theme ?? null) === (publishedIssue?.publishedTheme ?? null)
    && (publicIssue?.question ?? null) === (publishedIssue?.publishedQuestion ?? null)
    && (publicIssue?.labelRichText ?? '') === (publishedIssue?.publishedLabelRichText ?? '')
    && (publicIssue?.monthRichText ?? '') === (publishedIssue?.publishedMonthRichText ?? '')
    && (publicIssue?.themeRichText ?? '') === (publishedIssue?.publishedThemeRichText ?? '')
    && (publicIssue?.questionRichText ?? '') === (publishedIssue?.publishedQuestionRichText ?? '')
    && (publicIssue?.microVoiceTitle ?? null) === (publishedIssue?.publishedMicroVoiceTitle ?? null)
    && (publicIssue?.microVoiceDuration ?? null) === (publishedIssue?.publishedMicroVoiceDuration ?? null)
    && (publicIssue?.homeMetaRichText ?? '') === (publishedIssue?.publishedHomeMetaRichText ?? '')
    && (publicIssue?.homeMetaFontSize ?? 16) === (publishedIssue?.publishedHomeMetaFontSize ?? 16)
    && (publicIssue?.homeMetaColor ?? '') === (publishedIssue?.publishedHomeMetaColor ?? '')
    && (publicIssue?.homeCoverCaptionLeft ?? '') === (publishedIssue?.publishedHomeCoverCaptionLeft ?? '')
    && (publicIssue?.homeCoverCaptionLeftRichText ?? '') === (publishedIssue?.publishedHomeCoverCaptionLeftRichText ?? '')
    && (publicIssue?.homeCoverCaptionRight ?? '') === (publishedIssue?.publishedHomeCoverCaptionRight ?? '')
    && (publicIssue?.homeCoverCaptionRightRichText ?? '') === (publishedIssue?.publishedHomeCoverCaptionRightRichText ?? '')
    && homeValue.microVoice.title === (publishedIssue?.publishedMicroVoiceTitle ?? '')
    && homeValue.microVoice.duration === (publishedIssue?.publishedMicroVoiceDuration ?? '')
    // Media URLs are signed independently and may be temporarily unavailable
    // even when a published snapshot references an object. That must not make
    // otherwise-consistent issue metadata fail the whole dashboard refresh.
    && typeof homeValue.coverUrl === 'string'
    && typeof homeValue.microVoice.enabled === 'boolean';
}
