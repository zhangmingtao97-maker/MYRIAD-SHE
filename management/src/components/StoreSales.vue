<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { responseMessage } from '../admin-api';

type Inventory = {
  productId: string; name: string; published: boolean; reserved: number; unitPriceCents: number | null;
  stockOnHand: number; enabled: boolean; version: number;
};
type Order = {
  id: string; orderNumber: string; productName: string; quantity: number; totalCents: number;
  status: 'pending_payment' | 'cancelled' | 'expired'; createdAt: string;
};
const props = defineProps<{ mode: 'inventory' | 'orders'; request: (path: string, init?: RequestInit) => Promise<Response> }>();
const statuses = { pending_payment: '待付款', cancelled: '已取消', expired: '已超时' };
const inventory = ref<Inventory[]>([]);
const checkoutEnabled = ref<boolean | null>(null);
const orders = ref<Order[]>([]);
const total = ref(0);
const offset = ref(0);
const pageSize = 20;
const filters = ref({ orderNumber: '', status: '' });
const applied = ref({ orderNumber: '', status: '' });
const editing = ref<Inventory | null>(null);
const price = ref('');
const stock = ref(0);
const enabled = ref(false);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const money = (cents: number) => '¥' + (cents / 100).toFixed(2);
const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });

async function load(nextOffset = offset.value, nextFilters = applied.value) {
  if (loading.value || busy.value) return;
  loading.value = true;
  error.value = '';
  try {
    if (props.mode === 'inventory') {
      const response = await props.request('/admin/store/inventory');
      if (!response.ok) throw new Error(await responseMessage(response, '库存读取失败'));
      const result = await response.json();
      inventory.value = result.items;
      checkoutEnabled.value = result.checkoutEnabled;
    } else {
      const query = new URLSearchParams({ limit: String(pageSize), offset: String(nextOffset), ...nextFilters });
      const response = await props.request('/admin/store/orders?' + query);
      if (!response.ok) throw new Error(await responseMessage(response, '订单读取失败'));
      const result = await response.json();
      orders.value = result.items;
      total.value = result.total;
      offset.value = result.offset;
      applied.value = { ...nextFilters };
    }
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '读取失败，请重试';
  } finally {
    loading.value = false;
  }
}

function edit(item: Inventory) {
  editing.value = item;
  price.value = item.unitPriceCents === null ? '' : (item.unitPriceCents / 100).toFixed(2);
  stock.value = item.stockOnHand;
  enabled.value = item.enabled;
  error.value = '';
  notice.value = '';
}

async function save() {
  const item = editing.value;
  if (!item || busy.value || loading.value) return;
  const entered = price.value.trim();
  const cents = Math.round(Number(entered) * 100);
  if (!/^\d+(?:\.\d{1,2})?$/.test(entered) || cents < 1 || cents > 10000000) {
    error.value = '请输入 0.01–100000 元的售价，最多两位小数';
    return;
  }
  if (!Number.isInteger(stock.value) || stock.value < 0 || stock.value > 1000000) {
    error.value = '库存须为 0–1000000 的整数';
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    const response = await props.request('/admin/store/inventory/' + encodeURIComponent(item.productId), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unitPriceCents: cents, stockOnHand: stock.value, enabled: enabled.value, version: item.version }),
    });
    if (!response.ok) throw new Error(await responseMessage(response, '库存保存失败'));
    const saved: Inventory = await response.json();
    inventory.value = inventory.value.map(row => row.productId === saved.productId ? saved : row);
    editing.value = null;
    notice.value = '售价和库存已保存。';
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '库存保存失败';
  } finally {
    busy.value = false;
  }
}

defineExpose({ reload: () => load() });
onMounted(() => { void load(); });
</script>

