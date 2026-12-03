<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { responseMessage } from '../admin-api';

const props = defineProps<{ request: (path: string, init?: RequestInit) => Promise<Response> }>();

type TextField = { key: string; label: string };
type Carrier = 'jd' | 'sf';
type CarrierSettings = {
  carrier: Carrier;
  enabled: boolean;
  fields: Record<string, string>;
  savedCredentials: string[];
  version: number;
};
type CarrierForm = {
  saved: CarrierSettings | null;
  enabled: boolean;
  fields: Record<string, string>;
  credentials: Record<string, string>;
  removed: string[];
  saving: boolean;
  message: string;
  error: string;
};

const apiPath = '/admin/store-carriers';
const apiFields: TextField[] = [
  { key: 'trackingMethod', label: '轨迹查询接口名称或代码' },
  { key: 'orderMethod', label: '下单接口名称或代码' },
];
const definitions: { id: Carrier; name: string; fields: TextField[]; credentials: TextField[] }[] = [
  {
    id: 'jd',
    name: '京东物流',
    fields: [
      { key: 'appKey', label: '应用 Key（AppKey）' },
      { key: 'customerCode', label: '客户／商家编码' },
      ...apiFields,
    ],
    credentials: [
      { key: 'appSecret', label: '应用密钥（AppSecret）' },
      { key: 'accessToken', label: '授权令牌（AccessToken）' },
    ],
  },
  {
    id: 'sf',
    name: '顺丰速运',
    fields: [{ key: 'partnerId', label: '顾客编码（PartnerID）' }, ...apiFields],
    credentials: [
      { key: 'checkword', label: '数字签名校验码（Checkword）' },
      { key: 'accessToken', label: 'OAuth2 访问令牌（AccessToken）' },
    ],
  },
];

const blankForm = (): CarrierForm => ({
  saved: null, enabled: false, fields: {}, credentials: {}, removed: [], saving: false, message: '', error: '',
});
const forms = reactive({ jd: blankForm(), sf: blankForm() });
const loading = ref(false);
const loadError = ref('');
const initialized = computed(() => Boolean(forms.jd.saved && forms.sf.saved));

function applySettings(item: CarrierSettings) {
  Object.assign(forms[item.carrier], {
    saved: item, enabled: item.enabled, fields: { ...(item.carrier === 'sf' ? { authMode: '' } : {}), ...item.fields },
    credentials: {}, removed: [],
  });
}

async function load(carrier?: Carrier) {
  if (loading.value) return;
  loading.value = true;
  loadError.value = '';
  try {
    const response = await props.request(apiPath);
    if (!response.ok) throw new Error(await responseMessage(response, '无法读取承运商配置'));
    const { items } = await response.json() as { items: CarrierSettings[] };
    if (!items.some(item => item.carrier === 'jd') || !items.some(item => item.carrier === 'sf')) {
      throw new Error('承运商配置缺失');
    }
    for (const item of items) {
      if (carrier && item.carrier !== carrier) continue;
      applySettings(item);
      forms[item.carrier].error = '';
      forms[item.carrier].message = '';
    }
  } catch (caught) {
    loadError.value = caught instanceof Error ? caught.message : '无法读取承运商配置';
  } finally {
    loading.value = false;
  }
}

function loadOnOpen(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open && !initialized.value) void load();
}

function toggleCredentialRemoval(form: CarrierForm, key: string) {
  if (form.removed.includes(key)) form.removed = form.removed.filter(item => item !== key);
  else {
    form.credentials[key] = '';
    form.removed.push(key);
  }
}

function changed(form: CarrierForm) {
  return Boolean(form.saved && (
    form.enabled !== form.saved.enabled
    || Object.entries(form.fields).some(([key, value]) => (form.saved?.fields[key] || '') !== value)
    || Object.values(form.credentials).some(value => value.trim())
    || form.removed.length
  ));
}

