<script setup lang="ts">
import type { ManagedIssue, PublicHome } from '../api-shapes';
import type { JournalLifecycleAction, JournalPublication } from '../journal-api';
import { issueModuleLabel, issueModuleSummary, issueModuleSummaryRichText, journalIssueStatusLabel, type IssueFieldKey, type JournalIssueFields, type JournalSection } from '../journal-presentation';
import JournalRichTextField from './JournalRichTextField.vue';
import PublicationStatus from './PublicationStatus.vue';
import RichTextView from './RichTextView.vue';

defineProps<{
  issues: ManagedIssue[];
  home: PublicHome | null;
  issueForm: JournalIssueFields;
  editingIssueId: string;
  editingIssueEditVersion: number;
  edition: string;
  issueFieldErrors: Partial<Record<IssueFieldKey, string>>;
  issueActionBusy: boolean;
  uploading: boolean;
  issueDraftDirty: boolean;
  issueConflict: boolean;
  issueConflictResolved: string;
  journalCoverTitle: string;
  journalCoverTitleRichText: string;
  journalQuestionTitle: string;
  journalQuestionTitleRichText: string;
  journalCurrentIssue: ManagedIssue | null;
  issueSaveMessage: string;
  issueSavedAt: string;
  issueHistory: JournalPublication[];
  displayDate: (value?: string | null) => string;
}>();
type RichTextField = 'label' | 'month' | 'theme' | 'question';
const emit = defineEmits<{
  new: [];
  edit: [issue: ManagedIssue];
  lifecycle: [issue: ManagedIssue, action: JournalLifecycleAction];
  code: [value: string];
  edition: [value: string];
  field: [field: RichTextField, value: string];
  'rich-text': [field: RichTextField, value: string];
  navigate: [section: JournalSection];
  save: [];
  publish: [];
  history: [];
  preview: [];
  rebase: [];
}>();
</script>

