// "After 19:00 goes to the next day": one rule for every queue (Confirm, Pending, NDR ...). Pure functions, all times IST (24-hour clock).
// Working day = 09:30 - 19:00. An entry whose due time lands at or after CUTOFF (an order placed after 19:00 always does, so it is never overdue the next morning and never counts against the day it arrived) is not due that evening: it opens the next day at RESUME (09:30).
// Change the numbers here to move the cut-off or the morning start.
const { istParts, istToDate } = require('./istTime');

const CUTOFF_HOUR = 19; // 19:00
const RESUME_HOUR = 9; // 09:30 next day
const RESUME_MIN = 30;

// The first moment of the next IST day at the resume time.
function nextDayStart(date) {
  const p = istParts(date);
  return istToDate(p.y, p.m, p.d + 1, RESUME_HOUR, RESUME_MIN);
}

// A due time that falls at or after 19:00 (IST) moves to 09:30 the next day. Anything earlier is returned unchanged.
function deferAfterHours(date) {
  if (!date) return date;
  const d = new Date(date);
  return istParts(d).h >= CUTOFF_HOUR ? nextDayStart(d) : d;
}

module.exports = { CUTOFF_HOUR, RESUME_HOUR, RESUME_MIN, nextDayStart, deferAfterHours };
