// India (IST) calendar-day helpers, independent of the server's time zone.
const IST_MS = 330 * 60000;

// 00:00 IST of the day that `date` falls on.
export function istDayStart(date) {
  const d = new Date(new Date(date).getTime() + IST_MS);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - IST_MS);
}

// True when `when` is earlier than the day the task is planned for.
export function isBeforeTaskDay(when, planned) {
  return new Date(when) < istDayStart(planned);
}
