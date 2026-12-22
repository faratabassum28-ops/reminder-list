// Monthly salary export (spec: "Monthly salary export"). One .xlsx, two sheets:
//   1. "Salary": one row per person, attendance totals filled in, an empty yellow "Monthly Salary (₹)" column the Admin types into, and
//      formulas for the rest (so Final Salary and the month's total fill themselves in, in Excel and in Google Sheets).
//   2. "Attendance Grid": the month exactly as the Coordinator sees it (names × days with codes), to check any number on sheet 1.
import ExcelJS from "exceljs";
import * as R from "./rules.js";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const exportFileName = (ym) => `Salary_${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]}_${ym.slice(0, 4)}.xlsx`;

// Short codes on sheet 2 (the grid's own codes; derived cells get WO / CH / HH, "–" before joining and after exit).
export function gridCode(c) {
  if (c.code === "NA") return "–";
  if (c.code === "SL") return c.part === "first" ? "SL-M" : c.part === "second" ? "SL-E" : "SL"; // Morning / Evening slot
  if (c.code === "LC" || c.code === "LE") return c.part === "first" ? `${c.code}½1` : c.part === "second" ? `${c.code}½2` : c.code;
  return c.code;
}

const FILL = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const THIN = { style: "thin", color: { argb: "FFD0D5DD" } };
const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN };

