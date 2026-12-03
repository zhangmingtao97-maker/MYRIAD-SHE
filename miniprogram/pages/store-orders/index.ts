import { apiErrorMessage, request } from '../../utils/request';
import { isStoreOrder, isStoreOrderPage, storeMoney, StoreOrder } from '../../utils/store-checkout';

const statusLabels = { pending_payment: '待付款', cancelled: '已取消', expired: '已超时' };
function displayOrder(order: StoreOrder) {
  return { ...order, statusLabel: statusLabels[order.status], total: storeMoney(order.totalCents),
    createdText: new Date(Date.parse(order.createdAt) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') };
}

Page({
  data: { orders: [] as ReturnType<typeof displayOrder>[], hasMore: false, loading: false, loaded: false, cancelling: '', error: '' },
  generation: 0,
  nextOffset: 0,
  onShow() { void this.load(); },
  onHide() { this.generation += 1; this.setData({ loading: false, cancelling: '' }); },
  onUnload() { this.generation += 1; },
  async load(append = false) {
    if (this.data.loading || this.data.cancelling) return;
    const offset = append === true ? this.nextOffset : 0;
    const generation = this.generation;
    this.setData({ loading: true, error: '' });
    try {
      const page = await request<unknown>('/me/store/orders?limit=20&offset=' + offset);
      if (generation !== this.generation) return;
      if (!isStoreOrderPage(page) || page.offset !== offset) throw new Error('订单列表格式无效');
      const orders = page.items.map(displayOrder);
      const existing = offset === 0 ? [] : this.data.orders;
      const merged = new Map(existing.map(order => [order.id, order]));
      orders.forEach(order => merged.set(order.id, order));
      this.nextOffset = page.offset + page.items.length;
      this.setData({ orders: Array.from(merged.values()), hasMore: page.items.length > 0 && this.nextOffset < page.total, loaded: true });
    } catch (error) {
      if (generation === this.generation) this.setData({ error: apiErrorMessage(error, '订单读取失败') });
    } finally {
      if (generation === this.generation) this.setData({ loading: false });
    }
  },
  loadMore() { void this.load(true); },
  async cancel(event: WechatMiniprogram.CustomEvent) {
    const id = String(event.currentTarget.dataset.id || '');
    if (this.data.loading || this.data.cancelling || !this.data.orders.some(order => order.id === id && order.status === 'pending_payment')) return;
    const generation = this.generation;
    this.setData({ cancelling: id, error: '' });
    try {
      const confirmation = await wx.showModal({ title: '取消订单', content: '取消后会释放预占库存。' });
      if (!confirmation.confirm || generation !== this.generation) return;
      const order = await request<unknown>('/me/store/orders/' + id + '/cancel', { method: 'POST' });
      if (generation !== this.generation) return;
      if (!isStoreOrder(order) || order.id !== id) throw new Error('订单结果暂无法确认');
      this.setData({ orders: this.data.orders.map(item => item.id === id ? displayOrder(order) : item) });
    } catch (error) {
      if (generation === this.generation) this.setData({ error: apiErrorMessage(error, '取消订单失败') });
    } finally {
      if (generation === this.generation) this.setData({ cancelling: '' });
    }
  },
});
