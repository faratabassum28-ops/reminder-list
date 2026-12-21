# Reminder List — MERN App

A working frontend + backend for the **Reminder List** system, replacing the
4 linked sheets (Master, Task List, Doer List, Consolidated) with a real app
anyone on the team can use without a spreadsheet admin in the loop.

## How the 4 sheets map to this app

| Old Sheet    | New Home                                                                 |
|--------------|---------------------------------------------------------------------------|
| Doer List    | `Doer` collection + **Doer List** page (each doer can have multiple buddy emails) |
| Task List    | `Task` collection + **Task List** page, merged into the same catalog as Master |
| Master       | `TaskInstance` collection + **Master** page (real Planned/Actual/Status, auto-computed) |
| Consolidated | `SubmissionLog` collection + **Submission Log** page — the raw, unprocessed form-submission history, paginated (52,498 rows) — plus a **Consolidated** page showing the live-computed per-doer rollup from Master |

Status (On Time / Delayed / Pending) is calculated automatically in the backend
whenever an entry is created or marked complete — nobody has to type "Delayed"
by hand.

## Project structure

```
mern-reminder-app/
  backend/     Express + MongoDB (Mongoose) API
  frontend/    React (Vite) dashboard UI
```

## Latest changes

- **Dashboard colours** — per-person on-time %: **70% and below = red**, **71–90% = yellow**, **above 90% = green** (with a small legend above the table).
- **Master date filters** — quick toggles for **Today / Tomorrow / Last Week / Next Week** (click again to clear) plus a **From / To calendar** range. Export CSV follows whatever filter is on screen.
- **MySoul Assistant** — the chatbot is renamed, and now understands questions like "what are my next week tasks", "what's due tomorrow", "upcoming tasks", "delayed tasks last week".
- **Notifications** — **Clear all** and per-item **×** dismiss (page and bell). **View task** now opens Master showing exactly that task (even if you're already on Master).
- **Speed** — see "Performance notes" below.

## Admin Settings, per-app roles and light/dark choice

- **Admin Settings** (`/admin`, admins only: the "⚙ Admin settings" button on the app chooser and "Admin Settings" in the Reminder List sidebar). Four tabs:
  **Apps** (all ten apps, people per role, global on/off switch), **People & access** (who gets which app and which role inside it),
  **App settings** (Reminder List settings inline, deep links to the others) and **Appearance** (everyone's light/dark choice; set it or ask again).
- **Roles per app**: Order Analytics = Confirmation team / Dispatch team / Admin; Certificate Studio = Certificate admin / Certificate issuer-creator
  (`certRole` on the user); EMI Manager = Admin / Manager / CRM / Viewer (+ verifies payments); Lead FMS and Sales FMS = Admin / Caller plus a caller name (`leadFmsRole`/`leadFmsName`, `salesFmsRole`/`salesFmsName`). Hub admins are admins everywhere.
- **Apps per person**: tick two apps and that person sees exactly two on the chooser (and the server refuses the rest).
  An app switched off on the Apps tab is closed to everyone except admins (`Settings.appsDisabled`, `PUT /api/admin/apps/:id`).
- **Light or dark**: each person is asked once on their next sign-in; the answer is stored on the account (`User.theme`, `PUT /api/auth/theme`)
  and applied on every device. Later switches with any Light/Dark button are saved too.
- New endpoints: `GET /api/admin/overview`, `PUT /api/admin/apps/:id`, `PUT /api/auth/theme`. `/users` now redirects to `/admin/people`.

## Help Ticket Slack reminders + buttons

Tickets are no longer posted to Slack only when raised. For every ticket that is
**Open** or **In Progress** and has a **Planned Resolution** date:

| When | What is posted to the channel |
|------|-------------------------------|
| Day before the planned date (IST) | "Help Ticket due tomorrow" — @-pings the assignee, once |
| After the planned time has passed | "Help Ticket OVERDUE by N days" — @-pings the assignee, **once every day** until resolved |

Every post (and the original "New Help Ticket") has **Still Ongoing** and **Resolved**
buttons. Clicking one updates the ticket in the database straight away — the website
(Help Tickets / Tickets Raised, which poll every 20s) shows the new status — and the
Slack message edits itself to show the result. *Still Ongoing* = status **In Progress**;
*Resolved* = status **Resolved** (with a resolved time). Only the assignee or an admin can
press them, same rule as the website; anyone else gets a private "not allowed" note.
Resolved tickets stop receiving reminders. Changing a ticket's planned date re-arms its reminder.

Reminders go out between 09:00 and 21:00 IST (first run from `TICKET_REMINDER_HOUR`,
default 9), checked every 30 minutes and once shortly after server start. Each reminder is
claimed atomically per ticket, so it can never double-send. Admins can also trigger a run via
`POST /api/tickets/reminders/run`.

### One-time Slack setup
1. api.slack.com/apps -> the app that owns `SLACK_WEBHOOK_URL` -> **Interactivity & Shortcuts** -> turn **On**.
2. **Request URL:** `https://<your-backend>/api/slack/interactions`
3. **Basic Information -> Signing Secret** -> set as `SLACK_SIGNING_SECRET` in the backend env, redeploy.
4. Make sure every person has their **Slack ID** in the Doer List (needed both for the @ping and to know who clicked).
5. Free-tier hosting that sleeps: add a cron-job.org job (every 30 min) calling
   `GET https://<your-backend>/api/slack/reminders?key=<TICKET_CRON_SECRET>`.

## Attendance (10th app)

Monthly attendance grid, leave requests with approval, and a salary export. Full guide: [ATTENDANCE-INTEGRATION.md](ATTENDANCE-INTEGRATION.md).

## Help Slip (9th app)

Same workflow as Help Tickets, on its own collection (`HelpSlip`), its own API (`/api/help-slips`) and its own Slack channel (**#help-slip**).
Fields follow the Help-Slip form: **Submitted By, Department** (filled from the Doer List), **Raised To, Query, 1st / 2nd / 3rd Best Solution**,
plus optional **PC Accountable** and **Planned Resolution** (these drive the reminders).

- **Who sees what**: the person it is raised to (Inbox), the person who submitted it (Submitted by me), and admins (**All Help Slips**). Only the person it is raised to can change the status (website or Slack button) — admins cannot, exactly like Help Tickets. A submitter can withdraw a slip while it is still Open.
- **Access**: tick **Help Slip** per person on Users / Admin Settings. Admins always have it. It is never implied for existing accounts.
- **Slack**: a new slip posts "New Help-Slip is Filled" (PC + assignee pinged) with **In Progress** / **Resolved** buttons. Reminders (day before, then daily while overdue, 09:00–21:00 IST) reuse the Help Tickets schedule and post to the same #help-slip channel. Website status changes are echoed there too.
- **Safety**: Help Slip never falls back to `SLACK_WEBHOOK_URL`; with no `SLACK_HELPSLIP_WEBHOOK_URL` it simply skips Slack (website + email still work), so slips cannot land in the Help Tickets channel.

### One-time Slack setup for #help-slip
1. api.slack.com/apps -> the same app that owns `SLACK_WEBHOOK_URL` -> **Incoming Webhooks** -> *Add New Webhook to Workspace* -> choose **#help-slip** -> copy the URL into `SLACK_HELPSLIP_WEBHOOK_URL` (backend env) and redeploy.
2. Invite the app to the channel: in #help-slip type `/invite @YourApp`.
3. Nothing else for buttons: the existing **Interactivity** Request URL (`/api/slack/interactions`) and `SLACK_SIGNING_SECRET` already cover them (Help Slip buttons use the `slip_*` action ids).
4. Everyone needs their **Slack ID** in the Doer List (same as Help Tickets) to be pinged and to be recognised when they press a button.
5. Optional: `HELPSLIP_PC_NAMES` (first names allowed as PC; default = `TICKET_PC_NAMES`). The existing cron-job.org URL (`/api/slack/reminders?key=...`) now runs Help Slip reminders too.

Note: the old Pabbly Connect automation that posts "New Help-Slip is Filled" into #help-slip can keep running side by side, but once people submit through this app you will want to switch the Pabbly flow off to avoid double posts.

## Certificate Studio (5th app)

Upload a blank certificate once, mark where the name / date / certificate ID go, then issue PNG / PDF certificates for one
student or a whole batch (ZIP) — one certificate per student per program, corrections via admin-approved change requests.
Lives at `/certificates`, uses the hub login; switch it on per person on the **Users** page. Details, roles and how to move
data from the old standalone app: see **CERTIFICATES-INTEGRATION.md**.

## Workshop PMS (sub-site)

### Loading the Workshop history (one command)

The whole Google-Sheets history is bundled in `backend/data/`:
`workshops.csv` (206 workshops), `workshop-templates.json` (the 4 fixed task lists),
`workshop-tasks.json` (10,715 tasks with planned / actual / on-time-or-delayed).

```
cd backend
npm run seed:workshops -- --dry-run   # check the files only
npm run seed:workshops                # load into MongoDB
```

It also creates one Response per completed task and sets the ID counters
(next new UTW is UTW-97, ICP-85, R12-27, THW-22; task numbering continues after WTS-11340).
Re-running replaces the workshop data; it refuses if workshops were created inside the app
unless you add `--force`.


After signing in you land on an **app chooser** (`/hub`): **Reminder List** (everything above, unchanged)
or **Workshop PMS** (`/workshops`). "All apps" at the foot of either sidebar brings you back.

**Flow** — replaces the Google Form + Apps Script:

1. Anyone signed in opens **New Workshop** and submits type, start date/time and days. Start Day and the
   Workshop ID (`UTW-17`, `ICP-4` …) are filled in automatically.
2. It appears under **Approvals** as *Awaiting approval*. An **admin** approves or rejects (with a reason).
3. On approval the type's **fixed task list** is copied into real tasks (`UTW-17-WTS-1204` …), each with an
   owner, due time (start date + `T-7` / `T` / `T+2` offset, at the task's time, India time) and score.
4. The workshop is POSTed to the **Launch Verification** Apps Script (`LAUNCH_WEBHOOK_URL`); the
   **Launches** page shows what was sent, reads the remote feed back, and can resend anything missing.
5. Owners tick tasks off under **Tasks** ("Done" → when they finished). Done before due = full score, after = 0.

| Page | Who | What |
|---|---|---|
| Overview | all | upcoming workshops, your open tasks, on-time rate |
| New Workshop | all | submit a request (admins can approve on the spot) |
| Approvals | all see, admin acts | approve / reject / edit / delete |
| Workshops → detail | all | progress, task table; admin: reschedule (re-times open tasks + re-sends launch), resend, delete |
| Tasks | all | every task; filters, "only mine", CSV export; members can complete only their own |
| Launches | admin | hand-off status + remote feed check |
| Task Lists | admin | edit the 4 fixed lists, **paste straight from the Google Sheet** (columns B:F), ID numbering |

**First-time setup**

1. Set `LAUNCH_WEBHOOK_URL` in `backend/.env` (see `.env.example`).
2. Sign in as admin → **Task Lists** → for each of UTW / ICP / R12 / THW use **Paste from Sheets** (copy columns
   B:F of the old task-list tab: Task · Timeline · Time · Owner · Score) and **Save**. Owners are matched by name
   against the Doer List. Check R12/THW "usual days / time" — those two are placeholders.
3. Same page → **ID numbering**: enter the last number already used per series so new IDs continue from the sheet.

New workshop types: pick **New workshop** on the New Workshop form (or POST `/api/workshops/templates` as admin) — no code change or restart needed. Add its tasks under Task Lists; they're created automatically for approved workshops of that type.

Tasks page is server-paged (`GET /api/workshops/tasks?page=1&limit=100`).
Collections added: `workshops`, `workshoptasks`, `workshoptemplates`, `workshopcounters`.

## Performance notes

- Two-layer cache (`backend/utils/cache.js`): in-memory first (no network hop), Redis second (optional, shared).
  Master lists and Dashboard rollups are cached for a few seconds and instantly retired whenever Master changes.
- Doers/Tasks are joined from memory instead of `populate()` on every request; the signed-in user lookup is cached for 20s.
- The "generate upcoming" job now has an in-memory cooldown, so it no longer re-runs on every Master visit when Redis isn't set.
- Frontend: pages are code-split and prefetched when idle, the last signed-in user is cached so the app paints before the server answers, and Doers/Tasks lists are cached client-side for 30s.
- On Render, the server pings its own `/api/health` every 10 minutes so the free tier doesn't fall asleep (set `KEEP_ALIVE=0` to disable).

## 1. Backend setup

```bash
cd backend
npm install
cp .env.example .env     # edit MONGO_URI if not running Mongo locally
npm run seed:real         # loads ALL the real data from all 4 sheets (see below)
# npm run seed             # or: a tiny made-up sample dataset instead
npm run dev                # starts API on http://localhost:5000
```

### Real data import (`npm run seed:real`)

`backend/data/*.json` holds the actual data pulled from every tab of the
"Reminder List" workbook:

- **doers.json** (22 rows) — every person from the Doer List tab, with department, email,
  and a **list** of buddy emails (some people have 2–5 buddies in the sheet, not just one).
- **tasks.json** (489 rows) — the de-duplicated catalog of every distinct recurring task
  (task name + department + frequency), combined from both the Task List and Master tabs,
  with the person who most recently owned it as the default assignee.
  Frequency codes: `D` Daily, `W` Weekly, `M` Monthly, `Q` Quarterly, `Y` Yearly,
  and `E1st`/`E2nd`/`E3rd`/`E4th` for "every Nth of the month" tasks from the sheet.
- **instances.json** (58,828 rows) — every occurrence from the Master tab, plus any Task
  List rows not already present in Master. Each row carries its real `Planned` date and,
  where the sheet recorded one, its real `Actual` completion timestamp. Status is computed
  the same way the Master sheet itself does it: `actual <= planned` → **On Time**,
  `actual > planned` → **Delayed**, no actual yet → **Pending** (or **Delayed** if the
  planned time has already passed).
- **submissions.json** (52,498 rows) — the raw Consolidated tab: one row per "task done"
  form submission (Task Id, Timestamp, Name, Task), including rows where the sheet's own
  name/task lookup came back blank. Kept exactly as-is rather than merged into Master, since
  it's a different kind of record (a raw event log vs. a processed planned/actual row).
  Browse it on the **Submission Log** page (paginated, with search).

Re-run `npm run seed:real` any time — it wipes and reloads all four collections from those
JSON files, so regenerate the JSON from a fresh sheet export whenever the sheet changes.

⚠️ This is a big seed (~112k documents total across `instances.json` + `submissions.json`),
so it'll take noticeably longer than the old sample seed. `insertMany` batches automatically,
so it should still complete in well under a minute against a local MongoDB.

## 2. Frontend setup

```bash
cd frontend
npm install
npm run dev                # starts Vite dev server, proxies /api to the backend
```

## Pages

- **Dashboard** — overall totals and per-department on-time rate.
- **Master** — every task instance, filterable by status, with a "mark complete" action.
- **Task List** — the recurring task catalog.
- **Doer List** — the team directory, including multiple buddy emails per person.
- **Consolidated** — live per-doer rollup (total / on-time / delayed / pending / %) computed
  from Master, no duplicate data entry required.
- **Submission Log** — the raw Consolidated-tab history, paginated with a task-text search.
- **Messages** — private, one-to-one chat with anyone signed in (search-to-start, live-ish via
  polling), plus a pinned **Doer List Announcements** thread: any admin can post one message
  that reaches every active person on the Doer List who also has a login (matched by email),
  and everyone signed in can read it. A red badge in the sidebar tracks unread DMs +
  announcements, the same way the notification bell tracks admin notifications.

## Chatbot (MySoul Assistant)

The 🦉 widget in the corner answers most questions instantly with zero API cost — a
rule-based matcher reads the same endpoints the pages already use (percentage, pending/
delayed/completed tasks, leaderboard, "what is X page", navigation, etc). Anything that
doesn't match one of those patterns falls through to Gemini, which gets a live, role-scoped
JSON snapshot of the asker's real data (and, for admins, the whole team's) plus a written
description of how the site works — so it answers from actual numbers instead of guessing,
and can field genuinely open-ended questions about the site or the data.

To turn the AI fallback on, set `GEMINI_API_KEY` in `backend/.env` (free key at
https://aistudio.google.com/apikey). Without it, MySoul Assistant still works — it just tells people AI
answers aren't turned on yet instead of calling out to Gemini. `GEMINI_MODEL` is optional
and defaults to `gemini-3.8-flash`. If Google renames/retires that model again later, set
`GEMINI_MODEL` in `backend/.env` to whatever they recommend — no code change needed.

Ask MySoul Assistant "who are you" / "who made you" and it answers "I'm MySoul Assistant, developed by Fara" — that's
matched instantly on the frontend (no API call needed) and is also baked into the Gemini
system prompt, so the answer is consistent whether or not the AI fallback is configured.

## Help Tickets

A separate third app (next to Reminder List and Workshop PMS) that replaces the "Help Ticket" Google Form. It has its own card on the **All apps** chooser, its own sidebar and a teal theme. Any doer can raise a ticket to any other doer.

- **Access:** a new per-person app toggle, "Help Tickets", on the Users page (admins always have it). On first start after this update, every existing account is granted it once automatically; after that you can switch it on/off per person.
- **Help Tickets** (everyone): *Inbox* = tickets raised **to me** (only I can see these), *Raised by me* = tickets I raised. The assignee can mark a ticket In Progress / Resolved with a note; the raiser can withdraw it while it's still Open. A badge shows how many unresolved tickets are waiting on you.
- **Tickets Raised** (admin only): every ticket between every pair of doers, with search, calendar filter, status filter, status change and delete.
- Visibility is enforced on the server (`backend/routes/tickets.js`): a ticket is only returned to its assignee, its raiser, and admins.
- A login is matched to a Doer by **email** (same as Master). A user with no matching Doer can't raise or receive tickets.
- Form fields: Raised By, PC Accountable (Dolly / Paridhi — change with `TICKET_PC_NAMES=Dolly,Paridhi` in the backend env), Issue, Assigned To, Planned Date + Time of Resolution.
- **Calendar filter** on both pages, same as Master: quick pills (Today / Tomorrow / Last Week / Next Week) or a From/To date picker, with a *Filter by* switch for **Date raised** or **Planned resolution**. The status counts update with it.
- The assignee also gets an email when SMTP is configured (best effort; the ticket is created either way).

## Apps
Six apps share this login: Reminder List, Workshop PMS, Help Tickets, Order Analytics, Certificate Studio and **EMI Manager** — see [EMI-INTEGRATION.md](EMI-INTEGRATION.md).


## Lead FMS and Sales FMS (7th and 8th app)

Both standalone apps now live inside this site at `/lead-fms` and `/sales-fms` (API `/api/lead-fms`, `/api/sales-fms`), with the hub login, app chooser card,
Users-page access and Admin Settings. Full notes: **LEAD-SALES-FMS-INTEGRATION.md**.
