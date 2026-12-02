<script setup lang="ts">
import type { ManagedIssue } from '../api-shapes';
import { journalIssueStatusLabel, type JournalIssueFields } from '../journal-presentation';
import EditorPageSwitch from './EditorPageSwitch.vue';
import PublicationStatus from './PublicationStatus.vue';
import RichTextView from './RichTextView.vue';

const journalPageView = defineModel<string>({ required: true });
defineProps<{
  issues: ManagedIssue[];
  issueForm: JournalIssueFields;
  editingIssueId: string;
  editingIssueEditVersion: number;
  journalPageOptions: { value: string; label: string }[];
  showJournalPreview: boolean;
  uploading: boolean;
  issueDraftDirty: boolean;
  issueConflict: boolean;
  issueSaveMessage: string;
  issueSavedAt: string;
  journalCurrentIssue: ManagedIssue | null;
}>();
const emit = defineEmits<{
  save: [];
  'focus-field': [event: FocusEvent];
  'select-issue': [event: Event];
  back: [];
  rebase: [];
  preview: [];
  publish: [];
}>();
</script>

<template>
  <section id="journal-module-workspace" class="content-area">
    <EditorPageSwitch v-if="editingIssueId && journalPageOptions.length" id="journal-page-switch" v-model="journalPageView" :options="journalPageOptions" panel-id="journal-page-panel" />
    <div id="journal-page-panel" class="journal-preview-layout" :class="{ 'has-preview': showJournalPreview }" :role="journalPageOptions.length ? 'tabpanel' : undefined" :aria-labelledby="journalPageOptions.length ? `journal-page-switch-${journalPageView}` : undefined">
      <aside v-if="showJournalPreview" class="journal-preview-rail" aria-label="小程序预览">
        <slot name="preview" />
      </aside>
      <form class="panel issue-editor-form journal-module-form" novalidate @submit.prevent="emit('save')" @focusin="emit('focus-field', $event)">
      <div class="journal-context">
        <div class="journal-context-copy">
          <p class="eyebrow">CURRENT ISSUE</p>
          <strong><RichTextView inline :text="issueForm.label" :rich-text="issueForm.labelRichText" fallback="未选择期刊" /><span v-if="issueForm.month || issueForm.monthRichText" class="journal-context-month"><RichTextView inline :text="issueForm.month" :rich-text="issueForm.monthRichText" /></span></strong>
          <div class="journal-context-meta">
            <span class="journal-status-pill" :class="'is-' + issueForm.status">{{ journalIssueStatusLabel(issueForm.status) }}</span>
            <small>{{ issueForm.code || '未设置期号' }}</small>
            <small>·</small>
            <small>草稿 v{{ editingIssueEditVersion || 1 }}</small>
          </div>
        </div>
        <label class="journal-context-select">切换期刊<select :value="editingIssueId" @change="emit('select-issue', $event)"><option value="" disabled>请选择期刊</option><option v-for="item in issues" :key="item.id" :value="item.id">{{ item.label }} · {{ item.month }} · {{ journalIssueStatusLabel(item.status) }}</option></select></label>
        <button type="button" class="quiet journal-section-back" @click="emit('back')">返回期刊列表</button>
      </div>
      <div v-if="!editingIssueId" class="journal-empty-state"><strong>还没有选择期刊</strong><p>从上方选择一份期刊，或先到「期刊列表」新建草稿，再回来编辑这个模块。</p><button type="button" @click="emit('back')">去期刊列表</button></div>
      <template v-else>
        <slot />
        <p v-if="issueConflict" class="error" role="alert">草稿已被其他管理员修改；本地内容已保留，请载入最新版本后核对。 <button type="button" class="quiet" :disabled="uploading" @click="emit('rebase')">载入最新版本</button></p>
        <p v-if="issueSaveMessage" class="status-message" role="status">{{ issueSaveMessage }}</p>
        <footer class="journal-savebar" :class="{ 'is-dirty': issueDraftDirty }">
          <div class="journal-savebar-copy"><strong>{{ uploading ? '正在处理，请稍候…' : issueDraftDirty ? '有未保存的修改' : '草稿已与云端同步' }}</strong><small>整份期刊草稿 · 保存会同时写入期号、首页、人物、声音、讨论与往期入口</small><PublicationStatus :saved-at="issueSavedAt" :published-version="journalCurrentIssue?.publishedVersion" :can-view="Boolean(journalCurrentIssue?.publishedVersion)" @view="emit('preview')" /><small>保存草稿后，需确认发布整期才会更新小程序。</small></div>
          <div class="form-actions"><button type="submit" :disabled="uploading || issueConflict">{{ uploading ? '保存中…' : '保存整份草稿' }}</button><button type="button" class="quiet" :disabled="uploading || issueConflict || issueDraftDirty" @click="emit('publish')">确认发布整期</button></div>
        </footer>
      </template>
      </form>
    </div>
  </section>
</template>
