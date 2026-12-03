<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { responseMessage } from '../admin-api';

type InventoryItem = {
  productId: string;
  name: string;
  published: boolean;
  unitPriceCents: number | null;
  stockOnHand: number;
  reserved: number;
  enabled: boolean;
  version: number;
};
const props = defineProps<{ request: (path: string, init?: RequestInit) => Promise<Response> }>();
const items = ref<InventoryItem[]>([]);
const checkoutEnabled = ref<boolean | null>(null);
const loading = ref(false);
const loadError = ref('');
const notice = ref('');
const search = ref('');
const filter = ref('all');
const dialog = ref<HTMLDialogElement | null>(null);
const editing = ref<InventoryItem | null>(null);
const price = ref('');
const stock = ref<number | ''>(0);
const enabled = ref(false);
const saving = ref(false);
const saveError = ref('');
const conflict = ref(false);

const counts = new Intl.NumberFormat('zh-CN');
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const available = (item: InventoryItem) => item.stockOnHand - item.reserved;
const onHand = computed(() => items.value.reduce((sum, item) => sum + item.stockOnHand, 0));
const reserved = computed(() => items.value.reduce((sum, item) => sum + item.reserved, 0));
const filtered = computed(() => {
  const term = search.value.trim().toLowerCase();
  return items.value.filter(item => {
    if (!item.name.toLowerCase().includes(term) && !item.productId.toLowerCase().includes(term)) return false;
    switch (filter.value) {
      case 'unpriced': return item.unitPriceCents === null;
      case 'empty': return available(item) === 0;
      case 'paused': return !item.enabled;
      case 'hidden': return !item.published;
      default: return true;
    }
  });
});
const projected = computed(() => {
  const quantity = stock.value;
  const item = editing.value;
  if (!item || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < item.reserved || quantity > 1000000) return '—';
  return counts.format(quantity - item.reserved) + ' 件';
});

async function reload() {
  if (loading.value || saving.value) return;
  loading.value = true;
  loadError.value = '';
  notice.value = '';
  try {
    const response = await props.request('/admin/store/inventory');
    if (!response.ok) throw new Error(await responseMessage(response, '库存读取失败'));
    const result = await response.json();
    items.value = result.items;
    checkoutEnabled.value = result.checkoutEnabled;
  } catch (caught) {
    loadError.value = caught instanceof Error ? caught.message : '库存读取失败，请重试';
  } finally {
    loading.value = false;
  }
}

async function edit(item: InventoryItem) {
  editing.value = item;
  price.value = item.unitPriceCents === null ? '' : (item.unitPriceCents / 100).toFixed(2);
  stock.value = item.stockOnHand;
  enabled.value = item.enabled;
  saveError.value = '';
  conflict.value = false;
  notice.value = '';
  await nextTick();
  dialog.value?.showModal();
}

function closeEditor() {
  dialog.value?.close();
  editing.value = null;
}

async function save() {
  const item = editing.value;
  if (!item || saving.value || conflict.value) return;
  const entered = price.value.trim();
  const cents = Math.round(Number(entered) * 100);
  if (!/^\d+(?:\.\d{1,2})?$/.test(entered) || cents < 1 || cents > 10000000) {
    saveError.value = '请输入 0.01–100000 元的售价，最多两位小数。';
    return;
  }
  if (typeof stock.value !== 'number' || !Number.isInteger(stock.value) || stock.value < item.reserved || stock.value > 1000000) {
    saveError.value = `实物库存须为 ${item.reserved}–1000000 的整数。`;
    return;
  }
  saving.value = true;
  saveError.value = '';
  try {
    const response = await props.request('/admin/store/inventory/' + encodeURIComponent(item.productId), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unitPriceCents: cents, stockOnHand: stock.value, enabled: enabled.value, version: item.version }),
    });
    if (!response.ok) {
      conflict.value = response.status === 409;
      throw new Error(await responseMessage(response, '库存保存失败'));
    }
    const saved: InventoryItem = await response.json();
    items.value = items.value.map(row => row.productId === saved.productId ? saved : row);
    closeEditor();
    notice.value = '售价和库存已保存。';
  } catch (caught) {
    saveError.value = caught instanceof Error ? caught.message : '库存保存失败，请重试';
  } finally {
    saving.value = false;
  }
}
defineExpose({ reload });
onMounted(reload);
</script>

