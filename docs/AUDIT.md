# PeopleOS — Phase 1 audit and implementation plan

_Prepared 10 Dec 2026._

## 1. Repository audit (before Phase 1)

| Item | Finding |
| --- | --- |
| Contents | One commit (`Initial commit`) holding only `README.md` with the heading `# HRMS` |
| Framework / backend / database | None |
| Routes, components, schema, APIs, auth | None |
| Deployment configuration | None |
| Production data | None. No migrations or data existed, so nothing was at risk |

**Conclusion:** this is a new build, not an incremental change. The stack recommended in the brief
(React + TypeScript, Tailwind, Node.js/TypeScript, PostgreSQL) was adopted.

## 2. Architecture decisions

| Decision | Rationale |
| --- | --- |
| npm workspaces monorepo with a `shared` package | One source of truth for validation schemas, the role/permission catalogue and API types, used by both API and UI |
| Fastify + Kysely (typed SQL), no ORM | Explicit, reviewable SQL for tenant and scope filters; typed results; migrations with `up`/`down` |
| Server-side sessions in PostgreSQL | Instant revocation (logout, password change), idle and absolute expiry. Only SHA-256 hashes of tokens are stored |
| CSRF: per-session token in the `X-CSRF-Token` header, plus `SameSite=Strict` cookies and JSON-only bodies | Defence in depth for cookie-based auth |
| Tenant isolation in two layers | (1) every API query filters by the session's active company; (2) composite foreign keys `(company_id, x_id) → x(company_id, id)` make cross-tenant links impossible even if application code has a bug |
| Data scopes per role (company / department / team / self) | Managers and team leaders see only their people; one filter function (`apps/api/src/auth/scope.ts`) is used by every employee query, search and the dashboard |
| Not-found instead of forbidden for out-of-scope records | Does not reveal whether a record exists in another tenant or scope |
| Append-only audit log (DB trigger) storing field names only | Tamper resistance; no personal data copied into logs |
| Optimistic locking (`version`) on employees | Prevents silent overwrites by concurrent HR edits |
| Dates stored as SQL `DATE` and returned as `YYYY-MM-DD` strings | Avoids timezone shifts in joining and exit dates |

## 3. Security review of Phase 1

| Control | Status |
| --- | --- |
| Password hashing | scrypt (N=2^15, r=8, p=1, 16-byte salt), parameters stored with the hash |
| Login | Generic error for unknown users, wrong passwords and locked accounts; timing equalised with a dummy hash; per-IP rate limit; account lockout |
| Sessions | 256-bit random tokens; hashed at rest; HttpOnly/SameSite=Strict/Secure (prod); idle and absolute expiry; new session on login (prevents fixation); password change revokes other sessions |
| CSRF | Required on every authenticated state-changing request |
| Authorization | Server-side permission checks on every route; the UI gate is only a convenience |
| IDOR | Every record lookup is filtered by tenant **and** role scope; covered by tests |
| Injection | Parameterised queries only; `LIKE` wildcards escaped in search |
| XSS | React escaping; no `dangerouslySetInnerHTML`; API sends CSP `default-src 'none'` |
| Security headers | Helmet defaults on the API |
| Errors | Internal errors return a generic message; constraint violations map to safe field messages |
| Logging | Cookies, CSRF tokens and authorization headers redacted from request logs |
| Secrets | Only in environment variables; `.env` is git-ignored; config validation prints variable names, never values |
| Input limits | 256 KB body limit; Zod length/format limits on every field |

**Open security items (not yet done):** MFA (TOTP), self-service password recovery (needs email delivery),
encryption at rest for selected PII columns (beyond disk/managed-DB encryption), and data retention, export and
erasure workflows. Also: a CSP and security headers for the web build served by the reverse proxy, a dependency
audit in CI, and session listing/revocation UI.

## 4. Tests

`apps/api/test` holds 33 integration tests against real PostgreSQL:

- **auth.test.ts:** health check, unauthenticated access, generic login errors, cookie flags, lockout, CSRF, logout revocation, password change revocation and strength, login rate limiting
- **tenant-isolation.test.ts:** list isolation, 404 on cross-tenant read/update (employees, departments, branches), cross-tenant references rejected by API and database, company switching, tenant-scoped dashboard/search/audit, super-admin switching
- **rbac.test.ts:** self/team/department scopes, field-level restrictions per role, sensitive-view auditing, action permissions for every non-HR role, audit-log access, full create → update → conflict → timeline → audit workflow, validation, reporting-line cycles, wildcard search, PATCH not resetting fields, audit-log immutability
- **migrations.test.ts:** full rollback and re-apply

