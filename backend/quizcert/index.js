// Quiz certificates: the Google Sheet posts each result here. Sending stays OFF until an admin switches it on.
import express from "express";
import fs from "node:fs";
import mongoose from "mongoose";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { sendMail } from "../utils/mailer.js";

const { Schema, model } = mongoose;
const Result = model("QuizCert", new Schema({
  email: { type: String, required: true, unique: true },
  name: String, score: Number,
  status: { type: String, default: "held" }, // held | sending | sent | failed | not passed
  error: String, sentAt: Date,
  answers: [{ _id: false, q: String, a: String }],
}, { timestamps: true }));
const Conf = model("QuizCertSetting", new Schema({ enabled: { type: Boolean, default: false }, passMark: { type: Number, default: 40 } }));
const getConf = async () => (await Conf.findOne()) || Conf.create({});

// Uses backend/quizcert/template.png as the design when present.
async function makePdf(name) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([842, 595]);
  const font = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const centre = (text, y, size) => page.drawText(text, { x: (842 - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color: rgb(0.2, 0.1, 0.3) });
  const template = new URL("./template.png", import.meta.url);
  if (fs.existsSync(template)) page.drawImage(await pdf.embedPng(fs.readFileSync(template)), { x: 0, y: 0, width: 842, height: 595 });
  else { centre("Certificate of Completion", 430, 36); centre("Tarot Mastery", 370, 24); }
  centre(name, 285, 34);
  centre(new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "long" }), 120, 16);
  return Buffer.from(await pdf.save());
}

const mailCertificate = async (email, name, subject = "Your Tarot Mastery Certificate") => {
  const ok = await sendMail({
    to: email, subject,
    text: `Dear ${name},\n\nCongratulations on passing the quiz. Your certificate is attached.`,
    attachments: [{ filename: "Tarot Mastery Certificate.pdf", content: await makePdf(name) }],
  });
  if (!ok) throw new Error("Email is not set up on the server");
};

async function send(id) {
  // Claim the row first so two requests can never send the same certificate.
  const r = await Result.findOneAndUpdate({ _id: id, status: { $in: ["held", "failed"] } }, { status: "sending" }, { new: true });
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
    // Keep the answers even when the status below does not change (already sent).
    if (old && answers.length) await Result.updateOne({ _id: old._id }, { answers });
    if (old && ["sent", "sending"].includes(old.status)) return res.json({ status: old.status });
    const conf = await getConf();
    const passed = score > conf.passMark;
    if (old && !passed && old.score > conf.passMark) return res.json({ status: old.status });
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
  res.json({ enabled: conf.enabled, passMark: conf.passMark, rows });
}));
// One certificate to one chosen person, for testing. Works while automatic sending is off and records nothing.
router.post("/test", wrap(async (req, res) => {
  const email = String(req.body.email || "").trim();
  const name = String(req.body.name || "").trim().slice(0, 80);
  if (!name || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) return res.status(400).json({ error: "Enter a name and one valid email" });
  const ok = await sendMail({
    to: email, subject: "TEST: Your Tarot Mastery Certificate",
    text: `Dear ${name},\n\nThis is a test certificate.`,
    attachments: [{ filename: "Tarot Mastery Certificate.pdf", content: await makePdf(name) }],
  });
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