<template>
  <section :id="mode === 'inventory' ? 'store-inventory' : 'store-orders'" class="content-area">
    <div class="panel store-sales">
      <template v-if="mode === 'inventory'">
        <p class="muted">在「商品管理」发布资料后，可在此设置售价和实物库存。</p>
        <p v-if="checkoutEnabled === false" class="muted">小程序购买入口暂未开放，可以提前设置售价和库存。</p>
        <form v-if="editing" class="store-sale-form" :aria-busy="busy" @submit.prevent="save">
          <h2>编辑 {{ editing.name }}</h2>
          <label for="sale-price">售价（元）</label>
          <input id="sale-price" v-model="price" inputmode="decimal" maxlength="10" required :disabled="busy" />
          <label for="sale-stock">实物库存</label>
          <input id="sale-stock" v-model.number="stock" type="number" min="0" max="1000000" step="1" required :disabled="busy" />
          <label class="store-sale-toggle"><input v-model="enabled" type="checkbox" :disabled="busy" />允许购买</label>
          <div class="store-sale-actions">
            <button type="submit" :disabled="busy || loading">{{ busy ? '保存中…' : '保存售价和库存' }}</button>
            <button type="button" class="quiet" :disabled="busy" @click="editing = null">取消编辑</button>
          </div>
        </form>
        <p v-if="!loading && !inventory.length && !error">暂无已发布商品。</p>
        <ul v-if="inventory.length" class="store-sale-rows" aria-label="库存列表">
          <li v-for="item in inventory" :key="item.productId">
            <div><strong>{{ item.name }}</strong><p>{{ item.productId }} · {{ item.published ? '商品页展示' : '商品页隐藏' }}</p></div>
            <div><strong>{{ item.unitPriceCents === null ? '待设置售价' : money(item.unitPriceCents) }}</strong><p>{{ item.enabled ? '允许购买' : '关闭购买' }}</p></div>
            <div><strong>可售 {{ item.stockOnHand - item.reserved }} 件</strong><p>实物库存 {{ item.stockOnHand }} · 预占 {{ item.reserved }}</p></div>
            <button type="button" class="quiet" :disabled="busy || loading" :aria-label="'编辑库存 ' + item.name" @click="edit(item)">编辑</button>
          </li>
        </ul>
      </template>
      <template v-else>
        <form class="store-sale-filters" @submit.prevent="load(0, { ...filters })">
          <div><label for="sale-order-number">订单号</label><input id="sale-order-number" v-model.trim="filters.orderNumber" maxlength="28" /></div>
          <div><label for="sale-order-status">订单状态</label>
            <select id="sale-order-status" v-model="filters.status">
              <option value="">全部状态</option>
              <option v-for="(label, value) in statuses" :key="value" :value="value">{{ label }}</option>
            </select>
          </div>
          <button type="submit" class="quiet" :disabled="loading">查询订单</button>
        </form>
        <p v-if="!loading && !orders.length && !error">暂无符合条件的订单。</p>
        <ul v-if="orders.length" class="store-sale-rows" aria-label="订单列表">
          <li v-for="order in orders" :key="order.id">
            <div><strong>{{ order.productName }}</strong><p>{{ order.orderNumber }}</p></div>
            <div><strong>{{ money(order.totalCents) }}</strong><p>{{ order.quantity }} 件</p></div>
            <div><strong>{{ statuses[order.status] }}</strong><p>{{ date.format(new Date(order.createdAt)) }}</p></div>
          </li>
        </ul>
        <div v-if="total > pageSize || offset" class="store-sale-actions">
          <button type="button" class="quiet" :disabled="loading || offset === 0" @click="load(offset - pageSize)">上一页</button>
          <button type="button" class="quiet" :disabled="loading || offset + pageSize >= total" @click="load(offset + pageSize)">下一页</button>
        </div>
      </template>
      <p v-if="loading" role="status">正在读取…</p>
      <p v-if="notice" class="status-message" role="status">{{ notice }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<style scoped>
.store-sales, .store-sale-form { display: grid; gap: 14px; }
.store-sales :is(p, h2) { margin: 0; }
.store-sale-form { padding: 16px; border: 1px solid var(--line); border-radius: 8px; }
.store-sale-form > input { max-width: 320px; }
.store-sale-toggle, .store-sale-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.store-sale-filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.store-sale-filters > div { display: grid; flex: 1 1 220px; max-width: 320px; gap: 6px; min-width: 0; }
.store-sales :is(button, input:not([type=checkbox]), select) { min-height: 44px; }
.store-sale-rows { list-style: none; margin: 0; padding: 0; }
.store-sale-rows li { display: grid; grid-template-columns: minmax(0, 1.2fr) repeat(2, minmax(0, 1fr)) auto; gap: 12px; align-items: center; padding: 14px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
.store-sale-rows p { color: var(--muted); font-size: 13px; }
@media (max-width: 680px) { .store-sale-rows li { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
</style>
