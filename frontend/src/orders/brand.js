// Order Analytics holds separate workspaces, shown as tabs: "MySoulOrders" (everything that existed so far), "Atwaa Orders" (the same screens on
// their own, empty data and their own settings) and "Wholesale" (orders from the Wholesale sheet). The choice is remembered per browser.
export const BRANDS = [
  { id: 'mysoul', label: 'MySoulOrders', sub: 'Sheet analytics', path: 'orders' },
  { id: 'atwaa', label: 'Atwaa Orders', sub: 'Atwaa analytics', path: 'orders-atwaa' },
  // Wholesale: orders come from the Wholesale Google Sheet (not Shopify). Small sidebar: Overview, Shopify desk (Dispatch queue only), Customers.
  { id: 'wholesale', label: 'Wholesale', sub: 'Wholesale orders', path: 'orders-wholesale' },
];
const KEY = 'oa-brand';
let current = (() => { try { const v = localStorage.getItem(KEY); return BRANDS.some((b) => b.id === v) ? v : 'mysoul'; } catch (e) { return 'mysoul'; } })();

export const getBrandId = () => current;
export const isWholesale = () => current === 'wholesale';
export const getBrand = () => BRANDS.find((b) => b.id === current) || BRANDS[0];
export function setBrandId(id) {
  if (!BRANDS.some((b) => b.id === id)) return;
  current = id;
  try { localStorage.setItem(KEY, id); } catch (e) { /* private window: just not remembered */ }
}
// Remembered screen choices (date ranges, filters...) are kept per workspace. MySoulOrders keeps its old keys, so nothing it saved is lost.
export const scoped = (key) => (current === 'mysoul' ? key : `${key}:${current}`);
