/**
 * UD-QM Centralized API Client
 * Supports:
 * 1. Runtime override via localStorage ('udqm_api_base_url') for instant cloud linking
 * 2. Build-time VITE_API_BASE_URL or VITE_API_URL (Render backend URL on Vercel)
 * 3. Relative '/api' proxy in local development or full-stack same-origin deployments
 */

const CUSTOM_API_STORAGE_KEY = 'udqm_api_base_url';

// Clear any stale direct onrender.com override from localStorage so browsers always use
// the reliable same-origin /api proxy (Vercel rewrite -> Render, or Vite proxy -> localhost:5000).
try {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem(CUSTOM_API_STORAGE_KEY);
    if (saved && saved.includes('onrender.com')) {
      localStorage.removeItem(CUSTOM_API_STORAGE_KEY);
    }
  }
} catch (e) {}

export function getApiOrigin() {
  try {
    const stored = typeof window !== 'undefined' ? localStorage.getItem(CUSTOM_API_STORAGE_KEY) : '';
    if (stored && stored.trim()) {
      return stored.trim().replace(/\/+$/, '');
    }
  } catch (e) {}

  const envUrl = import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || '';
  if (envUrl && envUrl.trim()) {
    return envUrl.trim().replace(/\/+$/, '');
  }

  // Always prefer same-origin ('') so:
  // - Locally: Vite proxies /api and /uploads to http://localhost:5000
  // - On Vercel (udh-q.vercel.app): Vercel rewrites /api and /uploads server-side to Render,
  //   avoiding CORS issues and Indian ISP blocks on *.onrender.com domains!
  return '';
}

export function setCustomApiBaseUrl(url) {
  try {
    if (!url || !url.trim()) {
      localStorage.removeItem(CUSTOM_API_STORAGE_KEY);
    } else {
      let clean = url.trim().replace(/\/+$/, '');
      if (clean.endsWith('/api')) {
        clean = clean.slice(0, -4);
      }
      localStorage.setItem(CUSTOM_API_STORAGE_KEY, clean);
    }
  } catch (e) {}
}

export function getApiBase() {
  const origin = getApiOrigin();
  return origin ? `${origin}/api` : '/api';
}

// Keep static export for legacy imports; prefer getApiBase() / getApiUrl() for dynamic calls
export const API_BASE = getApiBase();

export function getApiUrl(endpoint = '') {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const base = getApiBase();
  return `${base}${cleanEndpoint}`;
}