<template>
  <section id="store-inventory" class="content-area inventory">
    <header class="summary-head">
      <h2>库存概览</h2>
      <span v-if="checkoutEnabled !== null" class="checkout-state" :class="{ active: checkoutEnabled }">
        小程序购买入口{{ checkoutEnabled ? '已开放' : '暂未开放' }}
      </span>
    </header>
    <dl v-if="checkoutEnabled !== null" class="summary">
      <div class="available-total"><dt>可售库存</dt><dd>{{ counts.format(onHand - reserved) }} <small>件</small></dd></div>
      <div><dt>订单预占</dt><dd>{{ counts.format(reserved) }} <small>件</small></dd></div>
      <div><dt>实物库存</dt><dd>{{ counts.format(onHand) }} <small>件</small></dd></div>
    </dl>
    <p v-if="loadError" class="error" role="alert">{{ loadError }} <button type="button" class="quiet" @click="reload">重新读取</button></p>
    <div class="ledger">
      <div class="toolbar">
        <h2>商品明细 <small v-if="checkoutEnabled !== null">{{ filtered.length }} 款</small></h2>
        <div v-if="items.length" class="filters-row">
          <label class="lookup">
            <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>
            <input v-model="search" aria-label="搜索商品名称或编号" type="search" placeholder="搜索商品名称或编号" />
          </label>
          <select v-model="filter" aria-label="筛选商品">
            <option value="all">全部商品</option><option value="unpriced">待定价</option>
            <option value="empty">无可售库存</option><option value="paused">已关闭购买</option><option value="hidden">商品页隐藏</option>
          </select>
        </div>
      </div>
      <p v-if="loading" class="feedback" role="status">正在读取库存…</p>
      <p v-if="notice" class="feedback success" role="status">{{ notice }}</p>
      <table v-if="filtered.length" aria-label="商品售价与库存明细">
        <thead><tr><th>商品</th><th>成交价</th><th>可售</th><th>实物</th><th>预占</th><th>单品购买</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="item in filtered" :key="item.productId">
            <th scope="row" class="product"><b>{{ item.name }}</b><small>{{ item.productId }} · {{ item.published ? '已展示' : '已隐藏' }}</small></th>
            <td data-label="成交价" class="amount"><span :class="{ unpriced: item.unitPriceCents === null }">{{ item.unitPriceCents === null ? '待定价' : money.format(item.unitPriceCents / 100) }}</span></td>
            <td data-label="可售" class="qty primary-qty">{{ counts.format(available(item)) }}</td>
            <td data-label="实物" class="qty">{{ counts.format(item.stockOnHand) }}</td>
            <td data-label="预占" class="qty">{{ counts.format(item.reserved) }}</td>
            <td data-label="单品购买" class="permission"><span class="pill" :class="{ active: item.enabled }">{{ item.enabled ? '已允许' : '已关闭' }}</span></td>
            <td class="action"><button type="button" class="quiet" :disabled="loading" :aria-label="'编辑库存 ' + item.name" @click="edit(item)">编辑</button></td>
          </tr>
        </tbody>
      </table>
      <div v-else-if="!loading && !loadError" class="empty">
        <h3>{{ items.length ? '没有符合条件的商品' : '暂无已发布商品' }}</h3>
        <button v-if="items.length" type="button" class="quiet" @click="search = ''; filter = 'all'">清除筛选</button>
        <p v-else>在「商品管理」发布商品后，即可在此设置售价和库存。</p>
      </div>
    </div>
    <dialog ref="dialog" aria-labelledby="inventory-edit-title" @cancel.prevent="!saving && closeEditor()">
      <form v-if="editing" :aria-busy="saving" @submit.prevent="save">
        <header class="editor-head"><span>编辑售价与库存</span><h2 id="inventory-edit-title">{{ editing.name }}</h2><small>{{ editing.productId }}</small></header>
        <div class="editor-body">
          <div class="fields">
            <label for="sale-price">售价（元）<input id="sale-price" v-model="price" inputmode="decimal" maxlength="10" required autofocus :disabled="saving" /></label>
            <label for="sale-stock">实物库存<input id="sale-stock" v-model.number="stock" type="number" :min="editing.reserved" max="1000000" step="1" required :disabled="saving" aria-describedby="reserved-hint" /></label>
          </div>
          <div id="reserved-hint" class="estimate"><span>订单预占 <b>{{ counts.format(editing.reserved) }} 件</b></span><span>调整后可售 <b>{{ projected }}</b></span></div>
          <label class="purchase"><span>允许购买<small>{{ !checkoutEnabled ? '小程序购买入口开放后生效' : !editing.published ? '商品页展示后生效' : '控制此商品的小程序购买权限' }}</small></span><input v-model="enabled" type="checkbox" aria-label="允许购买" :disabled="saving" /></label>
          <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
        </div>
        <footer><button type="button" class="quiet" :disabled="saving" @click="closeEditor">取消编辑</button>
          <button v-if="conflict" type="button" @click="closeEditor(); reload()">返回并刷新库存</button>
          <button v-else type="submit" :disabled="saving">{{ saving ? '保存中…' : '保存售价和库存' }}</button>
        </footer>
      </form>
    </dialog>
  </section>
</template>

