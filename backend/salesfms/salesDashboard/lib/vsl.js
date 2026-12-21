// VSL leads: read straight from the Tarot Mastery MasterSheet (LeadMasterSheet tab), cached for 5 minutes.
import { fetchTab } from './sources.js';

const SHEET_ID = process.env.SD_VSL_SHEET_ID || '1bkWMhSekS4XAd4QCnanMXVJSSqhr5sQ495LMf54NY4c';
const TAB = process.env.SD_VSL_SHEET_TAB || 'LeadMasterSheet';
let cache = null;

const COLUMNS = {
  email: 'email', firstName: 'first name', lastName: 'last name', phone: 'phone', profession: 'profession',
  callSlot: 'call slot', state: 'state', source: 'ad source', campaign: 'campaign', adName: 'ad name',
  registered: 'registration date time', invest: 'willing to invest', start: 'when would you like to start',
};

// "26/11/2026 14:32:00" -> "202611261432" (sortable)
const sortKey = (v) => {
  const m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  return m ? m[3] + [m[2], m[1], m[4] || 0, m[5] || 0].map((n) => String(n).padStart(2, '0')).join('') : '';
};

export function toLeads(matrix) {
  const [head = [], ...rows] = matrix;
  const headers = head.map((h) => String(h).replace(/\s+/g, ' ').trim().toLowerCase());
  const at = Object.entries(COLUMNS).map(([key, name]) => [key, headers.findIndex((h) => h.includes(name))]);
  if (at.find(([k]) => k === 'email')[1] < 0) throw new Error(`No "Email" column in the ${TAB} tab.`);
  return rows
    .map((r) => Object.fromEntries(at.map(([k, i]) => [k, String(r[i] ?? '').trim()])))
    // blank rows and the funnel test entries
    .filter((l) => (l.email || l.phone) && !/@funnelstraffic\.com$|^test@/i.test(l.email))
    .sort((a, b) => sortKey(b.registered).localeCompare(sortKey(a.registered)));
}

export async function getVslLeads(fresh) {
  if (!fresh && cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.data;
  const data = { leads: toLeads(await fetchTab(SHEET_ID, TAB)) };
  cache = { at: Date.now(), data };
  return data;
}
