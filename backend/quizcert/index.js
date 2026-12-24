// Quiz certificates: the Google Sheet posts each result here. Sending stays OFF until an admin switches it on.
import express from "express";
import fs from "node:fs";
import mongoose from "mongoose";
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { sendMail } from "../utils/mailer.js";

const { Schema, model } = mongoose;
const Result = model("QuizCert", new Schema({
  email: { type: String, required: true, unique: true },
  name: String, score: Number,
  status: { type: String, default: "held" }, // held | sending | sent | failed | not passed
  error: String, sentAt: Date,
  answers: [{ _id: false, q: String, a: String }],
}, { timestamps: true }));
const Conf = model("QuizCertSetting", new Schema({ enabled: { type: Boolean, default: false } }));
// A certificate needs at least 60% of the quiz total (100 marks unless QUIZ_TOTAL_MARKS says otherwise).
const PASS_MARK = (Number(process.env.QUIZ_TOTAL_MARKS) || 100) * 60 / 100;
const getConf = async () => (await Conf.findOne()) || Conf.create({});

// Layout copied from the approved "Mastery Certificate Design" PDF (A4 landscape, 842 x 595 pt).
// template.jpg is that design with the name and the date left blank; both are drawn on top as live text.
const asset = (f) => fs.readFileSync(new URL(`./${f}`, import.meta.url));
const ORANGE = rgb(0.9098, 0.4275, 0.1686); // #E86D2B, same as "Completion"
const NAME = { x: 278.9, y: 269.5, size: 31, maxWidth: 520 };
const DATE = { x: 548.7, y: 189.35, size: 22 }; // y = baseline of the printed sentence
const INK = rgb(30 / 255, 30 / 255, 30 / 255); // colour of the printed sentence

// "28 June, 2026" (Indian time), the way the design writes it.
const certDate = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month}, ${p.year}`;
};

// Fonts are embedded whole (subsetting this font drops letters in pdf-lib).
async function makePdf(name) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const page = pdf.addPage([842, 595]);
  page.drawImage(await pdf.embedJpg(asset("template.jpg")), { x: 0, y: 0, width: 842, height: 595 });
  const nameFont = await pdf.embedFont(asset("fonts/CormorantGaramond-SemiBold.ttf"), { subset: false });
  // lnum: full-height digits. This font's default digits are small and hang below the line.
  const dateFont = await pdf.embedFont(asset("fonts/CormorantGaramond-SemiBold.ttf"), { subset: false, features: { lnum: true } });
  const text = String(name || "").replace(/\s+/g, " ").trim();
  const fit = Math.min(1, NAME.maxWidth / nameFont.widthOfTextAtSize(text, NAME.size)); // long names shrink, never overflow
  page.drawText(text, { x: NAME.x, y: NAME.y, size: NAME.size * fit, font: nameFont, color: ORANGE });
  // One character at a time: pdf-lib records no width for the lining digits, so drawn as one string they spread apart.
  let x = DATE.x;
  for (const ch of certDate()) {
    page.drawText(ch, { x, y: DATE.y, size: DATE.size, font: dateFont, color: INK });
    x += dateFont.widthOfTextAtSize(ch, DATE.size);
  }
  return Buffer.from(await pdf.save());
}

const CERT_FROM_NAME = "Mehakleen - MySoulSchool";
const CERT_REPLY_TO = "support@mysoulschool.in";
const CERT_SUBJECT = "Tarot Mastery Certificate 🎉";
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const sendCertificate = async (email, name, { subject = CERT_SUBJECT, line = "Congratulations on passing the quiz. Your certificate is attached." } = {}) =>
  sendMail({
    to: email, subject, fromName: CERT_FROM_NAME, replyTo: CERT_REPLY_TO,
    text: `Dear ${name}!\n\n${line}`,
    html: `<div style="max-width:600px;margin:0 auto;text-align:center;font-family:Arial,Helvetica,sans-serif">
  <div style="padding:36px 16px;text-align:center;font-size:22px;color:#E86D2B"><b>mysoul</b>school</div>
  <div style="padding:24px 16px">
    <h2 style="margin:0 0 16px;font-size:22px">Dear ${escapeHtml(name)}!</h2>
    <p style="margin:0;font-size:16px;line-height:1.5">${line}</p>
  </div>
