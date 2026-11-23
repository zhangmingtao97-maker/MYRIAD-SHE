import type { PublicHomeModule } from '../../miniprogram/utils/content';
import type { ManagedIssueModule } from './api-shapes';

export type JournalSection = 'journal-list' | 'journal-home' | 'journal-story' | 'journal-audio' | 'journal-discussion' | 'journal-archive';
export type IssueFieldKey = 'code' | 'label' | 'month' | 'edition' | 'theme' | 'question';

export interface JournalIssueFields {
  code: string;
  label: string;
  labelRichText: string;
  month: string;
  monthRichText: string;
  theme: string;
  themeRichText: string;
  question: string;
  questionRichText: string;
  status: string;
}

export function journalIssueStatusLabel(status: string) {
  if (status === 'published') return '线上发布';
  if (status === 'archived') return '已归档';
  return '草稿';
}

export const issueModuleLabels: Record<ManagedIssueModule['type'], string> = {
  issueMeta: '刊期信息', coverStory: '封面与主题', cover: '封面图片', opener: '主题开篇', story: '人物纪实',
  storyAction: '人物入口', image: '图片与说明', quote: '引言', audio: '微声音', question: '本期问题',
  observationAction: '观察入口', sharedPracticeAction: '一起谈谈', contents: '本期目录', archive: '策展档案', brandFooter: '品牌页尾',
};

export function issueModuleLabel(module: PublicHomeModule) {
  const label = issueModuleLabels[module.type as ManagedIssueModule['type']];
  return typeof label === 'string' ? label : module.type;
}

export function issueModuleSummary(module: PublicHomeModule) {
  if (module.type === 'audio') return `${(Array.isArray(module.tracks) && module.tracks.length) || (module.audioObjectKey || module.videoObjectKey || module.audioUrl || module.videoUrl ? 1 : 0)} 段微声音`;
  const summary = module.title || module.body || module.text || module.caption || module.eyebrow || '';
  return typeof summary === 'string' ? summary : '';
}

export function issueModuleSummaryRichText(module: PublicHomeModule) {
  if (module.type === 'audio') return '';
  if (module.title) return String(module.titleRichText || '');
  if (module.body) return String(module.bodyRichText || '');
  if (module.text) return String(module.textRichText || '');
  if (module.caption) return String(module.captionRichText || '');
  if (module.eyebrow) return String(module.eyebrowRichText || '');
  return '';
}