A browser walkthrough (Playwright) was run against the production build. It covered sign-in errors, the dashboard,
filters, search, employee create with validation, edit, timeline, the org dialog, global search, audit log, dark
mode, the collapsed sidebar, planned modules, sign-out, the employee/payroll/super-admin role views, and a mobile
viewport. No console errors other than the expected 401/400 responses. This walkthrough is not yet committed as an
automated E2E suite.

## 5. Phased roadmap

| Phase | Scope | Gate |
| --- | --- | --- |
| **1 — Foundation (done)** | Auth, sessions, RBAC, tenancy, org structure, Employee 360, dashboard, audit, design system | 33 API tests, lint, typecheck, build, browser walkthrough |
| 2 — Security hardening and admin | TOTP MFA; password reset over email; user and role administration UI (invite, disable, assign roles, link users to employees); session management; company and branch settings; E2E suite in CI; dependency scanning | Authorization tests for admin endpoints |
| 3 — Documents and self-service | Secure document storage (object storage, signed URLs, versioning, expiry alerts, access audit); employee self-service edits with an approval workflow; announcements and policy library | File-access authorization tests |
| 4 — Leave and attendance | Leave types, accrual and carry-forward policies, balance ledger, approval chains, holiday calendars; shifts, check-in/out, exceptions, corrections with approval; notifications | Ledger reconciliation tests; overlapping-date and half-day rules |
| 5 — Payroll (India first) | Salary structures, versioned and effective-dated statutory rule tables (PF, ESI, PT, TDS, gratuity, bonus) **entered and verified against official sources before production**; decimal-safe calculation ledger; review → approve → lock; payslips; bank export; arrears and revisions | Approved test cases signed off by a payroll specialist |
| 6 — Recruitment, onboarding and offboarding | Requisitions, ATS pipeline, scorecards, offers, onboarding and exit checklists, final settlement hand-off to payroll | Workflow E2E tests |
| 7 — Performance, learning and helpdesk | Goals, review cycles, feedback, training, skills; HR tickets with SLAs | — |
| 8 — Reports and AI assistant | Permission-aware report builder with CSV/XLSX/PDF exports; AI assistant over approved policies and authorized records with human review of any sensitive recommendation | Export and AI leakage tests |

### Progress

- **Phase 1 — done.** Foundation as described above.
- **Phase 2 (security & admin) — done.** TOTP MFA, recovery codes, session management, user/role admin UI, one-time invite and reset links, in-app notifications. Email delivery is not implemented, so links are shown once to the administrator.
- **Phase 3 (leave & attendance) — done.** Delivered ahead of documents/self-service because payroll depends on loss-of-pay days. Migration `0003_leave_attendance` (rollback: `npm run db:rollback` drops the new tables and columns; leave and attendance data would be lost, so take a backup first). Ledger and attendance rules covered by `leave-attendance.test.ts`.
- **Phase 4 (payroll & compensation) — done.** Migration `0004_payroll` (rollback drops all compensation and payroll tables — back up first). No statutory rates are shipped: the demo company receives clearly labelled, unverified sample rules, and approval of a payroll that uses unverified rules is refused for any non-demo company. Covered by `payroll.test.ts` (engine rounding, proration, ceilings, slabs, separation of duties, immutability triggers, field-level access, export permissions).

- **Phase 5 (talent & service) — done.** Recruitment, onboarding and exits, performance, helpdesk, announcements and policies. Migration `0005_talent` (rollback drops all of these tables — back up first). Covered by `talent.test.ts` (maker-checker on requisitions and offers, interviewer-only feedback, staged review visibility, internal notes, per-version acknowledgement, append-only triggers, tenant isolation).
- **Phase 6 (reports & policy assistant) — done.** No schema change, so there is no migration or rollback step.
  - Reports: six CSV exports behind `report.export` plus the module's own read permission (checked on the download, not only in the list), filtered by tenant and data scope, with personal fields only for `employee.sensitive.read`. The payroll summary carries run totals only, never individual salaries, and the helpdesk report omits ticket text. Every export is audited with its filters and row count.
  - Policy assistant: uses the Claude API (`@anthropic-ai/sdk`) and stays off unless `ANTHROPIC_API_KEY` is set. It is grounded only on published policy versions of the caller's company, which every employee can already read, so it cannot expose data across permission boundaries. The system prompt forbids deciding individual cases (eligibility, pay, approvals, discipline) and treats policy text as content, not instructions. Answers are structured and cite policies by reference, and unknown citations are dropped. Limits: 10 requests per minute and 30 questions per user per hour. The audit log records that a question was asked, never its text.
  - Covered by `reports-assistant.test.ts`: report permissions per role, sensitive-field filtering, tenant isolation, filter validation, formula escaping, export auditing, assistant grounding (no drafts, no other tenant, no employee data), citation mapping, refusals, upstream failure and the disabled state. The model is replaced by a fake client in tests. The live API was not called during development: the request shape was checked against a stubbed transport.