export function getAbsoluteApiUrl(endpoint = '') {
  const origin = getApiOrigin() || (typeof window !== 'undefined' ? window.location.origin : '');
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${origin.replace(/\/+$/, '')}/api${cleanEndpoint}`;
}

export function getQuickDownloadUrl(type, identifier) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://udh-q.vercel.app';
  return `${origin.replace(/\/+$/, '')}/download/${type}/${identifier}`;
}

export function getUploadUrl(url) {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('blob:') || url.startsWith('data:')) {
    return url;
  }
  const baseUrl = getApiOrigin();
  const cleanPath = url.startsWith('/') ? url : `/${url}`;
  return `${baseUrl}${cleanPath}`;
}

export const CANONICAL_RENDER_URL = 'https://ud-qm-backend.onrender.com';

export function getDeviceId() {
  try {
    if (typeof window === 'undefined') return 'server';
    let id = sessionStorage.getItem('udqm_device_id');
    if (!id) {
      id = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem('udqm_device_id', id);
    }
    return id;
  } catch {
    return 'dev_browser';
  }
}

export function warmUpBackend() {
  if (typeof window === 'undefined') return;
  if (!window.location.hostname.includes('vercel.app')) return;
  try {
    fetch(`${CANONICAL_RENDER_URL}/api/health`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
  } catch (e) {}
}

export async function downloadStoredFileFromApi(endpoint, fallbackFilename = 'download') {
  const token = getStoredToken();
  const headers = { 'X-Device-Id': getDeviceId() };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(getApiUrl(endpoint), {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers
  });

  if (res.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('udqm:unauthorized', { detail: { code: 'SESSION_REVOKED_OR_EXPIRED' } }));
    throw new Error('Your session expired. Please sign in again.');
  }

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || `Failed to download file (HTTP ${res.status})`);
  }

  const blob = await res.blob();
  const filename = parseContentDispositionFilename(res.headers.get('content-disposition'), fallbackFilename);
  const objectUrl = window.URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      try {
        document.body.removeChild(link);
        window.URL.revokeObjectURL(objectUrl);
      } catch {}
    }, 10000);
  } catch (e) {
    window.URL.revokeObjectURL(objectUrl);
    throw e;
  }
  return filename;
}

if (typeof window !== 'undefined') {
  setTimeout(warmUpBackend, 100);
}

export function setStoredToken(token) {
  try {
    if (typeof window === 'undefined') return;
    if (token) {
      sessionStorage.setItem('udqm_token', token);
      localStorage.setItem('udqm_token', token);
    } else {
      sessionStorage.removeItem('udqm_token');
      localStorage.removeItem('udqm_token');
    }
  } catch (e) {}
}

export function getStoredToken() {
  try {
    return (typeof window !== 'undefined' && (sessionStorage.getItem('udqm_token') || localStorage.getItem('udqm_token'))) || '';
  } catch (e) {
    return '';
  }
}

export function parseContentDispositionFilename(headerVal, fallback) {
  if (!headerVal || typeof headerVal !== 'string') return fallback;
  const utfMatch = headerVal.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch && utfMatch[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim());
    } catch {}
  }
  const asciiMatch = headerVal.match(/filename="?([^";]+)"?/i);
  if (asciiMatch && asciiMatch[1]) return asciiMatch[1].trim();
  return fallback;
}

export async function fetchBinaryPdfBlob(endpointOrUrl, { retries = 2, timeoutMs = 45000 } = {}) {
  const targetUrl = endpointOrUrl.startsWith('http') || endpointOrUrl.startsWith('/download')
    ? endpointOrUrl
    : getApiUrl(endpointOrUrl);

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const token = getStoredToken();
      const headers = { Accept: 'application/pdf' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(targetUrl, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers,
        signal: controller.signal
      });
      clearTimeout(timer);

      if (res.status === 401 && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('udqm:unauthorized', { detail: { code: 'SESSION_REVOKED_OR_EXPIRED' } }));
        throw new Error('Your session expired or was revoked. Please sign in again.');
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok) {
        if (contentType.includes('application/json')) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || `PDF generation failed (HTTP ${res.status})`);
        }
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
          await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
          continue;
        }
        throw new Error(`Failed to generate PDF (HTTP ${res.status})`);
      }

      const blob = await res.blob();
      if (!blob || blob.size < 100) {
        throw new Error('Downloaded PDF file was empty or incomplete.');
      }

      const headerSlice = await blob.slice(0, 5).text();
      if (!contentType.includes('pdf') && !headerSlice.startsWith('%PDF-')) {
        throw new Error('Server returned an unexpected non-PDF response. Please retry.');
      }
      if (!headerSlice.startsWith('%PDF-')) {
        throw new Error('Generated PDF header check failed (%PDF- signature missing).');
      }

      const filename = parseContentDispositionFilename(res.headers.get('content-disposition'), null);
      const safeBlob = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
      return { blob: safeBlob, filename };
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries && !/session expired|unauthorized|empty|header/i.test(err.message || '')) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error('PDF download failed');
}

export function triggerBlobDownload(blob, filename = 'Quotation.pdf') {
  if (!blob || blob.size < 100) {
    throw new Error('Cannot download an empty or invalid PDF file.');
  }
  const safeBlob = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
  const objectUrl = window.URL.createObjectURL(safeBlob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // Keep object URL alive for 15s so mobile/Safari download managers complete cleanly
    setTimeout(() => {
      try {
        window.URL.revokeObjectURL(objectUrl);
      } catch {}
    }, 15000);
  }
  return { filename, sizeBytes: safeBlob.size };
}

export async function downloadPdfFromApi(endpointOrUrl, fallbackFilename = 'Quotation.pdf') {
  const { blob, filename } = await fetchBinaryPdfBlob(endpointOrUrl);
  const finalName = filename || fallbackFilename;
  return triggerBlobDownload(blob, finalName);
}

export async function checkBackendHealth(customOrigin = null) {
  const base = customOrigin
    ? `${customOrigin.trim().replace(/\/+$/, '').replace(/\/api$/, '')}/api`
    : getApiBase();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timer);

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (res.ok && data?.status === 'ok') {
        return { ok: true, data };
      }
    }
  } catch (err) {
    clearTimeout(timer);
  }

  // Fallback: If same-origin proxy is waking up, check Render directly
  try {
    const directRes = await fetch(`${CANONICAL_RENDER_URL}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    const directType = directRes.headers.get('content-type') || '';
    if (directType.includes('application/json')) {
      const data = await directRes.json().catch(() => null);
      if (directRes.ok && data?.status === 'ok') {
        return { ok: true, data, direct: true };
      }
    }
  } catch (e) {}

  return {
    ok: false,
    reason: 'WAKING_UP',
    message: 'Secure cloud server is starting up. Connecting automatically...'
  };
}

