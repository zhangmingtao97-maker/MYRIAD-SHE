<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { responseMessage } from '../admin-api';
import StoreCarrierSettings from './StoreCarrierSettings.vue';

const props = defineProps<{
  request: (path: string, init?: RequestInit) => Promise<Response>;
  canConfigureCarriers: boolean;
}>();
const carriers = {
  jd: { name: '京东物流', trackingUrl: 'https://www.jdl.com/orderSearch/' },
  sf: { name: '顺丰速运', trackingUrl: 'https://www.sf-express.com/chn/sc/waybill' },
};
const statuses = { registered: '已登记', in_transit: '运输中', delivered: '已签收', exception: '异常', cancelled: '已取消' };
type Carrier = keyof typeof carriers;
type Status = keyof typeof statuses;
type ShipmentFields = { carrier: Carrier; waybill: string; reference: string; status: Status };
type Shipment = ShipmentFields & { id: string; version: number; updatedAt: string };
type ShipmentPage = { items: Shipment[]; total: number; offset: number; limit: number };

const emptyForm = (): ShipmentFields => ({ carrier: 'jd', waybill: '', reference: '', status: 'registered' });
const form = ref(emptyForm());
const formOpen = ref(false);
const waybillInput = ref<HTMLInputElement | null>(null);
const editTarget = ref<Shipment | null>(null);
const records = ref<ShipmentPage>({ items: [], total: 0, offset: 0, limit: 20 });
const carrierFilter = ref<Carrier | ''>('');
const searchInput = ref('');
const filters = ref({ carrier: '', q: '' });
const notice = ref('');
const error = ref('');
const formError = ref('');
const loading = ref(false);
const saving = ref(false);
const requests = new AbortController();

async function loadPage(offset: number, selection = filters.value) {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    const query = new URLSearchParams({ offset: String(offset) });
    if (selection.carrier) query.set('carrier', selection.carrier);
    if (selection.q) query.set('q', selection.q);
    const response = await props.request('/admin/store-shipments?' + query, { signal: requests.signal });
    if (!response.ok) throw new Error(await responseMessage(response, '无法读取运单'));
    records.value = await response.json();
    filters.value = selection;
  } catch (caught) {
    if (!requests.signal.aborted) error.value = caught instanceof Error ? caught.message : '无法读取运单';
  } finally {
    loading.value = false;
  }
}

function reload() {
  return loadPage(records.value.offset);
}

function search() {
  notice.value = '';
  return loadPage(0, { carrier: carrierFilter.value, q: searchInput.value.trim() });
}

async function openForm(shipment?: Shipment) {
  editTarget.value = shipment ?? null;
  form.value = shipment
    ? { carrier: shipment.carrier, waybill: shipment.waybill, reference: shipment.reference, status: shipment.status }
    : emptyForm();
  formError.value = '';
  notice.value = '';
  formOpen.value = true;
  await nextTick();
  waybillInput.value?.focus();
}

async function save() {
  if (saving.value || loading.value) return;
  const editing = editTarget.value;
  const path = editing ? '/admin/store-shipments/' + encodeURIComponent(editing.id) : '/admin/store-shipments';
  saving.value = true;
  formError.value = '';
  try {
    const response = await props.request(path, {
      method: editing ? 'PATCH' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...form.value, version: editing?.version }),
      signal: requests.signal,
    });
    if (!response.ok) throw new Error(await responseMessage(response, '无法保存运单'));
    formOpen.value = false;
    notice.value = editing ? '运单已更新。' : '运单已登记。';
    if (editing) await reload();
    else {
      carrierFilter.value = '';
      searchInput.value = '';
      await loadPage(0, { carrier: '', q: '' });
    }
  } catch (caught) {
    if (!requests.signal.aborted) formError.value = caught instanceof Error ? caught.message : '无法保存运单';
  } finally {
    saving.value = false;
  }
}