- **Phase 7 (learning) — done.** Migration `0006_learning` (rollback drops courses, enrollments, certifications and skills — back up first). Four new permissions: `learning.self` (all self-service roles), `learning.read` and `learning.assign` (managers, within their data scope), `learning.manage` (HR) — auditors get `learning.read` only. Completion is self-reported or recorded by a manager and confirmed by a different person (enforced in the API and by a database check); certifications are verified by HR, never by their owner, and editing one sends it back for verification. "Verified" means a person checked the certificate — PeopleOS does not contact issuers. Training status is a new report; the dashboard shows overdue assignments, expiring certifications and pending verifications. Covered by `learning.test.ts` (catalog rights, URL validation, scope-limited assignment, duplicate prevention, separation of recording and confirming, certification verification rules, skills validation and matrix scope, dashboard and report access).

- **Income tax (TDS) worksheet — done.** Migration `0007_income_tax` (rollback drops rule sets and declarations; TDS adjustments already added to runs stay in payroll). Rule sets hold slabs, standard deduction, rebate (with optional marginal relief), cess, allowed deduction sections with caps, and a "manual above" limit, per financial year and regime. They are company data with a source reference, editable only while unverified, and verified by a payroll approver who did not enter them (API check plus a database check). Employees declare a regime, deductions, other income and previous-employer figures; payroll staff verify or return them (not their own), and only verified figures are used. The worksheet takes actual taxable pay from approved or locked runs, this month from the calculated run (or the salary structure), and projects the rest of the year from the current structure up to any exit month. Suggestions are reviewed per run and applied as `TDS` deduction adjustments, which return the run to draft; a non-demo company cannot apply from an unverified rule set. Also fixed: dialogs opened inside dialogs now have the right accessible name (unique title id). Covered by `tax.test.ts`.

- **Full-and-final settlement — done.** Migration `0008_final_settlement` (rollback drops all statements — back up first). Computed lines carry their inputs: exit-month salary only when no non-cancelled payroll run includes the employee for that month (same proration as payroll, loss of pay from approved unpaid leave), and leave encashment on the leave types, pay components and day divisor the preparer chooses — these are company policy, so none is assumed. Gratuity, notice pay or recovery, bonus, loans and tax are manual lines with a note on how they were worked out; PeopleOS does not decide eligibility. The submitter cannot approve (API and database check), nobody prepares or approves their own statement, lines can change only in draft (trigger), an approved statement can only move to paid and a paid one never changes, and statements are never deleted. "Marked paid" records a reference for a payment made outside PeopleOS. Covered by `settlement.test.ts`.
- **Documents and certificate uploads — done.** Migration `0009_documents` adds `stored_files`, `employee_documents` and `certifications.file_id` (rollback drops them and their rows; the encrypted files stay on disk under `FILE_STORAGE_DIR` and must be removed by hand if wanted — back up first). Files are stored on the local disk, encrypted with `DATA_ENCRYPTION_KEY` (AES-256-GCM), named by random keys, and checked against a SHA-256 checksum on download. Type is decided from the file's first bytes (PDF, PNG, JPEG); a renamed executable is refused. Downloads are audited, sent as attachments with `Cache-Control: no-store` and a sandbox CSP. A database trigger blocks deleting documents, changing an archived one, or swapping a document's file or owner. Attaching a file to a certification sends it back for verification. Covered by `documents.test.ts` and a browser test.
- **Multi-level leave approval — done.** Migration `0010_leave_approval_chain` adds `leave_types.approval_steps` (default: one manager step, the previous behaviour), `leave_requests.approval_chain` / `current_step`, and the append-only `leave_approvals` table (rollback drops them; the final decision stays on each request — back up first). Existing pending requests get a one-step manager chain. The chain is resolved when the request is made: no manager routes the manager step to HR, no manager's manager drops that step. Who may decide a step: manager step — the same people as before (leave.approve within scope) or leave.manage; skip-level step — the named manager's manager (with leave.approve) or leave.manage; HR step — leave.manage. The database stops one person deciding two steps of a request (unique key) and stops decisions being edited or deleted (trigger). The approvals list and dashboard count show only requests waiting for the caller. Covered by `leave-approval.test.ts` and a browser test.
- **Report builder and Excel/PDF exports — done.** Migration `0011_report_definitions` stores saved definitions (column keys and filter values only, never SQL or data; rollback drops the table and loses saved definitions, nothing else). Sources and columns are fixed SQL written in `lib/reportBuilder.ts`; user input only chooses keys (validated against the allow-list) and filter values (bound parameters). Each column can require its own permission: personal details `employee.sensitive.read`, pay `compensation.read`, leave reasons `leave.approve`. Rows are limited to the tenant and the caller's employee data scope. Exports: CSV (formula-escaped), Excel (text cells written as text, never formulas; an About sheet lists the filters) and PDF (landscape table, up to 14 columns and 2,000 rows; embedded Noto Sans fonts (SIL Open Font License, from the @fontsource packages) cover Latin, Latin Extended, ₹ and the Tamil, Devanagari, Telugu, Kannada, Malayalam, Bengali, Gujarati, Gurmukhi and Odia scripts; characters from other scripts, such as CJK or emoji, print as '?'). Exports over 10,000 rows are refused with advice to filter or group. Each export writes an audit entry with source, columns, filters, format and row count. Covered by `report-builder.test.ts` and a browser test.
- **Recertification and automatic course assignment — done.** Migration `0012_learning_automation` adds `courses.auto_recertify` / `recert_lead_days` (off for existing courses), `course_assignment_rules` (deactivated, never deleted — trigger), `course_enrollments.auto_reason` / `rule_id`, and `learning_automation_runs` (rollback drops them; enrollments already created stay as ordinary assignments — back up first). The job (`npm run job:learning-automation`, or "Run now" for `learning.manage`) takes a per-company advisory lock and inserts with the live-enrollment unique index as the final guard, so repeated or concurrent runs create nothing twice. Recertification only looks at the latest completion and skips anyone enrolled in the course since then, so a cancelled re-assignment is not re-created; rules skip anyone who has the course (other than cancelled) or ever had it from that rule. Only active and probation employees get new assignments. Notifications are in-app only. Covered by `learning-automation.test.ts` and a browser test.
- **Fixed: partial updates reset fields.** Zod 4 keeps `.default()` inside `.partial()`, so PATCH requests for courses, requisitions, candidates and policies filled omitted fields with defaults (for example, archiving a course cleared “mandatory”; editing a candidate set the source to “Other”; editing a policy title could clear the draft body). Update schemas are now built from fields without defaults, and `packages/shared/test/update-schemas.test.ts` checks that no update schema adds values to an empty update.