// rows: [{ profile, timeline, cells, summary }] sorted as they should appear.  salaries (tests only): Map(profileId -> number).
export async function buildSalaryWorkbook({ month, rows, salaries = null }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "MySoul Attendance";
  wb.created = new Date();
  const ws = wb.addWorksheet("Salary", { views: [{ state: "frozen", ySplit: 1, xSplit: 2 }] });

  ws.columns = R.SALARY_COLUMNS.map(([letter, header]) => ({
    header, key: letter,
    width: letter === "B" ? 24 : letter === "C" || letter === "E" ? 20 : letter === "D" ? 16 : letter === "A" ? 6 : letter === "W" ? 16 : letter === "X" || letter === "Y" ? 15 : 12,
  }));
  const head = ws.getRow(1);
  head.height = 46;
  head.eachCell((c) => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = FILL("FF2F3A56");
    c.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
    c.border = BORDER;
  });
  ws.getCell("W1").fill = FILL("FFB7791F");

  rows.forEach((r, i) => {
    const n = i + 2;
    const s = r.summary;
    const f = R.salaryFormulas(n);
    const salary = salaries?.get(String(r.profile._id));
    const row = ws.getRow(n);
    row.values = {
      A: i + 1, B: r.profile.name, C: r.profile.department || "", D: r.profile.employmentType, E: r.timeline?.name || "",
      F: s.F, G: s.G, H: s.H, I: s.I, J: s.J, K: s.K, L: s.L, M: s.M, N: s.N, O: s.O, P: s.P, Q: s.Q, R: s.R,
      S: { formula: f.S }, T: s.T, U: { formula: f.U }, V: { formula: f.V },
      W: salary === undefined ? null : salary,
      X: { formula: f.X }, Y: { formula: f.Y }, Z: s.CO,
    };
    row.eachCell({ includeEmpty: true }, (c, col) => {
      c.border = BORDER;
      c.protection = { locked: true };
      if ((col >= 6 && col <= 22) || col === 26) c.alignment = { horizontal: "center" };
    });
    const w = ws.getCell(`W${n}`);
    w.fill = FILL("FFFFF176"); // yellow: the only place to type
    w.protection = { locked: false };
    w.numFmt = "#,##0";
    w.dataValidation = { type: "decimal", operator: "greaterThanOrEqual", formulae: [0], allowBlank: true, showErrorMessage: true, errorTitle: "Monthly salary", error: "Type the monthly salary as a number, for example 27000." };
    ws.getCell(`X${n}`).numFmt = "#,##0.00";
    ws.getCell(`Y${n}`).numFmt = "#,##0.00";
    ws.getCell(`S${n}`).numFmt = "0.0";
    ws.getCell(`U${n}`).numFmt = "0.0";
  });

  const last = rows.length + 1;
  const totalRow = last + 1;
  ws.mergeCells(`A${totalRow}:X${totalRow}`);
  const lab = ws.getCell(`A${totalRow}`);
  lab.value = "Total Salary for the Month";
  lab.font = { bold: true };
  lab.alignment = { horizontal: "right" };
  const tot = ws.getCell(`Y${totalRow}`);
  tot.value = { formula: rows.length ? `SUM(Y2:Y${last})` : "0" };
  tot.font = { bold: true };
  tot.numFmt = "#,##0.00";
  tot.fill = FILL("FFE7EEF8");
  tot.border = BORDER;

  ws.getCell(`A${totalRow + 2}`).value = `Month: ${month}. Type each person's monthly salary in the yellow column (W); Per Day, Final Salary and the total fill in by themselves.`;
  ws.getCell(`A${totalRow + 3}`).value = "Leave Days = Paid Leave + Casual + Emergency + Absent + ½ × (Half Days + Short Leaves beyond the free ones). Deductible Days = Leave Days − Paid Leave Allowance − (Weekly Offs Worked − Comp-Offs Taken). Comp-Offs are never deducted. Payable Days = Days in Month − Deductible − Not Employed.";
  [totalRow + 2, totalRow + 3].forEach((r) => { ws.getCell(`A${r}`).font = { italic: true, color: { argb: "FF667085" } }; });

  // Everything except column W is locked (no password: it is a guard against typing in the wrong cell, not a secret).
  await ws.protect("", { selectLockedCells: true, selectUnlockedCells: true, formatColumns: true, formatRows: true });

  // ---- sheet 2: the grid ----
  const days = R.monthDates(month);
  const g = wb.addWorksheet("Attendance Grid", { views: [{ state: "frozen", ySplit: 2, xSplit: 3 }] });
  const cols = [{ width: 6 }, { width: 24 }, { width: 18 }, ...days.map(() => ({ width: 5.5 })), { width: 6 }, { width: 6 }, { width: 6 }];
  g.columns = cols;
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  g.getRow(1).values = ["S No", "Name", "Department", ...days.map((d) => Number(d.slice(8))), "F", "H", "L"];
  g.getRow(2).values = ["", "", "", ...days.map((d) => DOW[R.dowOf(d)]), "", "", ""];
  [1, 2].forEach((rn) => g.getRow(rn).eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = FILL("FF2F3A56"); c.alignment = { horizontal: "center" }; c.border = BORDER; }));
  const COLOR = { F: "FFDFF3E7", H: "FFFFF1CC", SL: "FFE3F0FF", EH: "FFE6E0FA", LC: "FFFBE0D2", LE: "FFFBD5D5", AU: "FFF6B8B8", WW: "FFCDEBFA", CO: "FFD5F2E8", "SL-M": "FFE3F0FF", "SL-E": "FFE3F0FF", WO: "FFEDEFF3", CH: "FFE6E0FA", HH: "FFEFEAFB", "–": "FFF7F7F7" };
  rows.forEach((r, i) => {
    const row = g.getRow(i + 3);
    const t = R.gridTotals(r.profile, r.cells, r.opts);
    row.values = [i + 1, r.profile.name, r.profile.department || "", ...r.cells.map(gridCode), t.F, t.H, t.L];
    row.eachCell({ includeEmpty: true }, (c, col) => {
      c.border = BORDER;
      if (col >= 4) c.alignment = { horizontal: "center" };
      const fill = COLOR[c.value];
      if (col >= 4 && col < 4 + days.length && fill) c.fill = FILL(fill);
    });
  });
  const legend = rows.length + 5;
  g.getCell(`A${legend}`).value = "F present · H half day · SL short leave (SL-M morning / SL-E evening) · EH paid leave · CO comp-off · LC casual · LE emergency · AU absent unapproved · WW worked on weekly off · WO weekly off · CH company holiday · HH half-day holiday · – not employed · ½1 / ½2 = first / second half";
  g.getCell(`A${legend}`).font = { italic: true, color: { argb: "FF667085" } };

  return wb;
}
