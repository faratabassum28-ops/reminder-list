import express from "express";
import Holiday from "../models/Holiday.js";
import Settings, { getSettings } from "../models/Settings.js";
import { cached, cacheDel } from "../utils/cache.js";

const router = express.Router();

// GET current settings (schedule horizon, skip-Sundays, reminder hour/toggle)
router.get(
  "/",
  cached("settings:current", 300, () => getSettings())
);

// UPDATE settings (partial)
router.put("/", async (req, res) => {
  try {
    const settings = await getSettings();
    const allowed = ["scheduleHorizon", "skipSundays", "reminderHour", "remindersEnabled"];
    for (const key of allowed) {
      if (key in req.body) settings[key] = req.body[key];
    }
    await settings.save();
    await cacheDel("settings:current");
    res.json(settings);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Holidays — explicit non-working dates within the schedule horizon.
router.get(
  "/holidays",
  cached("settings:holidays", 300, () => Holiday.find().sort({ date: 1 }).lean())
);

router.post("/holidays", async (req, res) => {
  try {
    const holiday = await Holiday.create({ date: req.body.date, label: req.body.label || "" });
    await cacheDel("settings:holidays");
    res.status(201).json(holiday);
  } catch (err) {
    // Duplicate date (unique index) is the most common failure here.
    res.status(400).json({ error: err.code === 11000 ? "That date is already marked as a holiday" : err.message });
  }
});

// Several holidays in one go. Dates already marked (or repeated in the list) are skipped.
router.post("/holidays/bulk", async (req, res) => {
  try {
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ error: "Add at least one holiday" });
    if (items.length > 100) return res.status(400).json({ error: "Add up to 100 holidays at a time" });
    if (items.some((h) => !/^\d{4}-\d{2}-\d{2}$/.test(h?.date || "") || Number.isNaN(Date.parse(h.date)))) {
      return res.status(400).json({ error: "Every row needs a valid date" });
    }
    const existing = await Holiday.find({ date: { $in: items.map((h) => new Date(h.date)) } }).lean();
    const seen = new Set(existing.map((h) => h.date.toISOString().slice(0, 10)));
    const fresh = items.filter((h) => !seen.has(h.date) && seen.add(h.date));
    if (fresh.length) await Holiday.insertMany(fresh.map((h) => ({ date: h.date, label: h.label || "" })));
    await cacheDel("settings:holidays");
    res.status(201).json({ added: fresh.length, skipped: items.length - fresh.length });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete("/holidays/:id", async (req, res) => {
  const deleted = await Holiday.findByIdAndDelete(req.params.id);
  if (!deleted) return res.status(404).json({ error: "Holiday not found" });
  await cacheDel("settings:holidays");
  res.json({ ok: true });
});

export default router;