async function save(carrier: Carrier) {
  const form = forms[carrier];
  if (!form.saved || !changed(form) || form.saving || loading.value) return;
  form.saving = true;
  form.message = '';
  form.error = '';
  try {
    const credentials: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(form.credentials)) {
      if (value.trim()) credentials[key] = value.trim();
    }
    for (const key of form.removed) credentials[key] = null;
    const response = await props.request(apiPath + '/' + carrier, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: form.enabled, fields: form.fields, credentials, version: form.saved.version }),
    });
    if (!response.ok) throw new Error(await responseMessage(response, '无法保存承运商配置'));
    applySettings(await response.json() as CarrierSettings);
    form.message = '配置已保存。';
  } catch (caught) {
    form.error = caught instanceof Error ? caught.message : '无法保存承运商配置';
  } finally {
    form.saving = false;
  }
}
</script>

<template>
  <details class="carrier-settings panel" @toggle="loadOnOpen">
    <summary>接口配置</summary>
    <div class="carrier-settings-body">
      <p>可先留空，等商家资料齐全后统一填写。开关分别保存。自动查件和下单待接口联调。</p>
      <p v-if="loading" role="status">正在读取承运商配置…</p>
      <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
      <button v-if="loadError && !initialized" type="button" class="quiet" :disabled="loading" @click="load()">重新读取</button>
      <div v-if="initialized" class="carrier-cards">
        <form v-for="{ id, name, fields, credentials } in definitions" :key="id" class="carrier-card" :aria-label="name + '接口配置'" :aria-busy="forms[id].saving" @submit.prevent="save(id)">
          <fieldset :disabled="forms[id].saving || loading">
            <div class="carrier-heading">
              <h3>{{ name }}</h3>
              <label class="settings-switch-control">
                <span>{{ forms[id].enabled ? '开启' : '关闭' }}</span>
                <input v-model="forms[id].enabled" type="checkbox" role="switch" :aria-label="'启用' + name" />
              </label>
            </div>
            <label v-if="id === 'sf'" class="carrier-field">鉴权方式
              <select v-model="forms.sf.fields.authMode">
                <option value="">待配置</option>
                <option value="signature">数字签名</option>
                <option value="oauth2">OAuth2</option>
              </select>
            </label>
            <label v-for="field in fields" :key="field.key" class="carrier-field">{{ field.label }}
              <input v-model.trim="forms[id].fields[field.key]" autocomplete="off" maxlength="256" />
            </label>
            <div v-for="field in credentials" :key="field.key" class="carrier-field">
              <label :for="id + '-carrier-' + field.key">{{ field.label }}</label>
              <input :id="id + '-carrier-' + field.key" v-model="forms[id].credentials[field.key]" type="password" autocomplete="new-password" maxlength="4096" :disabled="forms[id].removed.includes(field.key)" :placeholder="forms[id].saved?.savedCredentials.includes(field.key) ? '已保存，留空可保留' : undefined" />
              <button v-if="forms[id].saved?.savedCredentials.includes(field.key)" type="button" class="quiet carrier-credential-remove" :aria-label="(forms[id].removed.includes(field.key) ? '撤销清除' : '清除') + field.label" @click="toggleCredentialRemoval(forms[id], field.key)">
                {{ forms[id].removed.includes(field.key) ? '撤销清除' : '清除已保存值' }}
              </button>
            </div>
            <p v-if="forms[id].error" class="error" role="alert">{{ forms[id].error }}</p>
            <p v-if="forms[id].message && !changed(forms[id])" class="status-message" role="status">{{ forms[id].message }}</p>
            <div class="carrier-actions">
              <button type="submit" :disabled="!changed(forms[id])">{{ forms[id].saving ? '保存中…' : '保存' + name + '配置' }}</button>
              <button v-if="forms[id].error" type="button" class="quiet" @click="load(id)">重新读取</button>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  </details>
</template>

<style scoped>
.carrier-settings summary { cursor: pointer; width: fit-content; padding: 6px 2px; font-weight: 600; }
.carrier-settings-body, .carrier-card fieldset { display: grid; gap: 14px; }
.carrier-settings-body { margin-top: 12px; }
.carrier-settings-body p, .carrier-heading h3 { margin: 0; }
.carrier-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 16px; }
.carrier-card { min-width: 0; padding: 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface-2); }
.carrier-card fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.carrier-heading, .carrier-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.carrier-heading { justify-content: space-between; }
.carrier-field { display: grid; min-width: 0; gap: 6px; }
.carrier-field :is(input, select), .carrier-card button { min-height: 44px; }
.carrier-credential-remove { justify-self: start; }
</style>
