// Razorpay "payment.captured" webhook -> one Slack message per payment.
// Public route: the X-Razorpay-Signature check is what proves the request is Razorpay's.
import express from "express";
import crypto from "node:crypto";

const router = express.Router();
const seen = new Set(); // payment ids already posted, so a re-delivery isn't posted twice (cleared on restart)

const validSignature = (raw, given, secret) => {
  if (!raw || !given) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(raw).digest("hex"));
  const got = Buffer.from(String(given));
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
};
const clean = (v) => String(v || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const slackText = (p) => {
  const amount = p.currency === "INR" ? `Rs.${p.amount / 100}` : `${p.currency} ${p.amount / 100}`;
  const email = /@razorpay\.com$/i.test(p.email || "") ? "" : p.email;
  return [
    `You received a new payment of ${amount} (${p.id})`, ".", "*Customer:*",
    `*Phone:* ${clean(p.contact) || "-"}`,
    ...(email ? [`*Email:* ${clean(email)}`] : []),
  ].join("\n");
};

router.post("/", async (req, res) => {
  const secret = process.env.RAZORPAY_SLACK_SECRET, url = process.env.RAZORPAY_SLACK_URL;
  if (!secret || !url) return res.status(503).json({ error: "Not set up on the server" });
  if (!validSignature(req.rawBody, req.get("x-razorpay-signature"), secret)) return res.status(401).json({ error: "Bad signature" });

  const p = req.body?.payload?.payment?.entity;
  if (req.body?.event !== "payment.captured" || !p?.id) return res.json({ ok: true, ignored: true });
  if (seen.has(p.id)) return res.json({ ok: true, duplicate: true });
  seen.add(p.id);

  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: slackText(p) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(`Slack replied ${r.status}`);
    res.json({ ok: true });
  } catch (e) {
    seen.delete(p.id); // a non-2xx answer makes Razorpay try again
    console.error("[razorpay-slack]", p.id, e.message);
    res.status(502).json({ error: "Could not post to Slack" });
  }
});

export default router;
