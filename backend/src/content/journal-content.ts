import type { DiscussionContent } from './discussion-content';

export const issueModuleTypes = ['issueMeta', 'coverStory', 'cover', 'opener', 'story', 'storyAction', 'image', 'quote', 'audio', 'question', 'observationAction', 'sharedPracticeAction', 'contents', 'archive', 'brandFooter'] as const;
export type IssueModuleType = typeof issueModuleTypes[number];
export interface IssueAudioAction {
  id: string;
  label: string;
  labelRichText?: string;
  kind: 'page' | 'web' | 'share';
  path?: string;
  url?: string;
}
export interface IssueAudioTrack {
  id: string;
  title: string;
  titleRichText?: string;
  duration: string;
  mediaType: 'audio' | 'video';
  audioObjectKey: string;
  videoObjectKey: string;
  detailTitle: string;
  detailTitleRichText?: string;
  description: string;
  descriptionRichText?: string;
  quote: string;
  quoteRichText?: string;
  subtitle: string;
  subtitleRichText?: string;
  transcript: string;
  transcriptRichText?: string;
  actions?: IssueAudioAction[];
}
export interface IssueModule { id: string; type: IssueModuleType; order: number; enabled: boolean; tracks?: IssueAudioTrack[]; [key: string]: unknown }
export interface IssueDraftContent { sections: IssueModule[]; discussion: DiscussionContent }

interface JournalIssueMetadata {
  code: string;
  label: string;
  labelRichText: string;
  month: string;
  monthRichText: string;
  theme: string;
  themeRichText: string;
  question: string;
  questionRichText: string;
  microVoiceTitle: string | null;
  microVoiceDuration: string | null;
  homeMetaRichText: string;
  homeMetaFontSize: number;
  homeMetaColor: string;
  homeCoverCaptionLeft: string;
  homeCoverCaptionLeftRichText: string;
  homeCoverCaptionRight: string;
  homeCoverCaptionRightRichText: string;
}

export interface PublicHomeResponse {
  issue: (JournalIssueMetadata & { homeBackgroundUrl: string }) | null;
  question: string;
  coverUrl: string;
  microVoice: { title: string; duration: string; url: string; enabled: boolean };
  sections: string[];
  publishedVersion: number;
  modules: Array<Record<string, unknown>>;
}

export interface PublicHomeCache {
  issue: (JournalIssueMetadata & {
    coverObjectKey: string | null;
    microVoiceObjectKey: string | null;
    homeBackgroundObjectKey: string | null;
  }) | null;
  question: string;
  sections: string[];
  publishedVersion: number;
  modules: Array<Record<string, unknown>>;
}

export interface JournalPublicationRow {
  snapshot: { issue: PublicHomeCache['issue']; sections: IssueModule[]; discussion?: DiscussionContent };
  version: number;
}
