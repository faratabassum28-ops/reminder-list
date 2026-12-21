// Why is a student missing from a closer's list?  Run from the backend folder:
//   node salesfms/salesDashboard/diagnose-missing.mjs
// Uses the same sheet source + the same rules as the real import (lib/clean.js), and prints a verdict per student.

import { fetchDashboardMatrix } from './lib/sources.js';
import { isBlocklisted, isTestEntry } from './lib/clean.js';
import { parseDate } from './lib/dates.js';

const WANT = [
  ['Iesha Sardana', 'ieshasardana@gmail.com', '4915566284887'],
  ['Aishwarya Kumari', 'kumari.aishwarya79@gmail.com', '7783840588'],
  ['Sharmistha Chatterjee', 'sharmichatter@gmail.com', '7439113153'],
  ['Sharmila Rangala', 'sharmmilarrangala@gmail.com', '6304396397'],
  ['Daamini Dewangan', 'daaminidewangan@gmail.com', '7411145785'],
  ['Mahak Saluja', 'mahaksaluja98@gmail.com', '8198850964'],
  ['Sonali Nitin Manjare', 'eshvarimanjare4@gmail.com', '7499690188'],
  ['Roma Kumari', 'roma.kumari18june@gmail.com', '9911074365'],
  ['Dr. Anshul Garhpale', 'ansh1215@gmail.com', '6262153100'],
];

const digits = (s) => String(s ?? '').replace(/\D/g, '');
const last10 = (s) => digits(s).slice(-10);

const { mode, matrix } = await fetchDashboardMatrix();
const header = matrix[0].map((h) => String(h ?? '').trim());
const col = (h) => header.indexOf(h);
const C = Object.fromEntries(['S No', 'Enrolled On Date', 'Enrolled Date', 'First Name', 'Email', 'Phone', 'Program', 'Closed By', 'Duplicate Email', 'Duplicate Phone', 'Blocklist'].map((h) => [h, col(h)]));
const get = (row, h) => (C[h] >= 0 ? String(row[C[h]] ?? '').trim() : '');
console.log(`Source: ${mode} · ${matrix.length - 1} sheet rows\n`);

// replay the import's de-duplication so we can say WHICH earlier row knocked a row out
const seenEmail = new Map(), seenPhone = new Map(), why = new Map();
for (let i = 1; i < matrix.length; i++) {
  const row = matrix[i] || [];
  if (!get(row, 'First Name') || isBlocklisted(get(row, 'Blocklist')) || isTestEntry(get(row, 'First Name'), get(row, 'Email'))) continue;
  if (!(parseDate(get(row, 'Enrolled On Date')) || parseDate(get(row, 'Enrolled Date')))) continue;
  const ke = get(row, 'Duplicate Email').toLowerCase(), kp = get(row, 'Duplicate Phone').toLowerCase();
  const hit = (ke && seenEmail.get(ke)) || (kp && seenPhone.get(kp));
  if (hit) { why.set(i, hit); continue; }
  if (ke) seenEmail.set(ke, i); if (kp) seenPhone.set(kp, i);
}
const brief = (i) => { const r = matrix[i]; return `sheet row ${i + 1} · S No ${get(r, 'S No')} · ${get(r, 'Enrolled On Date')} · Closed By "${get(r, 'Closed By') || '(blank)'}" · ${get(r, 'Program')}`; };

for (const [name, email, phone] of WANT) {
  const hits = [];
  for (let i = 1; i < matrix.length; i++) {
    const r = matrix[i] || [];
    if (get(r, 'Email').toLowerCase() === email.toLowerCase() || (last10(get(r, 'Phone')) && last10(get(r, 'Phone')) === last10(phone))) hits.push(i);
  }
  console.log(`== ${name}  (${email}, ${phone})`);
  if (!hits.length) { console.log('   NOT IN THE SHEET TAB at all (by e-mail or last-10 phone digits). Not synced yet, wrong tab, or typed differently.\n'); continue; }
  for (const i of hits) {
    const r = matrix[i], cb = get(r, 'Closed By'), notes = [];
    if (!get(r, 'First Name')) notes.push('DROPPED: no First Name');
    if (isBlocklisted(get(r, 'Blocklist'))) notes.push(`DROPPED: Blocklist = "${get(r, 'Blocklist')}"`);
    if (isTestEntry(get(r, 'First Name'), get(r, 'Email'))) notes.push('DROPPED: looks like a test entry');
    if (!(parseDate(get(r, 'Enrolled On Date')) || parseDate(get(r, 'Enrolled Date')))) notes.push(`DROPPED: date not readable ("${get(r, 'Enrolled On Date')}")`);
    if (why.has(i)) notes.push(`DROPPED AS DUPLICATE of ${brief(why.get(i))}  [key e-mail="${get(r, 'Duplicate Email')}" phone="${get(r, 'Duplicate Phone')}"]`);
    if (!notes.length) notes.push(cb ? `KEPT, attributed to "${cb}"` : 'KEPT but Closed By is BLANK (shows under "Not matched to a closer")');
    console.log(`   ${brief(i)}\n   -> ${notes.join('; ')}`);
  }
  console.log();
}
