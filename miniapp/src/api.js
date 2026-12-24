const API_URL = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');
const DEV_MAX_USER_ID = import.meta.env.VITE_DEV_MAX_USER_ID || '';

function getInitData() {
  // 1. MAX WebApp (если внедрён)
  const candidates = [
    window?.WebApp?.initData,
    window?.Telegram?.WebApp?.initData,
    window?.MAX?.WebApp?.initData,
    window?.MaxWebApp?.initData,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c;
  }

  // 2. MAX передаёт initData в hash: #WebAppData=<urlencoded initData>
  try {
    const hash = window.location.hash || '';
    const m = hash.match(/(?:^#|&)WebAppData=([^&]+)/);
    if (m && m[1]) {
      const decoded = decodeURIComponent(m[1]);
      if (decoded) return decoded;
    }
  } catch {}

  // 3. Фолбэк для локального теста: ?initData=...
  try {
    const sp = new URLSearchParams(window.location.search);
    return sp.get('initData') || '';
  } catch {
    return '';
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const initData = getInitData();
  const headers = { 'Content-Type': 'application/json' };
  if (initData) headers['x-max-init-data'] = initData;
  if (!initData && DEV_MAX_USER_ID) headers['x-dev-max-user-id'] = DEV_MAX_USER_ID;

  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function formatDateTime(value) {
  if (!value) return '';
  try {
    const d = new Date(value);
    return d.toLocaleString('ru-RU');
  } catch {
    return String(value);
  }
}
