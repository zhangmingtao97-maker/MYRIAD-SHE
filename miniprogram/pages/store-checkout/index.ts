import { ApiRequestError, apiErrorMessage, request } from '../../utils/request';
import { addressSummary, isAddressBook } from '../../utils/shipping-address';
import { isStoreOrder, isStoreQuote, storeMoney, StoreQuote } from '../../utils/store-checkout';

Page({
  data: {
    quantity: 1, addresses: [] as ReturnType<typeof addressSummary>[], addressIndex: 0,
    quote: null as StoreQuote | null, unitPrice: '', shipping: '', total: '',
    loading: true, quoting: false, submitting: false, error: '',
  },
  productId: '',
  addressVersion: 0,
  generation: 0,
  attempt: null as { signature: string; key: string } | null,
  onLoad(query: Record<string, string | undefined>) {
    this.productId = String(query.productId || '');
  },
  onShow() { void this.load(); },
  onUnload() { this.generation += 1; },
  async load() {
    const generation = ++this.generation;
    if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(this.productId)) {
      this.setData({ loading: false, error: '商品编号无效' });
      return;
    }
    const selected = this.data.addresses[this.data.addressIndex]?.id;
    this.setData({ loading: true, error: '' });
    try {
      const response = await request<unknown>('/me/addresses');
      if (this.generation !== generation) return;
      if (!isAddressBook(response)) throw new Error('收货地址格式无效');
      const addresses = response.items.map(addressSummary);
      const index = addresses.findIndex(item => item.id === selected);
      this.addressVersion = response.version;
      this.setData({ addresses, addressIndex: index >= 0 ? index : Math.max(0, addresses.findIndex(item => item.isDefault)) });
      await this.quote(this.data.quantity);
    } catch (error) {
      if (this.generation === generation) this.setData({ quote: null, error: apiErrorMessage(error, '结算信息读取失败') });
    } finally {
      if (this.generation === generation) this.setData({ loading: false });
    }
  },
  async quote(quantity: number) {
    const generation = this.generation;
    this.setData({ quoting: true, quote: null, error: '' });
    try {
      const quote = await request<unknown>('/me/store/quote', { method: 'POST', data: { productId: this.productId, quantity } });
      if (generation !== this.generation) return;
      if (!isStoreQuote(quote) || quote.quantity !== quantity || quote.productId !== this.productId) throw new Error('订单报价格式无效');
      this.setData({ quote, unitPrice: storeMoney(quote.unitPriceCents), shipping: storeMoney(quote.shippingFeeCents), total: storeMoney(quote.totalCents) });
    } catch (error) {
      if (generation === this.generation) this.setData({ error: apiErrorMessage(error, '无法获取报价') });
    } finally {
      if (generation === this.generation) this.setData({ quoting: false });
    }
  },
  changeQuantity(event: WechatMiniprogram.CustomEvent) {
    if (this.data.quoting || this.data.submitting || this.data.loading) return;
    const quantity = this.data.quantity + Number(event.currentTarget.dataset.delta);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return;
    this.setData({ quantity });
    void this.quote(quantity);
  },
  pickAddress(event: WechatMiniprogram.PickerChange) {
    const index = Number(event.detail.value);
    if (!this.data.submitting && this.data.addresses[index]) this.setData({ addressIndex: index });
  },
  editAddresses() { wx.navigateTo({ url: '/pages/addresses/index' }); },
  async submit() {
    const { quote, addresses, addressIndex, submitting, loading, quoting } = this.data;
    const address = addresses[addressIndex];
    if (!quote || !address || submitting || loading || quoting) return;
    const generation = this.generation;
    const input = { productId: quote.productId, quantity: quote.quantity, addressId: address.id,
      addressVersion: this.addressVersion, expectedTotalCents: quote.totalCents };
    const signature = JSON.stringify(input);
    if (this.attempt?.signature !== signature) {
      const entropy = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      this.attempt = { signature, key: Date.now().toString(36) + '-' + entropy.padEnd(16, '0') };
    }
    this.setData({ submitting: true, error: '' });
    try {
      const order = await request<unknown>('/me/store/orders', { method: 'POST', data: { ...input, requestKey: this.attempt.key } });
      if (generation !== this.generation) return;
      if (!isStoreOrder(order)) throw new Error('订单结果暂无法确认，可重试或到我的订单查看');
      wx.redirectTo({ url: '/pages/store-orders/index', fail: () => wx.showToast({ title: '订单已创建，请到我的订单查看', icon: 'none' }) });
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiRequestError && error.statusCode === 409) this.setData({ quote: null });
      this.setData({ error: apiErrorMessage(error, '订单提交失败，可重试或到我的订单查看') });
    } finally {
      if (generation === this.generation) this.setData({ submitting: false });
    }
  },
});
