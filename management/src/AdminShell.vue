<script setup lang="ts">
import { onMounted, ref, shallowRef, type Component } from 'vue';
import AdminLogin from './components/AdminLogin.vue';
import { maxAdminSessionSeconds, readAdminExpiry, readAdminToken } from './admin-session';

const hasSession = ref(Boolean(readAdminToken() && readAdminExpiry()));
const workspace = shallowRef<Component>();
const notice = ref('');
const workspaceFailed = ref(false);

async function loadWorkspace() {
  if (workspace.value) return;
  workspaceFailed.value = false;
  try {
    workspace.value = (await import('./App.vue')).default;
  } catch {
    workspaceFailed.value = true;
  }
}

function authenticated(session: { accessToken: string; expiresIn: number }) {
  const seconds = Math.min(Math.max(1, Math.floor(session.expiresIn)), maxAdminSessionSeconds);
  localStorage.setItem('myriad_she_admin_token', session.accessToken);
  localStorage.setItem('myriad_she_admin_expires_at', String(Date.now() + seconds * 1000));
  notice.value = '';
  hasSession.value = true;
  void loadWorkspace();
}

function signedOut(message = '') {
  localStorage.removeItem('myriad_she_admin_token');
  localStorage.removeItem('myriad_she_admin_expires_at');
  hasSession.value = false;
  notice.value = message;
}

function retryWorkspace() { window.location.reload(); }

onMounted(() => {
  if (!hasSession.value) {
    signedOut();
    return;
  }
  const url = new URL(window.location.href);
  if (url.searchParams.has('code')) {
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }
  void loadWorkspace();
});
</script>

<template>
  <AdminLogin v-if="!hasSession" :notice="notice" @authenticated="authenticated" />
  <component :is="workspace" v-else-if="workspace" @signed-out="signedOut" />
  <main v-else class="admin-workspace-loading">
    <template v-if="workspaceFailed">
      <p role="alert">暂时无法加载工作台，请检查网络后重试。</p>
      <button type="button" @click="retryWorkspace">重新加载</button>
    </template>
    <p v-else role="status">正在打开工作台…</p>
  </main>
</template>
