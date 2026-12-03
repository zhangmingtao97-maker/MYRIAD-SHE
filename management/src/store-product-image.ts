const shopAssets = import.meta.glob<string>('../../miniprogram/assets/shop/*.{svg,png,jpg,jpeg,webp}', {
  eager: true,
  import: 'default',
  query: '?url',
});

export function storeProductImageUrl(image: string, mediaUrls: Readonly<Record<string, string>>) {
  if (image.startsWith('content/image/')) return mediaUrls[image] || '';
  if (image.startsWith('/assets/shop/')) return shopAssets['../../miniprogram' + image] || '';
  return /^https:\/\//i.test(image) ? image : '';
}