<style scoped>
.inventory { container-type: inline-size; min-width: 0; }
.inventory :is(h2, h3, dl, dd, p) { margin: 0; }
.summary-head, .toolbar, .filters-row, .purchase, footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.summary-head { flex-wrap: wrap; margin-bottom: 12px; }
.summary-head h2 { font: 600 15px/1.5 var(--admin-ui-font); }
.checkout-state, .pill { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12px; }
.checkout-state::before, .pill::before { content: ''; flex: none; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.active { color: var(--ok); }
.summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); overflow: hidden; border: 1px solid var(--line); border-radius: 8px; background: var(--surface-paper); }
.summary > div { padding: 20px 24px; }
.summary > div:last-child { border-left: 1px solid var(--line); }
.summary dt { color: var(--muted); font-size: 13px; }
.summary dd { margin-top: 8px; font: 500 clamp(24px, 4cqw, 40px)/1.2 var(--admin-ui-font); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.summary dd small { font-size: 12px; font-weight: 400; }
.summary .available-total { color: var(--surface); background: var(--brand-ochre); }
.available-total dt, .available-total dd small { color: var(--brand-rice); }
.ledger { margin-top: 24px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
.toolbar { flex-wrap: wrap; padding: 18px 22px; }
.toolbar h2 { display: flex; align-items: baseline; gap: 10px; font-size: 20px; }
.toolbar h2 small, .product small, .editor-head small, .purchase small { color: var(--muted); font: 400 12px/1.6 var(--admin-ui-font); }
.filters-row { flex-wrap: wrap; gap: 8px; }
.lookup { position: relative; min-width: 0; }
.lookup svg { width: 16px; height: 16px; position: absolute; left: 12px; top: 50%; transform: translateY(-50%); stroke: var(--muted); stroke-width: 1.7; fill: none; pointer-events: none; }
.inventory .lookup input { width: 212px; max-width: 100%; padding-left: 36px; }
.filters-row select { width: auto; min-width: 120px; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
td, th { padding: 16px 10px; text-align: right; }
thead { background: var(--surface-2); }
thead th { padding-block: 10px; font-weight: 500; color: var(--muted); font-size: 12px; white-space: nowrap; }
td:first-child, th:first-child { text-align: left; padding-left: 22px; }
td:last-child, th:last-child { padding-right: 22px; }
tbody tr + tr { border-top: 1px solid var(--line); }
.product { max-width: 36ch; overflow-wrap: anywhere; }
.product b, .product small { display: block; }
.product b { font-size: 15px; }
.product small { margin-top: 3px; }
.unpriced { color: var(--warn); font-size: 13px; }
.amount, .qty, .permission { white-space: nowrap; }
.primary-qty { font-weight: 700; color: var(--accent); }
.pill { background: var(--surface-2); border-radius: 20px; padding: 2px 9px; }
.pill.active { background: var(--ok-soft); }
.action button { padding-inline: 15px; }
.empty { padding: 32px 16px; text-align: center; border-top: 1px solid var(--line); }
.empty h3 { margin-bottom: 8px; }
.empty p, .feedback { font-size: 13px; color: var(--muted); }
.feedback { padding: 10px 22px; }
.success { background: var(--ok-soft); color: var(--ok); }
.inventory > .error { margin-top: 16px; }
dialog { width: min(460px, calc(100% - 32px)); max-height: calc(100dvh - 32px); padding: 0; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--surface); color: var(--ink); box-shadow: var(--shadow-2); overflow: auto; }
dialog::backdrop { background: rgb(40 28 22 / 46%); }
dialog form { margin: 0; gap: 0; }
.editor-head, .editor-body, footer { padding: 20px 24px; }
.editor-head { border-bottom: 1px solid var(--line); background: var(--surface-paper); overflow-wrap: anywhere; }
.editor-head > span { font-size: 12px; color: var(--muted); }
.editor-head h2 { margin: 6px 0 2px; font-size: 23px; }
.fields, .estimate { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.fields input { width: 100%; }
.estimate { margin: 14px 0 22px; padding: 12px; background: var(--surface-2); border-radius: 6px; color: var(--muted); font-size: 12px; }
.estimate b { display: block; color: var(--ink); font-size: 16px; }
.purchase { padding-top: 16px; border-top: 1px solid var(--line); color: var(--ink); cursor: pointer; }
.purchase small { display: block; margin-top: 2px; }
.purchase input { width: 20px; height: 20px; flex: none; }
.editor-body .error { margin-top: 12px; }
footer { justify-content: flex-end; padding-top: 14px; padding-bottom: 14px; border-top: 1px solid var(--line); }
@container (max-width: 740px) {
  .summary > div { padding: 14px clamp(8px, 2.5cqw, 18px); }
  .toolbar { padding: 16px; }
  .filters-row { flex: 1 1 100%; }
  .lookup { flex: 1 1 140px; }
  .inventory .lookup input { width: 100%; }
  table, tbody { display: block; }
  thead { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
  tbody tr { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; align-items: start; padding: 16px; border-top: 1px solid var(--line); }
  tbody :is(td, th), tbody :is(td, th):first-child, tbody :is(td, th):last-child { padding: 0; text-align: left; }
  .product { grid-area: 1 / 1 / 2 / 3; max-width: none; }
  .action { grid-area: 1 / 3; justify-self: end; }
  .amount { grid-area: 2 / 1 / 3 / 3; }
  .permission { grid-area: 2 / 3; }
  .qty { grid-row: 3; padding-top: 10px; border-top: 1px solid var(--line); }
  td[data-label]::before { content: attr(data-label); display: block; color: var(--muted); font-size: 12px; font-weight: 400; }
}
@media (max-width: 480px) {
  .editor-head, .editor-body, footer { padding-inline: 16px; }
}
</style>
