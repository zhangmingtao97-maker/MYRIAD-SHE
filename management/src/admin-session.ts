import { createAdminFetch } from './admin-api';

export const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://192.168.1.32:61021/api';
const maxAdminTokenLength = 16_384;
export const maxAdminSessionSeconds = 30 * 24 * 60 * 60;
export function readAdminToken() {
  const value = localStorage.getItem('myriad_she_admin_token') || '';
  return value.length > 0 && value.length <= maxAdminTokenLength ? value : '';
}
export function readAdminExpiry() {
  const value = Number(localStorage.getItem('myriad_she_admin_expires_at') || 0);
  const now = Date.now();
  return Number.isSafeInteger(value) && value > now && value <= now + maxAdminSessionSeconds * 1000 ? value : 0;
}
export function positiveEnvNumber(value: unknown, fallback: number, maximum: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(Math.floor(parsed), maximum) : fallback;
}
const apiRequestTimeoutMs = positiveEnvNumber(import.meta.env.VITE_API_REQUEST_TIMEOUT_MS, 12_000, 120_000);
export const apiFetch = createAdminFetch(apiRequestTimeoutMs);
