<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import EditorialLoginLayout from './EditorialLoginLayout.vue';
import { isAdminLoginResult } from '../api-shapes';
import { responseMessage } from '../admin-api';
import { apiBase, apiFetch } from '../admin-session';

defineProps<{ notice: string }>();
const emit = defineEmits<{ authenticated: [session: { accessToken: string; expiresIn: number }] }>();
const error = ref('');
const loading = ref(false);
const username = ref('');
const password = ref('');
const loginPasswordVisible = ref(false);
const wecomQrVisible = ref(false);
const wecomLoading = ref(false);
const wecomError = ref('');
type WecomLoginConfig = {
  enabled: boolean;
  appid?: string;
  agentid?: string;
  redirectUri?: string;
  state?: string;
  expiresIn?: number;
  qrConnectUrl?: string;
};
type WecomLoginInstance = { destroyed?: () => void };
let wecomQrInstance: WecomLoginInstance | null = null;
let wecomSdkPromise: Promise<void> | null = null;
let qrAttempt = 0;

async function login() {
  loading.value = true;
  error.value = '';
  try {
    const response = await apiFetch(`${apiBase}/auth/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: username.value, password: password.value }),
    });
    if (response.status === 429) throw new Error(await responseMessage(response, '登录尝试过多，请稍后重试。'));
    if (!response.ok) throw new Error(await responseMessage(response, '登录失败，请检查管理后台账号配置'));
    const result = await response.json().catch(() => null);
    if (!isAdminLoginResult(result)) {
      throw new Error('管理后台登录服务返回无效数据');
    }
    password.value = '';
    loginPasswordVisible.value = false;
    emit('authenticated', result);
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '登录失败';
  } finally {
    loading.value = false;
  }
}

function loadWecomSdk() {
  if (window.WwLogin) return Promise.resolve();
  if (wecomSdkPromise) return wecomSdkPromise;
  const pending = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://wwcdn.weixin.qq.com/node/wework/wwopen/js/wwLogin-1.2.7.js';
    script.async = true;
    const finish = (message?: string) => {
      window.clearTimeout(timeout);
      script.onload = null;
      script.onerror = null;
      if (message) {
        script.remove();
        reject(new Error(message));
      } else resolve();
    };
    const timeout = window.setTimeout(() => finish('企业微信扫码组件加载超时，请重试。'), 12_000);
    script.onload = () => finish(window.WwLogin ? undefined : '企业微信扫码组件加载失败。');
    script.onerror = () => finish('企业微信扫码组件加载失败，请检查网络。');
    document.head.appendChild(script);
  });
  wecomSdkPromise = pending.catch((caught) => {
    wecomSdkPromise = null;
    throw caught;
  });
  return wecomSdkPromise;
}

function closeWecomLogin() {
  qrAttempt += 1;
  wecomQrInstance?.destroyed?.();
  wecomQrInstance = null;
  const container = document.getElementById('wecom-qr');
  if (container) container.innerHTML = '';
  wecomQrVisible.value = false;
  wecomLoading.value = false;
  wecomError.value = '';
}

async function openWecomLogin() {
  const attempt = ++qrAttempt;
  error.value = '';
  wecomError.value = '';
  wecomQrVisible.value = true;
  wecomLoading.value = true;
  await nextTick();
  try {
    const response = await apiFetch(`${apiBase}/auth/admin/wecom/config`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(await responseMessage(response, '企业微信扫码登录暂不可用'));
    const config = await response.json().catch(() => null) as WecomLoginConfig | null;
    if (!config || config.enabled !== true || !config.appid || !config.agentid
      || !config.redirectUri || !config.state) {
      throw new Error('企业微信扫码登录暂未启用，请使用账号密码登录。');
    }
    if (attempt !== qrAttempt) return;
    await loadWecomSdk();
    if (attempt !== qrAttempt) return;
    const container = document.getElementById('wecom-qr');
    const WwLogin = window.WwLogin;
    if (!container || !WwLogin) throw new Error('企业微信扫码组件初始化失败');
    wecomQrInstance?.destroyed?.();
    container.innerHTML = '';
    wecomQrInstance = new WwLogin({
      id: 'wecom-qr',
      appid: config.appid,
      agentid: config.agentid,
      redirect_uri: encodeURIComponent(config.redirectUri),
      state: config.state,
      is_mobile: /Android|iPhone|iPad|iPod/i.test(navigator.userAgent),
    });
  } catch (caught) {
    if (attempt !== qrAttempt) return;
    wecomError.value = caught instanceof Error ? caught.message : '企业微信扫码登录暂时不可用';
    wecomQrVisible.value = false;
    wecomQrInstance?.destroyed?.();
    wecomQrInstance = null;
  } finally {
    if (attempt === qrAttempt) wecomLoading.value = false;
  }
}

async function completeWecomLogin(code: string, state: string) {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    const response = await apiFetch(`${apiBase}/auth/admin/wecom/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, state }),
    });
    if (!response.ok) throw new Error(await responseMessage(response, '企业微信扫码登录失败，请重新扫码。'));
    const result = await response.json().catch(() => null);
    if (!isAdminLoginResult(result)) {
      throw new Error('企业微信登录服务返回无效数据');
    }
    emit('authenticated', result);
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '企业微信扫码登录失败';
  } finally {
    loading.value = false;
  }
}

