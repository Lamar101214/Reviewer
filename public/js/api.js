const VALID_TOAST_TYPES = new Set(['success', 'error', 'warning', 'info']);

export function showToast(message, type = 'info') {
  if (typeof document === 'undefined') return;
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }

  const safeType = VALID_TOAST_TYPES.has(type) ? type : 'info';
  const toast = document.createElement('div');
  toast.className = `toast toast-${safeType}`;
  toast.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
  toast.textContent = String(message ?? '');

  let dismissed = false;
  let timer = null;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    if (timer) clearTimeout(timer);
    toast.classList.add('toast-leaving');
    setTimeout(() => toast.remove(), 180);
  };

  toast.addEventListener('click', dismiss);
  container.appendChild(toast);
  timer = setTimeout(dismiss, 3500);
}

export async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || 'Request failed');
    err.status = res.status;
    err.code = data.error;

    if (res.status === 401 && typeof window !== 'undefined') {
      const urlPath = String(url || '').split('?')[0];
      const errText = String(data.error || data.message || '');
      const isExcluded401 =
        urlPath.startsWith('/api/auth/') ||
        urlPath === '/api/session' ||
        urlPath.endsWith('/unlock') ||
        (urlPath === '/api/extract' && !/authentication required|session expired/i.test(errText));

      if (!isExcluded401) {
        window.dispatchEvent(new CustomEvent('app:session-expired'));
      }
    }

    throw err;
  }
  return data;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
