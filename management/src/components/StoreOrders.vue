<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { responseMessage } from '../admin-api';

type Order = {
  id: string; orderNumber: string; productName: string; quantity: number; totalCents: number;
  status: 'pending_payment' | 'cancelled' | 'expired'; createdAt: string;
};
const props = defineProps<{ request: (path: string, init?: RequestInit) => Promise<Response> }>();
const statuses = { pending_payment: '待付款', cancelled: '已取消', expired: '已超时' };
const orders = ref<Order[]>([]);
const total = ref(0);
const offset = ref(0);
const pageSize = 20;
const filters = ref({ orderNumber: '', status: '' });
const applied = ref({ orderNumber: '', status: '' });
const loading = ref(false);
const error = ref('');
const money = (cents: number) => '¥' + (cents / 100).toFixed(2);
const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });

async function load(nextOffset = offset.value, nextFilters = applied.value) {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    const query = new URLSearchParams({ limit: String(pageSize), offset: String(nextOffset), ...nextFilters });
    const response = await props.request('/admin/store/orders?' + query);
    if (!response.ok) throw new Error(await responseMessage(response, '订单读取失败'));
    const result = await response.json();
    orders.value = result.items;
    total.value = result.total;
    offset.value = result.offset;
    applied.value = { ...nextFilters };
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '读取失败，请重试';
  } finally {
    loading.value = false;
  }
}

defineExpose({ reload: () => load() });
onMounted(() => { void load(); });
</script>

<template>
  <section id="store-orders" class="content-area">
    <div class="panel store-sales">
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
      <p v-if="loading" role="status">正在读取…</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<style scoped>
.store-sales { display: grid; gap: 14px; }
.store-sales :is(p, h2) { margin: 0; }
.store-sale-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.store-sale-filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.store-sale-filters > div { display: grid; flex: 1 1 220px; max-width: 320px; gap: 6px; min-width: 0; }
.store-sales :is(button, input:not([type=checkbox]), select) { min-height: 44px; }
.store-sale-rows { list-style: none; margin: 0; padding: 0; }
.store-sale-rows li { display: grid; grid-template-columns: minmax(0, 1.2fr) repeat(2, minmax(0, 1fr)) auto; gap: 12px; align-items: center; padding: 14px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
.store-sale-rows p { color: var(--muted); font-size: 13px; }
@media (max-width: 680px) { .store-sale-rows li { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
</style>