</div>`,
    attachments: [{ filename: "Tarot Mastery Certificate.pdf", content: await makePdf(name) }],
  });

const mailCertificate = async (email, name) => {
  if (!(await sendCertificate(email, name))) throw new Error("Email is not set up on the server");
};

async function send(id) {
  // Claim the row first so two requests can never send the same certificate.
  const r = await Result.findOneAndUpdate({ _id: id, status: { $in: ["held", "failed"] }, score: { $gte: PASS_MARK } }, { status: "sending" }, { new: true });
  if (!r) return;
  try {
    await mailCertificate(r.email, r.name);
    r.set({ status: "sent", sentAt: new Date(), error: "" });
  } catch (e) {
    r.set({ status: "failed", error: e.message });
  }
  await r.save();
}

// A copy of the response sheet, only for viewing. Saving rows here never sends any email.
const SheetRow = model("QuizSheetRow", new Schema({ row: { type: Number, unique: true }, headers: [String], values: [String] }));

export const publicRouter = express.Router();
publicRouter.post("/sheet", async (req, res) => {
  try {
    const secret = process.env.QUIZ_CERT_SECRET;
    const { headers, rows, replace } = req.body || {};
    if (!secret || req.body?.secret !== secret) return res.status(401).json({ error: "Wrong secret" });
    if (!Array.isArray(headers) || !Array.isArray(rows)) return res.status(400).json({ error: "Headers and rows are needed" });
    if (replace) await SheetRow.deleteMany({});
    if (rows.length) await SheetRow.bulkWrite(rows.map((r) => ({
      updateOne: { filter: { row: Number(r.row) }, update: { headers: headers.map(String), values: (r.values || []).map(String) }, upsert: true },
    })));
    res.json({ saved: rows.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
publicRouter.post("/", async (req, res) => {
  try {
    const secret = process.env.QUIZ_CERT_SECRET;
    if (!secret || req.body?.secret !== secret) return res.status(401).json({ error: "Wrong secret" });
    const email = String(req.body.email || "").trim().toLowerCase();
    const name = String(req.body.name || "").trim().slice(0, 80);
    const score = parseFloat(req.body.score);
    if (!email || !name || !Number.isFinite(score)) return res.status(400).json({ error: "Email, name and score are needed" });
    const answers = (Array.isArray(req.body.answers) ? req.body.answers : []).slice(0, 200)
      .map((x) => ({ q: String(x?.q || "").slice(0, 500), a: String(x?.a || "").slice(0, 2000) }));
    const old = await Result.findOne({ email });
    // Name correction (the sheet script's fixNames): change only the name. A certificate already sent goes back to "held"
    // so an admin can send it again. Nothing is ever sent by this request.
    if (req.body.fix === true) {
      if (!old || old.name === name || old.status === "sending") return res.json({ changed: false });
      await Result.updateOne({ _id: old._id }, { name, ...(old.status === "sent" ? { status: "held" } : {}) });
      return res.json({ changed: true });
    }
    // Keep the answers even when the status below does not change (already sent).
    if (old && answers.length) await Result.updateOne({ _id: old._id }, { answers });
    if (old && ["sent", "sending"].includes(old.status)) return res.json({ status: old.status });
    const conf = await getConf();
    const passed = score >= PASS_MARK;
    if (old && !passed && old.score >= PASS_MARK) return res.json({ status: old.status });
    const r = await Result.findOneAndUpdate({ email }, { name, score, answers, status: passed ? "held" : "not passed", error: "" }, { upsert: true, new: true });
    if (passed && conf.enabled) await send(r._id);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

export const router = express.Router();
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(400).json({ error: e.message }));
router.get("/", wrap(async (req, res) => {
  const [conf, rows] = await Promise.all([getConf(), Result.find().sort({ createdAt: -1 }).limit(500).lean()]);
  res.json({ enabled: conf.enabled, passMark: PASS_MARK, rows });
}));
// One certificate to one chosen person, for testing. Works while automatic sending is off and records nothing.
router.post("/test", wrap(async (req, res) => {
  const email = String(req.body.email || "").trim();
  const name = String(req.body.name || "").trim().slice(0, 80);
  if (!name || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) return res.status(400).json({ error: "Enter a name and one valid email" });
  const ok = await sendCertificate(email, name, { subject: `TEST: ${CERT_SUBJECT}`, line: "This is a test certificate." });
  if (!ok) return res.status(400).json({ error: "Email is not set up on the server" });
  res.json({ ok: true });
}));
router.get("/responses", wrap(async (req, res) => {
  const rows = await SheetRow.find().sort({ row: -1 }).limit(5000).lean();
  // Columns as in the newest saved row.
  const headers = rows[0]?.headers || [];
  res.json({ headers, rows: rows.map((r) => ({ row: r.row, values: r.values })) });
}));
router.put("/settings", wrap(async (req, res) => {
  const conf = await getConf();
  conf.enabled = req.body.enabled === true;
  await conf.save();
  res.json({ enabled: conf.enabled });
}));
router.post("/:id/send", wrap(async (req, res) => {
  if (!(await getConf()).enabled) return res.status(409).json({ error: "Turn sending on first" });
  await send(req.params.id);
  res.json({ ok: true });
}));
