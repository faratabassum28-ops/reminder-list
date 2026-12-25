// Should this sheet row be ignored because an admin deleted that lead?
// The exact row of a deleted registration (same Timestamp) is always ignored. When the whole number was deleted, so is every
// other row made before the deletion (and rows without a Timestamp). A NEW registration after the deletion comes in normally.
export function isDeletedRow(marks, rowTs) {
  if (!marks?.length) return false;
  return marks.some((m) =>
    (rowTs && m.ts && Math.abs(+rowTs - +m.ts) <= 1000) || (!!m.all && (!rowTs || +rowTs <= +m.at)));
}
