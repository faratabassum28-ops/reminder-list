import { hasRole, isAdmin } from '../../flowUi.js';
import { isWholesale } from '../../brand.js';

// Where a person lands inside the Shopify desk: their first team's queue (Confirmation first, then Dispatch). Admins start at Confirm calls.
// The report pages (overview, funnel, orders, analysis) are in the sidebar now, not in the desk's tab bar.
// Wholesale has one desk page only: the Dispatch queue (admins and the packing team).
export const deskHome = (user) => {
  if (isWholesale()) return isAdmin(user) || hasRole(user, 'packing') ? '/orders/shopify-desk/dispatch' : '/orders';
  return isAdmin(user) || hasRole(user, 'confirmation') ? '/orders/shopify-desk/confirm' : hasRole(user, 'packing') ? '/orders/shopify-desk/dispatch' : '/orders';
};
