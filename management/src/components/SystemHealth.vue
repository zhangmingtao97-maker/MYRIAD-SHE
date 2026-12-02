<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { isSystemHealth, type SystemHealth } from '../api-shapes';

const props = defineProps<{
  apiBase: string;
  request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}>();

const checks = [
  { key: 'database', label: '数据库', detail: '检查数据库连接与查询' },
  { key: 'objectStorage', label: '对象存储', detail: '检查媒体存储的可用性' },
  { key: 'redis', label: 'Redis 缓存', detail: '缓存异常时，部分内容会直接从数据库读取' },
] as const;
const snapshot = ref<SystemHealth | null>(null);
const loading = ref(true);
const loadFailed = ref(false);
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium', timeStyle: 'medium', hour12: false,
});
const checkedAt = computed(() => snapshot.value ? timeFormat.format(new Date(snapshot.value.timestamp)) : '');
let pending: Promise<void> | undefined;
let mounted = true;

async function readHealth() {
  loading.value = true;
  try {
    const response = await props.request(`${props.apiBase}/health`, { cache: 'no-store' });
    const raw: unknown = await response.json().catch(() => null);
    if (!isSystemHealth(raw) || response.status !== (raw.status === 'ok' ? 200 : 503)) throw new Error('健康检查响应无效');
    if (mounted) {
      snapshot.value = raw;
      loadFailed.value = false;
    }
  } catch {
    if (mounted) loadFailed.value = true;
  } finally {
    if (mounted) loading.value = false;
  }
}

function reload() {
  pending ??= readHealth().finally(() => { pending = undefined; });
  return pending;
}

onMounted(reload);
onBeforeUnmount(() => { mounted = false; });
</script>

<template>
  <section id="system-health" class="content-area system-health" aria-label="系统运行状态" :aria-busy="loading">
    <header class="health-heading">
      <div role="status">
        <h2>{{ loading ? '正在检查服务' : loadFailed ? '当前状态无法确认' : snapshot?.status === 'ok' ? '依赖检查正常' : '部分依赖异常' }}</h2>
        <p v-if="snapshot">{{ loadFailed ? '上次检查' : '最近检查' }} <time :datetime="snapshot.timestamp">{{ checkedAt }}</time></p>
      </div>
      <button type="button" class="quiet" :disabled="loading" @click="reload">{{ loading ? '检查中…' : '重新检查' }}</button>
    </header>
    <p v-if="loadFailed" class="error" role="alert">
      {{ snapshot ? '暂时无法读取最新检查结果。下方显示上次结果。' : '暂时无法读取检查结果，请重试。' }}
    </p>
    <dl class="health-checks">
      <div v-for="check in checks" :key="check.key" class="panel health-check" :data-dependency="check.key">
        <dt>{{ check.label }}</dt>
        <dd class="health-result" :data-status="loadFailed ? 'unknown' : snapshot?.dependencies[check.key]">
          {{ snapshot ? (snapshot.dependencies[check.key] === 'ok' ? '正常' : '异常') : (loading ? '检查中' : '未确认') }}
        </dd>
        <dd class="health-detail">{{ check.detail }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.system-health { display: grid; gap: 20px; }
.health-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 20px; }
.health-heading h2 { margin: 0; font-size: 20px; }
.health-heading p { margin: 6px 0 0; color: var(--muted); font-size: 13px; }
.health-heading button { min-height: 44px; }
.health-checks { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 12px; margin: 0; }
.health-check { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: start; align-items: center; gap: 10px 16px; padding: 18px; }
.health-check dt { font-weight: 600; }
.health-check dd { margin: 0; }
.health-result { padding: 4px 10px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface-2); color: var(--ink-2); font-size: 13px; }
.health-result[data-status='ok'] { color: var(--ok); }
.health-result[data-status='error'] { color: var(--danger); }
.health-detail { grid-column: 1 / -1; color: var(--muted); font-size: 13px; line-height: 1.6; }
</style>
