import { useEffect, useRef, useState } from 'react';

// Order Analytics lives inside the hub's own backend, under /api/orders, and uses the hub's own login token.
import { API_BASE } from '../api.js';
import { BRANDS, getBrand } from './brand.js';
// Which workspace (MySoulOrders or Atwaa Orders) the screens talk to: /api/orders or /api/orders-atwaa.
const base = () => `${API_BASE}/${getBrand().path}`;
export const getStaffToken = () => localStorage.getItem('authToken') || '';

function qs(params = {}) {
  const u = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') u.set(k, v); });
  const s = u.toString();
  return s ? `?${s}` : '';
}

async function authedFetch(url, init = {}) {
  try {
    return await fetch(url, { ...init, headers: { ...(init.headers || {}), ...authHeaders() } });
  } catch (e) {
    throw new Error(navigator.onLine === false ? "You're offline. Check your internet connection and try again." : "Can't reach the server right now. Please try again in a moment.");
  }
}

const authHeaders = () => {
  const h = {};
  const t = getStaffToken();
  if (t) h.Authorization = `Bearer ${t}`;
  return h;
};

async function request(method, path, { params, body, form, quiet401, brand } = {}) {
  const headers = {};
  let payload;
  if (form) payload = form;
  else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const root = brand ? `${API_BASE}/${(BRANDS.find((b) => b.id === brand) || BRANDS[0]).path}` : base();
  const res = await authedFetch(`${root}${path}${qs(params)}`, { method, headers, body: payload });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !quiet401) throw new Error('Your session ended. Sign in again.');
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, code: data.code });
  return data;
}

// Two screens asking for the same URL at the same moment (tab bar + sidebar badge + the page itself) share ONE network call.
const inflight = new Map();
const clone = (d) => { try { return structuredClone(d); } catch { return JSON.parse(JSON.stringify(d)); } };
function dedupedGet(path, params) {
  const key = `${getBrand().id}|${path}${qs(params)}`;
  let p = inflight.get(key);
  if (!p) {
    p = request('GET', path, { params });
    inflight.set(key, p);
    const done = () => inflight.delete(key);
    p.then(done, done);
  }
  return p.then(clone);
}

export const api = {
  get: dedupedGet,
  post: (path, body, opts) => request('POST', path, { body, ...opts }),
  put: (path, body) => request('PUT', path, { body }),
  patch: (path, body) => request('PATCH', path, { body }),
  upload: (path, form) => request('POST', path, { form }),
  async download(path, params, filename) {
    const res = await authedFetch(`${base()}${path}${qs(params)}`);
    if (!res.ok) throw new Error('Export failed');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  },
};

// Reads one named workspace, whichever tab is open (the Compare tab needs MySoulOrders and Atwaa Orders at the same time).
export const fetchFor = (brand, path, params) => request('GET', path, { params, brand });

// Proof photos need the sign-in header, so an <img src> cannot load them directly: fetch, keep as an object URL, reuse.
const blobCache = new Map(); // keyed per workspace, so a photo id in one can never show another's photo
const ck = (k) => `${getBrand().id}:${k}`;
export async function proofUrl(id) {
  const k = ck(id);
  if (blobCache.has(k)) return blobCache.get(k);
  const res = await authedFetch(`${base()}/flow/proofs/${id}`);
  if (!res.ok) throw new Error('Could not load this photo');
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(k, url);
  return url;
}

// Last answer for every screen, kept for the whole session. Switching tabs shows it at once and refreshes it quietly in the
// background (stale-while-revalidate), instead of an empty "Loading…" page every time. Keyed per workspace.
const swr = new Map();
const swrKey = (path, params) => `${getBrand().id}|${path}|${JSON.stringify(params || {})}`;
const swrGet = (path, params) => swr.get(swrKey(path, params));
function swrPut(path, params, data) { const k = swrKey(path, params); swr.delete(k); swr.set(k, data); if (swr.size > 150) swr.delete(swr.keys().next().value); }

// Fetch on mount and whenever path/params change. Ignores out-of-order responses.
export function useApi(path, params, enabled = true) {
  const [state, setState] = useState(() => { const c = enabled ? swrGet(path, params) : undefined; return c ? { data: c, error: null, loading: false } : { data: null, error: null, loading: true }; });
  const key = JSON.stringify([path, params, enabled]);
  const [tick, setTick] = useState(0);
  // When the server reports newly synced data, quietly refetch in the background (no "Loading…" flash).
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const on = () => api.get(path, params).then((data) => { swrPut(path, params, data); if (live) setState({ data, error: null, loading: false }); }, () => {});
    window.addEventListener('data-updated', on);
    return () => { live = false; window.removeEventListener('data-updated', on); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const inflight = useRef(false); const pending = useRef(false); const seq = useRef(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const id = ++seq.current; inflight.current = true; pending.current = false;
    const cached = swrGet(path, params); // show the last answer right away; the fresh one replaces it when it arrives
    setState((s) => (cached ? { data: cached, error: null, loading: false } : { ...s, loading: true, error: null }));
    // a request that is still running is never thrown away by a refresh: the refresh waits for it and runs once it has finished
    const finish = () => { if (id !== seq.current) return; inflight.current = false; if (live && pending.current) { pending.current = false; setTick((t) => t + 1); } };
    api.get(path, params).then(
      (data) => { swrPut(path, params, data); if (live) setState({ data, error: null, loading: false }); finish(); },
      (error) => { if (live) setState({ data: null, error: error.message, loading: false }); finish(); }
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  return { ...state, reload: () => { if (inflight.current) pending.current = true; else setTick((t) => t + 1); } };
}

// Payment screenshots of the Shopify Desk need the sign-in header too.
export async function deskProofUrl(id) { // dispatch queue photos: package + manifest
  const k = ck(`proof:${id}`);
  if (blobCache.has(k)) return blobCache.get(k);
  const res = await authedFetch(`${base()}/desk/proofs/${id}`);
  if (!res.ok) throw new Error('Could not load this photo');
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(k, url);
  return url;
}

export async function deskShotUrl(id) {
  const k = ck(`desk:${id}`);
  if (blobCache.has(k)) return blobCache.get(k);
  const res = await authedFetch(`${base()}/desk/shots/${id}`);
  if (!res.ok) throw new Error('Could not load this screenshot');
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(k, url);
  return url;
}
