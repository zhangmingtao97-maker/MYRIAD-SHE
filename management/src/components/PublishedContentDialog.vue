<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { PublicHome } from '../api-shapes';
import { responseMessage } from '../admin-api';
import { readPublishedJournal } from '../journal-api';
import { journalHomeModules, journalIssueHeading } from '../../../miniprogram/utils/content';
import { normalizePracticeContentResponse } from '../practice-content-defaults';
import JournalHomePreview from './JournalHomePreview.vue';
import PracticePagePreview from './PracticePagePreview.vue';

const props = defineProps<{ kind: 'issue' | 'practice'; issueCode: string; apiBase: string; request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> }>();
const emit = defineEmits<{ close: [] }>();
type PracticeSnapshot = InstanceType<typeof PracticePagePreview>['$props']['content'];
const dialog = ref<HTMLDialogElement | null>(null);
const home = ref<PublicHome | null>(null);
const practice = ref<PracticeSnapshot | null>(null);
const loading = ref(true);
const error = ref('');
let generation = 0;
const modules = computed(() => journalHomeModules(home.value?.modules ?? []));
const imageUrls = computed(() => Object.fromEntries(modules.value.filter((module) => typeof module.imageUrl === 'string').map((module) => [module.id, String(module.imageUrl)])));
const heading = computed(() => {
  const snapshot = home.value;
  return snapshot?.issue ? journalIssueHeading(snapshot.modules?.find((module) => module.type === 'issueMeta' && module.enabled), snapshot.issue) : null;
});
async function load() {
  const operation = ++generation;
  loading.value = true; error.value = '';
  try {
    if (props.kind === 'issue') {
      const snapshot = await readPublishedJournal((path, init) => props.request(`${props.apiBase}${path}`, init), props.issueCode);
      if (operation === generation) home.value = snapshot;
      return;
    }
    const response = await props.request(`${props.apiBase}/content/practice`, { cache: 'no-store' });
    if (!response.ok) throw new Error(await responseMessage(response, '暂时无法读取线上内容'));
    const raw: unknown = await response.json();
    if (operation !== generation) return;
    if (!raw || typeof raw !== 'object' || !Array.isArray((raw as Record<string, unknown>).entries) || (raw as Record<string, unknown>).draft === true) throw new Error('无法确认实践页面线上内容');
    practice.value = normalizePracticeContentResponse(raw) as PracticeSnapshot;
  } catch (caught) { if (operation === generation) error.value = caught instanceof Error ? caught.message : '读取失败，请重试。'; }
  finally { if (operation === generation) loading.value = false; }
}
onMounted(() => { dialog.value?.showModal(); void load(); });
onBeforeUnmount(() => { generation += 1; dialog.value?.close(); });
</script>
<template>
  <dialog ref="dialog" class="publication-preview-dialog" aria-labelledby="published-preview-title" @cancel.prevent="emit('close')">
    <header><div><h2 id="published-preview-title">小程序线上内容</h2><p>以下内容直接读取已发布版本{{ home?.publishedVersion ? ` · v${home.publishedVersion}` : '' }}。</p></div><button type="button" class="quiet" autofocus @click="emit('close')">关闭</button></header>
    <p v-if="loading" role="status">正在读取线上内容…</p>
    <div v-else-if="error" role="alert"><p>{{ error }}</p><button type="button" @click="load">重新读取</button></div>
    <JournalHomePreview v-else-if="home?.issue && heading" :modules="modules" :image-urls="imageUrls" :background-image-url="home.issue.homeBackgroundUrl" active-key="" :issue-number="heading.number" :issue-number-rich-text="heading.numberRichText" :issue-edition="heading.month" :issue-edition-rich-text="heading.monthRichText" :issue-edition-suffix="heading.editionSuffix" :question-fallback="home.question" :question-fallback-rich-text="home.issue.questionRichText" :theme-fallback="home.issue.theme" :theme-fallback-rich-text="home.issue.themeRichText" />
    <PracticePagePreview v-else-if="practice" :content="practice" active-key="" />
  </dialog>
</template>