export async function request(endpoint, options = {}) {
  const maxRetries = options.retries !== undefined ? options.retries : 5;
  const timeoutMs = options.timeoutMs || 45000;
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      'X-Device-Id': getDeviceId(),
      ...options.headers
    };

    const token = getStoredToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    if (options.body instanceof FormData) {
      delete headers['Content-Type'];
      delete headers['content-type'];
    }

    // On retry attempts (if same-origin proxy returned cold-start status or HTML),
    // alternate with direct Render URL to bypass proxy timeouts
    let url;
    if (attempt > 0 && typeof window !== 'undefined' && window.location.hostname.includes('vercel.app')) {
      url = `${CANONICAL_RENDER_URL}/api${cleanEndpoint}`;
    } else {
      url = getApiUrl(endpoint);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    let networkError = null;

    try {
      response = await fetch(url, {
        cache: 'no-store',
        credentials: 'include',
        ...options,
        headers,
        signal: options.signal || controller.signal
      });
    } catch (err) {
      networkError = err;
    } finally {
      clearTimeout(timer);
    }

    // If fetch failed due to abort or network error, and we have retries left:
    if (networkError) {
      if (attempt < maxRetries) {
        const delays = [2000, 3000, 4000, 5000, 5000, 5000];
        await new Promise(r => setTimeout(r, delays[attempt] || 4000));
        continue;
      }
      throw new Error('UD-QM cloud server is starting up. Please click retry in a few moments.');
    }

    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');

    // If server returned cold-start status (502, 503, 504, 405) or HTML instead of JSON:
    const isColdStart = (
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504 ||
      response.status === 405 ||
      (!response.ok && !isJson) ||
      (response.ok && !isJson && !options.rawResponse)
    );

    if (isColdStart && attempt < maxRetries) {
      // Backend is waking up on Render, pause and retry seamlessly
      const delays = [2000, 3000, 4000, 5000, 5000, 5000];
      await new Promise(r => setTimeout(r, delays[attempt] || 4000));
      continue;
    }

    if (!response.ok) {
      if (response.status === 401 && !cleanEndpoint.startsWith('/auth/login') && !cleanEndpoint.startsWith('/auth/me') && typeof window !== 'undefined') {
        const errPayload = isJson ? await response.json().catch(() => ({})) : {};
        window.dispatchEvent(new CustomEvent('udqm:unauthorized', { detail: errPayload }));
        throw new Error(errPayload.error || 'Session expired or revoked. Please sign in again.');
      }
      if (isJson) {
        const errorData = await response.json().catch(() => ({}));
        const err = new Error(errorData.error || `Request failed with status ${response.status}`);
        err.status = response.status;
        err.code = errorData.code || null;
        err.latestRecord = errorData.latestRecord || null;
        err.latestDraft = errorData.latestDraft || null;
        err.latestVersion = errorData.latestVersion ?? null;
        err.data = errorData;
        throw err;
      }
      if (response.status === 502 || response.status === 503 || response.status === 504 || response.status === 405) {
        throw new Error('UD-QM cloud backend is finishing startup. Please retry in 10-15 seconds.');
      }
      throw new Error(`Server returned status ${response.status}. Please try again.`);
    }

    if (options.rawResponse) {
      return response;
    }

    if (!isJson) {
      throw new Error('UD-QM backend is finishing startup. Please retry in a few seconds.');
    }

    return response.json();
  }
}
