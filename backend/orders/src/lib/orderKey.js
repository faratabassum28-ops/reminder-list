// Order numbers. Everything in this app keys an order by ONE whole number (the "1300" in "#1300").
// A partial-payment replacement order has the same number plus a suffix: "#1300-C" (a second one would be "#1300-C2").
// To keep one numeric key per order WITHOUT the replacement overwriting the original, the replacement gets
//   orderId = base + n * C_OFFSET     ("#1300-C" -> 10001300, "#1300-C2" -> 20001300)
// The real name is still what people see (ShopifyOrder.name) and what Shiprocket / Shipway know the order as (channelId()).
// Pure: no network, no database.
const C_OFFSET = 10000000;

// "#1300" | "MS-1300" | "#1300-C" | "#1300-c2"  ->  { base: 1300, n: 0|1|2.., orderId }
function parseName(name) {
  const s = String(name === undefined || name === null ? '' : name).trim();
  const c = s.match(/(\d+)\s*-\s*C(\d{0,2})\s*$/i);
  if (c) {
    const base = Number(c[1]); const n = c[2] === '' ? 1 : Number(c[2]);
    if (Number.isSafeInteger(base) && base > 0 && base < C_OFFSET && n >= 1) return { base, n, orderId: base + n * C_OFFSET };
  }
  const m = s.match(/(\d+)\s*\D*$/);
  if (!m) return null;
  const base = Number(m[1]);
  return Number.isSafeInteger(base) ? { base, n: 0, orderId: base } : null;
}

const baseOf = (orderId) => { const id = Number(orderId); return Number.isFinite(id) ? id % C_OFFSET : id; };
const replacementNo = (orderId) => { const id = Number(orderId); return Number.isFinite(id) ? Math.floor(id / C_OFFSET) : 0; };
const isReplacement = (orderId) => replacementNo(orderId) > 0;
const suffixOf = (orderId) => { const n = replacementNo(orderId); return n === 0 ? '' : n === 1 ? '-C' : `-C${n}`; };
// What the order is called in Shopify / Shiprocket / Shipway (without the #): "1300" or "1300-C".
// Anything that is not a whole order number (a string like "#1234", a provider id) is passed through untouched, minus the "#".
const channelId = (orderId) => {
  const id = Number(orderId);
  if (typeof orderId === 'boolean' || orderId === null || orderId === undefined || orderId === '' || !Number.isInteger(id) || id <= 0) return String(orderId === undefined || orderId === null ? '' : orderId).trim().replace(/^#/, '');
  return `${baseOf(id)}${suffixOf(id)}`;
};
const displayName = (orderId) => `#${channelId(orderId)}`;
// The number the replacement of `baseId` will get ("#1300-C").
const replacementIdFor = (baseId, n = 1) => Number(baseId) + n * C_OFFSET;
// A name coming back from Shiprocket / Shipway ("1300", "#1300", "1300-C") -> our key, or null when it is not an order of ours.
function fromChannel(v) {
  const s = String(v === undefined || v === null ? '' : v).trim().replace(/^#/, '');
  if (!/^\d+(\s*-\s*C\d{0,2})?$/i.test(s)) return null;
  const p = parseName(s);
  return p ? p.orderId : null;
}

module.exports = { C_OFFSET, parseName, baseOf, replacementNo, isReplacement, suffixOf, channelId, displayName, replacementIdFor, fromChannel };
