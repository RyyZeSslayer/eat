const API = '/api/web-admin';
const TOKEN_KEY = 'qrst_admin_token';

let authRedirecting = false;

function getToken() { return localStorage.getItem(TOKEN_KEY); }
function clearToken() { localStorage.removeItem(TOKEN_KEY); }

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Не удалось подключиться к серверу');
  }

  if (res.status === 401) {
    clearToken();
    if (!authRedirecting) {
      authRedirecting = true;
      location.reload();
    }
    throw new Error('Сессия истекла. Войдите снова.');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.message || data.error || 'Ошибка ' + res.status;
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function formatPhone(phone) {
  if (!phone) return '—';
  const d = String(phone).replace(/\D/g, '');
  if (d.length === 10) {
    return `+7 (${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 8)}-${d.slice(8, 10)}`;
  }
  return phone;
}

export function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function formatDateShort(iso) {
  if (!iso) return '—';
  return dayjsFormat(iso, 'DD.MM.YYYY');
}

function dayjsFormat(iso, fmt) {
  const d = new Date(iso);
  const map = {
    DD: String(d.getDate()).padStart(2, '0'),
    MM: String(d.getMonth() + 1).padStart(2, '0'),
    YYYY: d.getFullYear(),
  };
  return fmt.replace(/DD|MM|YYYY/g, (t) => map[t]);
}

export function showBox(el, message) {
  el.textContent = message || '';
  el.style.display = message ? 'block' : 'none';
}

export function showToast(message, type = 'success') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const node = document.createElement('div');
  node.className = 'toast' + (type === 'error' ? ' toast-error' : '');
  node.textContent = message;
  root.appendChild(node);
  setTimeout(() => {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 220);
  }, 3200);
}
