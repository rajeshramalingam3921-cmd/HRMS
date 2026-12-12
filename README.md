# NUVYENTRA PeopleOS

**Empowering People. Elevating Business.**

An enterprise HRMS for businesses in India, designed to expand internationally. It covers secure multi-tenant
authentication and RBAC, company structure, Employee 360, leave and attendance, payroll, recruitment, onboarding and
exits, performance, learning, helpdesk, policies, reports and an optional policy assistant — on an append-only audit trail.

> Status: **Phases 1–7 delivered (foundation, security & admin, leave & attendance, payroll, talent & service, reports & policy assistant, learning).** This is not yet a release candidate. See [docs/AUDIT.md](docs/AUDIT.md)
> for the audit, the phased roadmap and known limitations.

## What works today

| Area | Capability |
| --- | --- |
| Authentication | Email/password sign-in, scrypt password hashing, server-side sessions (hashed tokens, idle + absolute expiry), CSRF tokens, login rate limiting, account lockout, password change that signs out other sessions |
| Multi-tenancy | Companies as tenants; every query is scoped by the active company; composite foreign keys make cross-tenant references impossible at the database level; super admins can switch companies |
| RBAC | 10 roles (Super Admin … Auditor) with permissions and data scopes (company / department / team / self) enforced in the API |
| Field-level security | Personal data (personal contact, DOB, address, emergency contacts) visible only to permitted roles or the employee; viewing another employee's personal data is audited |
| Organization | Departments (with hierarchy and cycle prevention), locations/branches, designations; deactivate rather than delete |
| Employee 360 | Directory with search, filters, sorting and pagination; profile; create/edit with validation and optimistic locking; reporting-line cycle prevention; lifecycle timeline |
| Dashboard | Headcount, new hires, upcoming exits, probation ending, department/location/type breakdowns, 12-month joiners vs exits. All figures computed from the database within the caller's scope. Modules without data are shown as "not enabled" rather than with invented numbers |
| Audit | Append-only audit log (database trigger blocks UPDATE/DELETE); records field names only, never personal values |
| MFA & sessions | TOTP two-factor (RFC 6238, encrypted seeds, replay protection, single-use recovery codes); list and revoke active sessions |
| Users & roles | Admin UI to add users, assign roles, link employees, suspend access; one-time invite and password-reset links, emailed when email delivery is on (otherwise shown once to pass on), with a delivery log; self-service "Forgot password?" when email is on |
| Notifications | In-app notifications for approvals and decisions (notifications are not emailed; only account emails are) |
| Leave | Configurable leave types (paid/unpaid, annual or monthly accrual, carry-forward caps, half days, negative balance); append-only balance ledger; idempotent allocation runs with proration and year-end carry-forward/lapse; holidays and work week; apply with live day-count preview; overlap prevention in the database; approvals within scope (never your own); cancellation credits back; team calendar; multi-level approval chains per leave type (reporting manager, manager's manager, HR — later steps can apply only from a number of days), resolved when the request is made, one person per step, balance deducted only on final approval, every step decision kept in an append-only log |
| Attendance | Shifts with grace and half/full-day thresholds; web check-in/out (time + IP only — no location or biometric verification); daily status built from records, leave, holidays and weekly offs; corrections with approval (previous times kept in the audit log); team summaries |
| Compensation | Salary components; effective-dated, append-only compensation revisions; encrypted bank details (last four digits shown); pay visible only to compensation roles and the employee; nobody edits their own pay |
| Payroll | Money in integer paise end to end; statutory rules (PF, ESI, professional tax) are company data with jurisdiction, effective dates, source reference and second-person verification — none are built in; runs go draft → calculated → approved (by someone other than the calculator) → locked; database triggers make approved/locked calculations immutable; loss of pay from unpaid leave or attendance; one-time adjustments (bonus, arrears, recoveries); income-tax (TDS) worksheet from company-entered, second-person-verified rule sets per financial year and regime, with employee declarations verified by payroll — suggestions are reviewed and added to a run as adjustments, never deducted automatically; full-and-final settlement statements for leavers (exit-month salary when no run covers it, leave encashment on policy inputs chosen per statement, manual lines for gratuity, recoveries and tax; draft → submitted → approved by someone else → marked paid, frozen by database guards; the employee sees it once approved); per-line calculation ledger; payslips; register and bank-transfer CSV exports (formula-injection safe, audited) |
| Recruitment | Job requisitions approved by someone other than the requester; candidate pipeline with human-recorded stage changes (rejection needs a reason); interviews with feedback from the assigned interviewer only; offers with maker-checker approval; hiring creates a probation employee (compensation is never copied from the offer) |
| Onboarding & exits | Checklist templates with HR/IT/manager/employee tasks and due offsets; onboarding on hire; offboarding sets the notice period, and the exit completes only after every task is done and the exit date has passed; optional access revocation |
| Performance | Review cycles; goals; self-review → manager review → employee acknowledgement, with the manager's assessment hidden until completed |
| Learning | Course catalog (mandatory flags, recertification periods); self-enrollment and assignment by managers within their scope or by HR; completion recorded by the employee or a manager and confirmed by someone else; certifications verified by HR (never by their owner) with expiry tracking; skills catalog with self-assessed levels and a team skills matrix; automatic recertification (opt-in per course: re-assigned a set number of days before a completion expires, due on the expiry date) and assignment rules (by department, branch, designation or employment type, for new joiners or everyone), run by a daily job or "Run now", idempotent, never re-creating an assignment someone cancelled, with run history |
| Documents | Per-employee document records (identity, education, contracts, tax proofs and more) and certificate files on certifications. PDF, PNG or JPEG only, checked by content not name; optionally virus-scanned with ClamAV (`CLAMAV_HOST`; infected files refused, uploads paused if the scanner is down; each file shows whether it was scanned); encrypted at rest (AES-256-GCM) with a SHA-256 checksum verified on every download; size-limited; downloads are audited and served as attachments with `no-store`. Employees see and upload their own; viewing others needs `employee.sensitive.read` within scope; archiving needs a reason and `employee.sensitive.update`; documents are never deleted (database guard) |
| Helpdesk | HR tickets with priority-based resolution targets, assignment to helpdesk staff, internal notes hidden from the requester |
| Announcements & policies | Company or department announcements (in-app only); versioned policy library with per-version acknowledgement; published versions are append-only |
| Privacy | Every employee can download the personal data PeopleOS holds about them (Account → Your personal data) as a JSON file: profile, contacts, employment history, pay and payslips of finalised runs, tax declarations, leave, attendance, performance, learning, document list, helpdesk tickets and policy acknowledgements. HR with `privacy.manage` (HR Admin, Company Admin) can produce the same file for an employee on request; pay, tax and bank sections are left out unless they may view pay. Full bank account numbers, password hashes, security codes, sessions and file contents are never included. Every download is audited. Retention: once a company sets how many years after exit personal data is kept (no default), former employees past that period are listed under Privacy; anonymising one needs a request and a second person's approval with the employee code retyped, and removes name, contact details, address, bank details, notes and uploaded files permanently while keeping employment dates, pay and tax amounts under the employee code |
| Reports | Seven CSV reports (headcount, leave balances, attendance, payroll summary, recruitment pipeline, training status, helpdesk SLA). Each needs `report.export` plus the module's read permission, follows the caller's data scope, includes personal fields only with `employee.sensitive.read`, escapes spreadsheet formulas and is audited. Report builder: pick a data set (employees, leave requests, training), columns, filters, grouping with counts and totals, and sort; preview in the browser; download as Excel, PDF (with embedded fonts for Indian scripts) or CSV; save reports privately or share them. Columns are an allow-list with per-column permissions (personal details, pay, leave reasons), rows follow the caller's data scope, and a shared report run by someone else leaves out what they cannot see. Every download is audited without its contents |
| Policy assistant | Optional Q&A over the company's published policies using the Claude API. Off unless `ANTHROPIC_API_KEY` is set. It receives no employee, pay or other restricted data, cites the policies it used, never decides individual cases, and is audited without storing question or answer text |
| UI | Design system (navy and royal-blue professional theme), collapsible sidebar, mobile drawer, global search (Ctrl/Cmd K), breadcrumbs, skeletons, empty states, confirmation dialogs, toasts, dark mode, keyboard and screen-reader support |


## Stack

- **Monorepo** with npm workspaces: `packages/shared` (Zod schemas, RBAC catalogue, API types), `apps/api`, `apps/web`
- **API:** Node.js 20+, TypeScript, Fastify 5, Kysely (typed SQL), PostgreSQL 16, Zod validation
- **Web:** React 19, TypeScript, Vite, Tailwind CSS 4, TanStack Query, React Router, Lucide icons, self-hosted Inter
- **Tests:** Vitest integration tests against a real PostgreSQL database

## Getting started

Prerequisites: Node.js 20+ and PostgreSQL 16.

```bash
npm install

# Create databases (adjust the user/password to your environment)
createdb peopleos_dev
createdb peopleos_test

# Configure the API
cp apps/api/.env.example apps/api/.env   # then set DATABASE_URL

npm run db:migrate

# Optional, development only: labelled sample data
# (requires ALLOW_DEMO_SEED=true in apps/api/.env; set DEMO_PASSWORD or one is generated and printed once)
npm run db:seed-demo

npm run dev:api   # http://127.0.0.1:4000
npm run dev:web   # http://localhost:5173 (proxies /api to the API)
```

Demo users (only after seeding): `superadmin@`, `admin@`, `hr.admin@`, `hr.exec@`, `payroll@`, `eng.manager@`,
`team.lead@`, `employee@`, `recruiter@`, `auditor@` — all at `demo.peopleos.local`. The demo company is flagged
`is_demo` and the UI shows a "Demo data" banner.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint across the monorepo |
| `npm run typecheck` | TypeScript in every workspace |
| `npm test` | API integration tests (needs `peopleos_test`; override with `TEST_DATABASE_URL`). The test setup **drops and recreates the schema**, and refuses to run unless the database name ends in `_test` |
| `npm run build` | Production builds (API bundle via tsup, web via Vite) |
| `npm run e2e` | Browser tests (Playwright, `apps/e2e`) against the production build: sign-in and sign-out, role-based navigation with the API refusing what a role may not see, every main page under the Content Security Policy, leave apply/cancel, a helpdesk ticket and HR reply, an Excel report download, a personal-data download, phone-width layout and dark mode. Needs a migrated database seeded with the demo data (`ALLOW_DEMO_SEED=true`, `DEMO_PASSWORD` set) and `E2E_PASSWORD` equal to `DEMO_PASSWORD`; run `npm run build` first. Starts the API and `vite preview` unless they are already running, or targets `E2E_BASE_URL`. The tests create leave requests, tickets and reports: never point them at production. CI runs them on a throwaway database with per-run generated secrets |
| `npm run db:migrate` / `npm run db:rollback` | Apply all pending migrations / roll back the latest one (production rollback requires `CONFIRM_ROLLBACK=yes`) |
| `npm run job:daily` | Today's daily jobs for every active company that has not had them yet: learning automation and document/certification expiry alerts. Shares the once-a-day claim with the built-in scheduler; prints ids and counts only |
| `npm run job:learning-automation` | Daily learning job for every active company: recertification re-assignments and assignment rules. Safe to run more than once; prints counts only |

## Environment variables (API)

See [`apps/api/.env.example`](apps/api/.env.example). No secrets are committed; keep real values in a secret manager.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | — (required) | PostgreSQL connection string |
| `NODE_ENV` | `development` | `production` enables secure cookies and stricter logging |
| `PORT` / `HOST` | `4000` / `127.0.0.1` | Listen address |
| `SESSION_TTL_HOURS` | `12` | Absolute session lifetime |
| `SESSION_IDLE_MINUTES` | `60` | Idle timeout |
| `TRUST_PROXY` | `false` | Set `true` only behind a trusted reverse proxy (affects client IP for rate limits and audit) |
| `LOGIN_RATE_LIMIT_PER_MINUTE` | `10` | Login attempts per IP per minute |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_LOCK_MINUTES` | `5` / `15` | Account lockout policy |
| `ALLOW_DEMO_SEED` | `false` | Must be `true` to run the demo seed (never in production) |
| `DEMO_PASSWORD` | — | Optional password for demo users |
| `DATA_ENCRYPTION_KEY` | — (required) | 32 random bytes, base64. Encrypts MFA seeds, bank account numbers and uploaded files at rest. Rotating it makes existing files unreadable |
| `FILE_STORAGE_DIR` | `./var/uploads` | Directory for encrypted uploaded files. Use a persistent, backed-up volume; it is not in the database backup |
| `MAX_UPLOAD_MB` | `10` | Largest accepted upload, 1–50 MB |
| `APP_BASE_URL` | `http://localhost:5173` | Public URL of the web app, used in invite and reset links |
| `ANTHROPIC_API_KEY` | — (optional) | Enables the policy assistant. Leave unset to keep it off. Store it in a secret manager |
| `AI_ASSISTANT_MODEL` | `claude-opus-5-5` | Model used by the policy assistant |
| `EMAIL_DELIVERY` | `off` | `smtp` emails invitation and password-reset links instead of showing them to the administrator, and turns on "Forgot password?". Needs `SMTP_HOST` and `EMAIL_FROM` |
| `SMTP_HOST` / `SMTP_PORT` | — / `587` | SMTP relay |
| `SMTP_SECURE` / `SMTP_REQUIRE_TLS` | `false` / `true` | Implicit TLS (port 465), or STARTTLS which is required by default |
| `SMTP_USER` / `SMTP_PASSWORD` | — | SMTP credentials (password required when a user is set). Store in a secret manager |
| `EMAIL_FROM` | — | Sender address |
| `EMAIL_ALLOWED_DOMAINS` | — | Optional comma-separated recipient domains; others are not emailed (the link is shown instead). Reserved test and demo domains are never emailed |

## Deployment notes

- Serve the web build (`apps/web/dist`) and the API under the **same origin** behind a reverse proxy that routes
  `/api/*` to the API. Session cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` in production.
- Terminate TLS at the proxy; set `TRUST_PROXY=true` there. A tested nginx example is in `deploy/nginx.conf.example`, with the web app's security headers in `deploy/nginx-security-headers.conf` (copy it to `/etc/nginx/snippets/`).
- The web app runs under a strict Content Security Policy: only its own scripts, styles and fonts, `data:` images and same-origin API calls; no inline script and no `eval`. The policy lives in `apps/web/security-headers.ts` and is also served by `vite preview`; if you change one copy, change the nginx snippet too.
- Run `npm run db:migrate` (or `node apps/api/dist/db/migrate.js up`) as a release step **after a verified backup**.
- Health check: `GET /api/health` returns 503 when the database is unreachable.
- Email: off by default. To turn it on, set `EMAIL_DELIVERY=smtp` with your relay's settings and send a test invitation to yourself first; on staging, set `EMAIL_ALLOWED_DOMAINS` so only your own domain can receive mail. Messages wait in the `email_outbox` table (body encrypted with `DATA_ENCRYPTION_KEY`, cleared once sent or abandoned) and are sent by each API instance every 15 seconds, at most 5 attempts over about 50 minutes. Administrators see status under Users & roles → Account emails. Only invitations and password resets are emailed.
- Virus scanning: run clamd (for example the official `clamav/clamav` container, with signature updates via freshclam) reachable only from the API, and set `CLAMAV_HOST`/`CLAMAV_PORT`. Without it, uploads are stored and labelled "Not virus-scanned".
- Daily jobs (learning automation, expiry alerts): either set `SCHEDULED_JOBS=true` (runs inside the API after `SCHEDULED_JOBS_TIME`, company local time; safe with several instances) or schedule `npm run job:daily` (or `node apps/api/dist/jobs/daily.js`) with cron, e.g. `15 6 * * *`. Both exit or log non-zero/errors for failed companies; a failed job is retried up to three times the same day. Expiry alerts are in-app only: the employee gets one per document or certification as it enters the `EXPIRY_ALERT_LEAD_DAYS` window and again when it expires; HR Admins and HR Executives get a count-only summary.

## Repository layout

```
apps/api      Fastify API: auth, RBAC, routes, migrations, tests
apps/web      React SPA: design system, layout, pages
apps/e2e      Playwright browser tests against the production build
packages/shared  Zod schemas, roles/permissions, API contract types
docs/         Audit report, roadmap, design system
```