function consumeWecomCallback() {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code) return;
  url.searchParams.delete('code');
  url.searchParams.delete('state');
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  if (!state) {
    error.value = '扫码登录参数不完整，请重新扫码。';
    return;
  }
  void completeWecomLogin(code, state);
}

onMounted(consumeWecomCallback);
onBeforeUnmount(closeWecomLogin);
</script>

<template>
  <div class="app-frame login-frame">
    <a class="skip-link" href="#dashboard-content">跳到主要内容</a>
    <main id="dashboard-content" class="shell login-shell">
    <EditorialLoginLayout :wecom-open="wecomQrVisible">
      <div v-if="wecomQrVisible" class="wecom-login">
        <div class="wecom-qr-frame">
          <div id="wecom-qr" class="wecom-qr"></div>
          <p v-if="wecomLoading" class="wecom-qr-loading" role="status">正在加载二维码…</p>
        </div>
        <p class="wecom-hint">请使用企业微信扫一扫</p>
        <p v-if="wecomError" class="error login-error" role="alert">{{ wecomError }}</p>
        <button type="button" class="wecom-back" @click="closeWecomLogin">返回账号登录</button>
      </div>
      <template v-else>
        <form @submit.prevent="login" :aria-busy="loading">
          <label>账号<input v-model="username" autocomplete="username" placeholder="请输入账号" :disabled="loading" required /></label>
          <label>密码<span class="editorial-password-field"><input v-model="password" :type="loginPasswordVisible ? 'text' : 'password'" autocomplete="current-password" placeholder="请输入密码" :disabled="loading" required /><button type="button" class="editorial-password-toggle" :aria-label="loginPasswordVisible ? '隐藏密码' : '显示密码'" :aria-pressed="loginPasswordVisible" @click="loginPasswordVisible = !loginPasswordVisible"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.5" /><path v-if="loginPasswordVisible" d="m4 4 16 16" /></svg></button></span></label>
          <button :disabled="loading" type="submit">{{ loading ? '登录中…' : '登录' }}<span class="editorial-submit-arrow" aria-hidden="true">↗</span></button>
        </form>
        <div class="login-divider"><span>或</span></div>
        <button type="button" class="wecom-login-button" :disabled="loading || wecomLoading" @click="openWecomLogin"><svg class="editorial-wecom-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10 12 4l9 6M5 10v10h14V10M9 20v-5h6v5M8 10h2m4 0h2" /></svg>企业微信扫码登录</button>
        <p v-if="wecomError" class="error login-error" role="alert">{{ wecomError }}</p>
      </template>
      <p v-if="error || notice" class="login-error" role="alert">{{ error || notice }}</p>
    </EditorialLoginLayout>

    </main>
  </div>
</template>
