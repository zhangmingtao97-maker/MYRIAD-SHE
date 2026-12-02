import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { AuditService } from '../admin/audit.service';
import type { DatabaseService } from '../database/database.service';
import type { IssueAudioTrack, IssueDraftContent, IssueModule, JournalPublicationRow, PublicHomeCache } from './journal-content';

type JournalIssueToPublish = NonNullable<PublicHomeCache['issue']> & {
  draftContent: unknown;
  editVersion: number;
  publishedVersion: number;
};

interface JournalPublicationDependencies {
  database: Pick<DatabaseService, 'withTransaction'>;
  audit: Pick<AuditService, 'record'>;
  validateDraft: (draft: unknown) => IssueDraftContent;
  validateMedia: (media: { coverObjectKey?: string; microVoiceObjectKey?: string; videoObjectKey?: string; homeBackgroundObjectKey?: string }) => Promise<void>;
  invalidateHomeCache: () => Promise<void>;
}

function isTextInRange(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

/** 草稿可以保留未上传音频的条目；发布时只保留有音频的条目，最多 20 段。 */
function isPlayableAudioTrack(track: Partial<IssueAudioTrack>) {
  const key = track.mediaType === 'video' ? track.videoObjectKey : track.audioObjectKey;
  return typeof key === 'string' && key.trim().length > 0;
}

export function normalizePublishAudioTracks(sections: IssueModule[]) {
  for (const module of sections) {
    if (module.type !== 'audio' || !Array.isArray(module.tracks) || module.tracks.length === 0) continue;
    const playableTracks = module.tracks.filter((track) => isPlayableAudioTrack(track));
    if (playableTracks.length === 0) continue;
    module.tracks = playableTracks;
    const first = playableTracks[0];
    module.mediaType = first.mediaType === 'video' ? 'video' : 'audio';
    module.audioObjectKey = first.audioObjectKey || '';
    module.videoObjectKey = first.videoObjectKey || '';
    module.title = first.title;
    module.duration = first.duration;
    module.detailTitle = first.detailTitle;
    module.description = first.description;
    module.quote = first.quote;
    module.subtitle = first.subtitle;
    module.transcript = first.transcript;
    module.titleRichText = first.titleRichText;
    module.detailTitleRichText = first.detailTitleRichText;
    module.descriptionRichText = first.descriptionRichText;
    module.quoteRichText = first.quoteRichText;
    module.subtitleRichText = first.subtitleRichText;
    module.transcriptRichText = first.transcriptRichText;
  }
}

async function archiveOtherPublishedIssues(client: PoolClient, audit: JournalPublicationDependencies['audit'], actorId: string, issueId: string) {
  const result = await client.query<{ id: string }>(
    `update content_issues set status = 'archived', edit_version = edit_version + 1, updated_at = now()
     where status = 'published' and id <> $1
     returning id`, [issueId],
  );
  for (const issue of result.rows) {
    await audit.record({
      actorType: 'admin',
      actorId,
      action: 'content.issue.auto_archived',
      resourceType: 'content_issue',
      resourceId: issue.id,
      metadata: { reason: 'single_published_issue' },
    }, client);
  }
}

export async function publishJournalIssue(
  { database, audit, validateDraft, validateMedia, invalidateHomeCache }: JournalPublicationDependencies,
  { id, editVersion, actorId }: { id: string; editVersion?: number; actorId?: string },
) {
  if (!Number.isSafeInteger(editVersion) || Number(editVersion) < 1) throw new BadRequestException('期刊版本无效，请重新读取草稿');
  return database.withTransaction(async (client) => {
    await client.query(`select pg_advisory_xact_lock(hashtext('myriad-she-content-media'))`);
    const selected = await client.query<JournalIssueToPublish>(
      `select id, code, label, label_rich_text as "labelRichText", month, month_rich_text as "monthRichText", theme, theme_rich_text as "themeRichText", question, question_rich_text as "questionRichText", micro_voice_title as "microVoiceTitle", micro_voice_duration as "microVoiceDuration",
              cover_object_key as "coverObjectKey", micro_voice_object_key as "microVoiceObjectKey", home_background_object_key as "homeBackgroundObjectKey", home_meta_rich_text as "homeMetaRichText",
              home_meta_font_size as "homeMetaFontSize", home_meta_color as "homeMetaColor", home_cover_caption_left as "homeCoverCaptionLeft",
              home_cover_caption_left_rich_text as "homeCoverCaptionLeftRichText", home_cover_caption_right as "homeCoverCaptionRight",
              home_cover_caption_right_rich_text as "homeCoverCaptionRightRichText", draft_content as "draftContent", edit_version as "editVersion", published_version as "publishedVersion", status
       from content_issues where id = $1 for update`, [id],
    );
    const issue = selected.rows[0];
    if (!issue) throw new NotFoundException('期刊不存在');
    if (issue.editVersion !== editVersion) throw new ConflictException({ code: 'content_issue_changed', message: '草稿已被其他管理员修改，请载入最新版本后核对' });
    const draft = validateDraft(issue.draftContent);
    normalizePublishAudioTracks(draft.sections);
    const enabled = draft.sections.filter((item) => item.enabled);
    for (const type of ['issueMeta', 'question', 'observationAction', 'sharedPracticeAction'] as const) {
      if (!enabled.some((item) => item.type === type)) throw new BadRequestException(`发布内容缺少必需栏目：${type}`);
    }
    const question = enabled.find((item) => item.type === 'question');
    const issueMeta = enabled.find((item) => item.type === 'issueMeta');
    const coverStory = enabled.find((item) => item.type === 'coverStory');
    const opener = coverStory ?? enabled.find((item) => item.type === 'opener');
    if (!isTextInRange(question?.title, 2, 500) || !isTextInRange(opener?.title, 2, 200)) throw new BadRequestException('本期主题与问题不能为空');
    if (!coverStory && !enabled.some((item) => item.type === 'cover')) throw new BadRequestException('发布内容缺少必需栏目：cover');
    if (!coverStory && !enabled.some((item) => item.type === 'opener')) throw new BadRequestException('发布内容缺少必需栏目：opener');
    const hasEditorialImage = enabled.some((item) => ['cover', 'coverStory', 'image', 'story'].includes(item.type)
      && typeof item.imageObjectKey === 'string' && item.imageObjectKey.length > 0);
    if (!hasEditorialImage) throw new BadRequestException('发布前至少需要一张封面或人物图片');
    for (const module of enabled) {
      if ((module.type === 'cover' || module.type === 'image') && (typeof module.imageObjectKey !== 'string' || !module.imageObjectKey)) throw new BadRequestException('启用的图片栏目必须上传图片');
      if (module.type === 'story' && module.imageObjectKey && (!module.altText || typeof module.altText !== 'string')) throw new BadRequestException('人物图文栏目上传图片后必须填写替代文本');
      if (module.type === 'audio') {
        const tracks = module.tracks?.length ? module.tracks : [module as IssueModule & Partial<IssueAudioTrack>];
        if (!tracks.some(isPlayableAudioTrack)) throw new BadRequestException('启用的微声音至少需要上传 1 段音频或视频');
      }
    }
    for (const module of draft.sections) {
      if (typeof module.imageObjectKey === 'string' && module.imageObjectKey) await validateMedia({ coverObjectKey: module.imageObjectKey });
      const tracks = module.type === 'audio' && module.tracks?.length
        ? module.tracks
        : [{ audioObjectKey: module.audioObjectKey, videoObjectKey: module.videoObjectKey }];
      for (const track of tracks) {
        if (typeof track.audioObjectKey === 'string' && track.audioObjectKey) await validateMedia({ microVoiceObjectKey: track.audioObjectKey });
        if (typeof track.videoObjectKey === 'string' && track.videoObjectKey) await validateMedia({ videoObjectKey: track.videoObjectKey });
      }
    }
    if (issue.homeBackgroundObjectKey) await validateMedia({ homeBackgroundObjectKey: issue.homeBackgroundObjectKey });
    const coverSection = draft.sections.find((item) => item.type === 'coverStory' || item.type === 'cover');
    const audio = draft.sections.find((item) => item.type === 'audio');
    const month = issueMeta?.month || issue.month;
    const captionLeft = coverSection?.captionLeft ?? issue.homeCoverCaptionLeft;
    const captionRight = coverSection?.captionRight ?? issue.homeCoverCaptionRight;
    const voiceTitle = audio?.title ?? issue.microVoiceTitle;
    const voiceDuration = audio?.duration ?? issue.microVoiceDuration;
    if (!isTextInRange(month, 2, 40)) throw new BadRequestException('字段 month：刊期月份须为 2–40 个字符');
    if (!isTextInRange(captionLeft, 0, 80) || /[\r\n]/.test(captionLeft)) throw new BadRequestException('封面左侧图注须为不超过 80 字的单行文字');
    if (!isTextInRange(captionRight, 0, 80) || /[\r\n]/.test(captionRight)) throw new BadRequestException('封面右侧图注须为不超过 80 字的单行文字');
    if (voiceTitle !== null && !isTextInRange(voiceTitle, 0, 120)) throw new BadRequestException('微声音标题须为不超过 120 字的文字');
    if (voiceDuration !== null && !isTextInRange(voiceDuration, 0, 20)) throw new BadRequestException('微声音时长须为不超过 20 字的文字');
    const snapshot: JournalPublicationRow['snapshot'] = {
      issue: {
        code: issue.code,
        label: issue.label,
        labelRichText: typeof issueMeta?.eyebrowRichText === 'string' ? issueMeta.eyebrowRichText : (issue.labelRichText ?? ''),
        month,
        monthRichText: typeof issueMeta?.monthRichText === 'string' ? issueMeta.monthRichText : (issue.monthRichText ?? ''),
        theme: String(opener?.title || issue.theme),
        themeRichText: typeof opener?.titleRichText === 'string' ? opener.titleRichText : (issue.themeRichText ?? ''),
        question: String(question.title),
        questionRichText: typeof question?.titleRichText === 'string' ? question.titleRichText : (issue.questionRichText ?? ''),
        microVoiceTitle: voiceTitle,
        microVoiceDuration: voiceDuration,
        homeMetaRichText: issue.homeMetaRichText, homeMetaFontSize: issue.homeMetaFontSize, homeMetaColor: issue.homeMetaColor,
        homeCoverCaptionLeft: captionLeft,
        homeCoverCaptionLeftRichText: typeof coverSection?.captionLeftRichText === 'string'
          ? coverSection.captionLeftRichText
          : (issue.homeCoverCaptionLeftRichText ?? ''),
        homeCoverCaptionRight: captionRight,
        homeCoverCaptionRightRichText: typeof coverSection?.captionRightRichText === 'string'
          ? coverSection.captionRightRichText
          : (issue.homeCoverCaptionRightRichText ?? ''),
        coverObjectKey: typeof coverSection?.imageObjectKey === 'string' ? coverSection.imageObjectKey : issue.coverObjectKey,
        microVoiceObjectKey: typeof audio?.audioObjectKey === 'string' ? audio.audioObjectKey : issue.microVoiceObjectKey,
        homeBackgroundObjectKey: issue.homeBackgroundObjectKey || null,
      },
      sections: draft.sections,
      discussion: draft.discussion,
    };
    const version = Number(issue.publishedVersion || 0) + 1;
    await archiveOtherPublishedIssues(client, audit, actorId || 'admin:unknown', id);
    await client.query(`insert into content_issue_publications (issue_id, version, snapshot, published_by) values ($1, $2, $3::jsonb, $4)`, [id, version, JSON.stringify(snapshot), actorId || null]);
    await client.query(`update content_issues set status = 'published', published_version = $2, edit_version = edit_version + 1, updated_at = now() where id = $1`, [id, version]);
    await audit.record({ actorType: 'admin', actorId, action: 'content.issue.published', resourceType: 'content_issue', resourceId: id, metadata: { code: issue.code, version, moduleCount: draft.sections.length } }, client);
    await invalidateHomeCache();
    return { published: true, version };
  });
}