<template>
  <section id="journal-list" class="content-area">
    <div class="journal-list-layout">
      <aside class="panel issue-list-panel">
        <div class="section-heading"><h3>全部期次</h3><div class="issue-list-heading-actions"><small>{{ issues.length }} 期</small><button type="button" class="quiet" @click="emit('new')">＋ 新建期刊</button></div></div>
        <div v-for="item in issues" :key="item.id" class="issue-list-row" :class="{ active: editingIssueId === item.id }">
          <button type="button" class="issue-list-item" :class="{ active: editingIssueId === item.id }" @click="emit('edit', item)"><strong><RichTextView inline :text="item.label" :rich-text="item.labelRichText" /> · <RichTextView inline :text="item.theme" :rich-text="item.themeRichText" /></strong><small><RichTextView inline :text="item.month" :rich-text="item.monthRichText" /> · {{ journalIssueStatusLabel(item.status) }} · v{{ item.publishedVersion }}</small></button>
          <div class="issue-list-actions" aria-label="期刊操作">
            <button v-if="item.status === 'published'" type="button" class="quiet" :disabled="issueActionBusy" :aria-label="`归档期刊 ${item.code}`" @click="emit('lifecycle', item, 'archive')">归档</button>
            <button v-if="item.status === 'archived'" type="button" class="quiet" :disabled="issueActionBusy" :aria-label="`恢复期刊 ${item.code} 为草稿`" @click="emit('lifecycle', item, 'restore')">恢复草稿</button>
            <button type="button" class="quiet danger" :disabled="issueActionBusy" :aria-label="`删除期刊 ${item.code}`" @click="emit('lifecycle', item, 'delete')">删除</button>
          </div>
        </div>
        <p v-if="!issues.length" class="muted">还没有期刊。先新建一份草稿。</p>
        <details class="issue-live-home"><summary>当前线上首页 <span>v{{ home?.publishedVersion || 0 }}</span></summary>
          <div v-if="home?.issue" class="issue-live-home-body"><strong><RichTextView inline :text="home.issue.label" :rich-text="home.issue.labelRichText" /> · <RichTextView inline :text="home.issue.theme" :rich-text="home.issue.themeRichText" /></strong><small><RichTextView inline :text="home.issue.month" :rich-text="home.issue.monthRichText" /> · {{ home.issue.code }}</small>
            <ol><li v-for="(module, index) in (home.modules || []).filter((item) => item.enabled)" :key="module.id"><span>{{ String(index + 1).padStart(2, '0') }}</span><div><strong>{{ issueModuleLabel(module) }}</strong><small><RichTextView inline :text="issueModuleSummary(module)" :rich-text="issueModuleSummaryRichText(module)" :fallback="'无摘要'" /></small></div></li></ol>
          </div><p v-else class="muted">当前没有已发布期刊。</p>
        </details>
      </aside>
      <div class="journal-list-main">
        <form v-if="!editingIssueId" class="panel issue-editor-form journal-create-form" novalidate @submit.prevent="emit('save')">
          <div class="section-heading"><div><p class="eyebrow">NEW ISSUE</p><h3>新建期刊草稿</h3></div><small>只在后台保存，不会立即上线</small></div>
          <div class="journal-meta-grid">
            <div class="journal-meta-column">
              <label class="journal-issue-field" data-issue-field="code" :class="{ 'is-invalid': issueFieldErrors.code }">期刊编号<input :value="issueForm.code" required minlength="2" maxlength="64" placeholder="例如：issue-03" :aria-invalid="Boolean(issueFieldErrors.code)" @input="emit('code', ($event.target as HTMLInputElement).value)" /><small v-if="issueFieldErrors.code" class="field-inline-error" role="alert">{{ issueFieldErrors.code }}</small></label>
              <div class="journal-issue-field" data-issue-field="month" :class="{ 'is-invalid': issueFieldErrors.month }"><JournalRichTextField :model-value="issueForm.month" :rich-text="issueForm.monthRichText" label="刊期月份" :invalid="Boolean(issueFieldErrors.month)" :error="issueFieldErrors.month || ''" @update:model-value="emit('field', 'month', $event)" @update:rich-text="emit('rich-text', 'month', $event)" /></div>
              <label class="journal-issue-field" data-issue-field="edition" :class="{ 'is-invalid': issueFieldErrors.edition }">英文刊期标识<input :value="edition" @input="emit('edition', ($event.target as HTMLInputElement).value)" maxlength="40" placeholder="A CURATED EDITION" :aria-invalid="Boolean(issueFieldErrors.edition)" aria-describedby="issue-edition-help-create"  /><small v-if="issueFieldErrors.edition" class="field-inline-error" role="alert">{{ issueFieldErrors.edition }}</small><small id="issue-edition-help-create" class="field-help">显示在刊期月份右侧；留空后隐藏；保存草稿并确认发布后生效。</small></label>
            </div>
            <div class="journal-meta-column">
              <div class="journal-issue-field" data-issue-field="label" :class="{ 'is-invalid': issueFieldErrors.label }"><JournalRichTextField :model-value="issueForm.label" :rich-text="issueForm.labelRichText" label="期刊标签" :invalid="Boolean(issueFieldErrors.label)" :error="issueFieldErrors.label || ''" @update:model-value="emit('field', 'label', $event)" @update:rich-text="emit('rich-text', 'label', $event)" /></div>
            </div>
          </div>
          <div class="form-grid issue-create-basics"><div class="journal-issue-field" data-issue-field="theme" :class="{ 'is-invalid': issueFieldErrors.theme }"><JournalRichTextField :model-value="issueForm.theme" :rich-text="issueForm.themeRichText" label="本期主题" :invalid="Boolean(issueFieldErrors.theme)" :error="issueFieldErrors.theme || ''" @update:model-value="emit('field', 'theme', $event)" @update:rich-text="emit('rich-text', 'theme', $event)" /></div><div class="journal-issue-field" data-issue-field="question" :class="{ 'is-invalid': issueFieldErrors.question }"><JournalRichTextField :model-value="issueForm.question" :rich-text="issueForm.questionRichText" label="本期问题" :invalid="Boolean(issueFieldErrors.question)" :error="issueFieldErrors.question || ''" @update:model-value="emit('field', 'question', $event)" @update:rich-text="emit('rich-text', 'question', $event)" /></div></div>
          <p class="field-help">创建后进入「首页策展」继续补充封面、人物、声音与讨论。这里填写的主题与问题会成为封面标题和「本期问题」栏目的初始值；这些模块共用同一份草稿。</p>
          <div class="form-actions"><button type="submit" :disabled="uploading">{{ uploading ? '创建中…' : '创建草稿并继续' }}</button><button type="button" class="quiet" @click="emit('new')">清空</button></div>
        </form>
        <template v-else>
          <section class="panel journal-overview">
            <div class="section-heading"><div><p class="eyebrow">CURRENT ISSUE</p><h3><RichTextView inline :text="issueForm.label" :rich-text="issueForm.labelRichText" /> · <RichTextView inline :text="issueForm.month" :rich-text="issueForm.monthRichText" /></h3></div><span class="journal-status-pill" :class="'is-' + issueForm.status">{{ journalIssueStatusLabel(issueForm.status) }}</span></div>
            <div class="journal-overview-meta">
              <div><small>期刊编号</small><strong>{{ issueForm.code }}</strong></div>
              <div><small>本期主题</small><strong><RichTextView inline :text="journalCoverTitle" :rich-text="journalCoverTitleRichText" fallback="尚未填写封面标题" /></strong></div>
              <div><small>本期问题</small><strong><RichTextView inline :text="journalQuestionTitle" :rich-text="journalQuestionTitleRichText" fallback="尚未填写问题栏目" /></strong></div>
              <div><small>线上版本</small><strong>v{{ journalCurrentIssue?.publishedVersion || 0 }}</strong></div>
              <div><small>草稿版本</small><strong>v{{ editingIssueEditVersion || 1 }}</strong></div>
              <div><small>最近更新</small><strong>{{ displayDate(journalCurrentIssue?.updatedAt) }}</strong></div>
            </div>
            <div class="journal-overview-actions">
              <button type="button" @click="emit('navigate', 'journal-home')">首页策展</button>
              <button type="button" class="quiet" @click="emit('navigate', 'journal-story')">人物故事</button>
              <button type="button" class="quiet" @click="emit('navigate', 'journal-audio')">微声音</button>
              <button type="button" class="quiet" @click="emit('navigate', 'journal-discussion')">本期讨论</button>
              <button type="button" class="quiet" @click="emit('navigate', 'journal-archive')">往期策展</button>
            </div>
            <div class="journal-overview-release">
              <button type="button" class="quiet" :disabled="uploading || issueConflict || !issueDraftDirty" @click="emit('save')">{{ uploading ? '保存中…' : '保存整份草稿' }}</button>
              <button type="button" :disabled="uploading || issueConflict || issueDraftDirty" @click="emit('publish')">确认发布整期</button>
              <button type="button" class="quiet" :disabled="!editingIssueId" @click="emit('history')">查看发布历史</button>
              <small>发布后本期所有模块一起上线，并自动归档上一期线上期刊。有未保存修改时需先保存草稿。</small>
            </div>
          </section>
          <p v-if="issueSaveMessage" class="status-message" role="status">{{ issueSaveMessage }}</p><PublicationStatus :saved-at="issueSavedAt" :published-version="journalCurrentIssue?.publishedVersion" :can-view="Boolean(journalCurrentIssue?.publishedVersion)" @view="emit('preview')" />
          <p v-if="issueConflict" class="error" role="alert">{{ issueConflictResolved || '云端草稿已变化，请先载入最新版本核对后再保存。' }} <button type="button" class="quiet" :disabled="uploading" @click="emit('rebase')">载入最新版本</button></p>
          <ol v-if="issueHistory.length" class="issue-history"><li v-for="item in issueHistory" :key="item.version"><details><summary>v{{ item.version }} · {{ displayDate(item.publishedAt) }} · {{ item.publishedBy || '系统' }}</summary><pre>{{ JSON.stringify(item.snapshot, null, 2) }}</pre></details></li></ol>
        </template>
      </div>
    </div>
  </section>
</template>