async function copyWaybill(waybill: string) {
  try {
    await navigator.clipboard.writeText(waybill);
    notice.value = '运单号已复制。';
  } catch {
    notice.value = '无法复制，请手动选中运单号。';
  }
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

defineExpose({ reload });
onMounted(reload);
onBeforeUnmount(() => requests.abort());
</script>

<template>
  <section id="store-logistics" class="content-area logistics">
    <p>登记已有运单后，复制单号前往承运商官网查件。跟进状态由后台人员更新。</p>
    <StoreCarrierSettings v-if="canConfigureCarriers" :request="request" />
    <div class="panel">
      <div class="section-heading">
        <h2>运单记录</h2>
        <button v-if="!formOpen" type="button" @click="openForm()">登记运单</button>
      </div>

      <form v-if="formOpen" class="shipment-form" :aria-busy="saving" @submit.prevent="save">
        <h3>{{ editTarget ? '编辑运单' : '登记运单' }}</h3>
        <fieldset :disabled="saving">
          <div class="shipment-field">
            <label for="shipment-carrier">承运商</label>
            <select id="shipment-carrier" v-model="form.carrier">
              <option v-for="(carrier, key) in carriers" :key="key" :value="key">{{ carrier.name }}</option>
            </select>
          </div>
          <div class="shipment-field">
            <label for="shipment-waybill">运单号</label>
            <input id="shipment-waybill" ref="waybillInput" v-model.trim="form.waybill" autocomplete="off" required minlength="6" maxlength="40" />
          </div>
          <div class="shipment-field">
            <label for="shipment-reference">业务编号（选填）</label>
            <input id="shipment-reference" v-model.trim="form.reference" autocomplete="off" maxlength="64" placeholder="例如发货单编号" />
          </div>
          <div class="shipment-field">
            <label for="shipment-status">跟进状态</label>
            <select id="shipment-status" v-model="form.status">
              <option v-for="(label, key) in statuses" :key="key" :value="key">{{ label }}</option>
            </select>
          </div>
        </fieldset>
        <p v-if="formError" class="error" role="alert">{{ formError }}</p>
        <div class="shipment-actions">
          <button type="submit" :disabled="saving || loading">{{ saving ? '保存中…' : '保存运单' }}</button>
          <button type="button" class="quiet" :disabled="saving" @click="formOpen = false">取消</button>
        </div>
      </form>

      <form class="shipment-filters" @submit.prevent="search">
        <div class="shipment-field">
          <label for="shipment-carrier-filter">筛选承运商</label>
          <select id="shipment-carrier-filter" v-model="carrierFilter" :disabled="loading || saving">
            <option value="">全部承运商</option>
            <option v-for="(carrier, key) in carriers" :key="key" :value="key">{{ carrier.name }}</option>
          </select>
        </div>
        <div class="shipment-field">
          <label for="shipment-search">搜索运单</label>
          <input id="shipment-search" v-model="searchInput" type="search" maxlength="64" placeholder="运单号或业务编号" :disabled="loading || saving" />
        </div>
        <button type="submit" class="quiet" :disabled="loading || saving">查询</button>
      </form>

      <p v-if="notice" class="status-message" role="status">{{ notice }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="loading" role="status">正在读取运单…</p>
      <p v-else-if="!error && !records.items.length" class="shipment-empty">
        {{ filters.carrier || filters.q ? '没有符合筛选条件的运单。' : '还没有运单记录。' }}
      </p>
      <ul v-if="records.items.length" class="shipment-list" aria-label="运单记录">
        <li v-for="shipment in records.items" :key="shipment.id">
          <div>
            <strong>{{ shipment.waybill }}</strong>
            <p>{{ carriers[shipment.carrier].name }} · {{ statuses[shipment.status] }}</p>
          </div>
          <div class="shipment-details">
            <span v-if="shipment.reference">业务编号 {{ shipment.reference }}</span>
            <time :datetime="shipment.updatedAt">更新于 {{ dateFormat.format(new Date(shipment.updatedAt)) }}</time>
          </div>
          <div class="shipment-actions">
            <button type="button" class="quiet" :aria-label="'复制单号 ' + shipment.waybill" @click="copyWaybill(shipment.waybill)">复制单号</button>
            <a :href="carriers[shipment.carrier].trackingUrl" target="_blank" rel="noopener noreferrer" :aria-label="carriers[shipment.carrier].name + '官网查件（新窗口）'">官网查件</a>
            <button type="button" class="quiet" :disabled="saving" :aria-label="'编辑运单 ' + shipment.waybill" @click="openForm(shipment)">编辑</button>
          </div>
        </li>
      </ul>
      <div v-if="records.total || records.offset" class="shipment-pagination">
        <span>共 {{ records.total }} 条</span>
        <div v-if="records.offset || records.total > records.limit" class="shipment-actions">
          <button type="button" class="quiet" :disabled="loading || saving || records.offset === 0" @click="loadPage(records.offset - records.limit)">上一页</button>
          <button type="button" class="quiet" :disabled="loading || saving || records.offset + records.limit >= records.total" @click="loadPage(records.offset + records.limit)">下一页</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.logistics { display: grid; gap: 16px; }
.logistics .panel { display: grid; gap: 18px; }
.logistics .section-heading { margin: 0; }
.logistics h2, .logistics h3, .logistics p { margin: 0; }
.shipment-form {
  display: grid;
  gap: 14px;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: var(--r-md, 12px);
  background: var(--surface-2);
}
.shipment-form fieldset {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.shipment-filters { display: grid; grid-template-columns: minmax(128px, 180px) minmax(0, 320px) auto; align-items: end; justify-content: start; gap: 10px; }
.shipment-field { display: grid; min-width: 0; gap: 6px; }
.shipment-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.shipment-actions a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 6px; color: var(--accent-strong); font-size: 13px; text-underline-offset: .2em; }
.logistics :is(button, input, select) { min-height: 44px; }
.shipment-empty { padding: 22px 0; color: var(--muted); }
.shipment-list { list-style: none; margin: 0; padding: 0; }
.shipment-list li {
  display: grid;
  grid-template-columns: minmax(10em, 1fr) minmax(12em, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 14px 0;
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
.shipment-list p, .shipment-details, .shipment-pagination { font-size: 13px; color: var(--muted); }
.shipment-details { display: grid; gap: 4px; }
.shipment-pagination { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; border-top: 1px solid var(--line); padding-top: 10px; }
@media (max-width: 1020px) {
  .shipment-list li { grid-template-columns: 1fr 1fr; }
  .shipment-list .shipment-actions { grid-column: 1 / -1; }
}
@media (max-width: 560px) {
  .shipment-filters, .shipment-list li { grid-template-columns: 1fr; }
}
</style>
