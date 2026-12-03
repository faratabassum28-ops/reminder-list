// Shiprocket's RTO risk for an order -> 'high' | 'low' | 'medium' | null. Pure: no network, no database.
// Shiprocket tags buyers "High RTO" or "Low RTO" in its panel. Its public API documentation does not name the field that carries the tag, so this reads
// every field of the order (and its shipment) whose NAME talks about RTO risk / score / prediction and whose VALUE says high, low or medium.
// diagnose() lists every RTO-looking field it finds, so a wrong guess can be corrected from the Settings "Look up an order" box instead of by guessing again.
const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
const NAME_RX = /(rto.*(risk|score|predict|level|tag|categ|class|flag|intell))|((risk|predict|score).*rto)|(^|_)(high|low)_?rto/i;
const NOISE_RX = /awb|charge|deliver|reason|status_|address|date|time|count|amount|weight|id$/i; // rto_charges, rto_awb, rto_delivered_date ... are not the risk tag

function levelOf(value) {
  if (value === true) return 'high';
  const t = clean(value).toLowerCase();
  if (!t) return null;
  if (/\bhigh\b|risky|\bh\b$/.test(t)) return 'high';
  if (/\blow\b|safe|\bl\b$/.test(t)) return 'low';
  if (/\bmed(ium)?\b|moderate/.test(t)) return 'medium';
  return null;
}

// every [path, value] whose name looks like an RTO risk field, looking two levels deep (order, order.shipments[], order.others ...)
function candidates(order) {
  const out = [];
  const walk = (obj, path, depth) => {
    if (!obj || typeof obj !== 'object' || depth > 2) return;
    if (Array.isArray(obj)) { obj.slice(0, 5).forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1)); return; }
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object') { walk(v, path ? `${path}.${k}` : k, depth + 1); continue; }
      if (NAME_RX.test(k) && !(NOISE_RX.test(k) && !/risk|score|predict|level|tag/i.test(k))) out.push([path ? `${path}.${k}` : k, v]);
      else if (/^(high|low)_?rto$/i.test(k)) out.push([path ? `${path}.${k}` : k, v]);
    }
  };
  walk(order, '', 0);
  return out;
}

// -> { level, label, field } | null. The first field that says high / low / medium wins; "high" beats the rest if fields disagree.
function rtoRiskOf(order) {
  let best = null;
  for (const [field, value] of candidates(order)) {
    let lv = levelOf(value);
    if (/(^|\.)low_?rto$/i.test(field) && value === true) lv = 'low';
    if (!lv) continue;
    if (!best || (lv === 'high' && best.level !== 'high')) best = { level: lv, label: clean(value) === 'true' ? '' : clean(value), field };
  }
  return best;
}

const diagnose = (order) => candidates(order).map(([field, value]) => ({ field, value: clean(value).slice(0, 40) }));

module.exports = { rtoRiskOf, levelOf, candidates, diagnose };