## 6. Known limitations

- Full-and-final statements do not calculate statutory deductions on the final salary, gratuity eligibility or amount, or notice-period pay; these are entered as manual lines after a person checks them.

- Invitations and password resets produce one-time links for an administrator to share; no email is sent.
- Employment changes take effect on the day they are saved. Future-dated (effective-dated) changes are not modelled yet.
- The TDS worksheet does not calculate surcharge, perquisites, HRA or other exemptions computed from salary, arrears spread, or tax on a final settlement. Above a rule set's "manual above" limit it stops and asks for a manual computation. Months without approved payroll count as no income (the worksheet says so). It is an estimate for payroll staff to review, not tax advice. TDS already deducted is read from payroll lines with code `TDS`.
- A compensation revision that takes effect mid-month is applied to the whole month, with a warning on the run; the difference must be added as an adjustment. Automatic arrears are not calculated.
- Statutory rules support PF, ESI and slab-based professional tax only. Gratuity, bonus, LWF and multi-country payroll are not modelled.
- PeopleOS never transfers money. The bank file is a CSV for the payroll team to upload to their bank after review.
- Self-service profile edits by employees are not enabled yet. Only company-scoped HR roles edit employee records.
- Attendance check-in is web-only and records time and IP. There is no geofencing, device or biometric integration.
- Leave approval is single-level (reporting manager, else HR). Multi-level approval chains are not configurable yet.
- Job requisitions are raised by recruitment staff; managers cannot raise them directly yet. Interview scheduling does not create calendar invites.
- Helpdesk resolution targets are fixed company defaults (8/24/72/120 hours by priority) measured in calendar hours, not business hours.
- Offboarding does not compute full-and-final settlement; it is a checklist task for HR and payroll.
- Reports are fixed CSV exports (seven of them). There is no custom report builder, scheduling, or XLSX/PDF output yet.
- The policy assistant answers from published policies only. It does not read an employee's own records (for example leave balances); those stay on their pages. Questions are sent to Anthropic's API, so check that your data-processing terms cover this before enabling it. Conversations are not saved.
- Learning has no content hosting or SCORM/xAPI tracking; courses link out, and completions are recorded by people.
- Documents are kept on the API server's disk, not object storage: one API instance, or a shared volume, is needed. There is no virus scanning, versioning or expiry alerting yet — the expiry date is recorded and shown only.
- Course assignment is one-off. Automatic re-assignment when a recertification period ends, and rules such as "assign to every new joiner", are not implemented.
