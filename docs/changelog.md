# Changelog

Reverse-chronological summary of all major additions and changes.

---

## 2026-12-27, security

### New
- **Applications no longer reach your home network.** Before, somebody who broke into an application could go on to other
  devices at home, to files that Windows shares, and to the sign-in of the dashboard. One checkbox under Access allows
  it for an application that needs it. The explanation of a failure says so when this is the reason.
- **Visitors from the internet are told apart.** Whoever guesses the password of an application no longer locks out
  everybody else, and applications learn the real address of a visitor and that the connection is secure.
- A new password for the dashboard ends the sign-ins of all other browsers. Signing out ends the sign-in itself, not only
  the cookie.
- The dashboard, and the phone if you switched that on, remind you when security fixes were not installed for a month.
  They come with **Update**, also without a new version of Vcloudrunner.
- GitHub looks for known security holes in all parts once a week.
- **Update** also installs the newest fixes of the system inside the images of Vcloudrunner. Programs that only matter while
  building are left out of them. The first search found 65 known holes in two of the images, and none after that.

### Fixed
- An API token that may manage tokens could make itself one with every right.
- An application opened as `localhost:8100` received the cookie of the dashboard. It now moves to its own name.
- Applications in the home network received the password cookies of each other.
- Applications could reach those of other projects that are open to the home network or the internet.
- The proxy, Redis and the databases run with fewer rights. The dashboard loads nothing from other websites.
- New passwords for applications need at least 8 characters.
- The guide said that every application runs without administrator rights. A project with its own Dockerfile decides this
  itself.

## 2026-12-27

### New
- **Problems on your phone.** Settings, Notifications: through the free app ntfy, without an account. Also to a Discord
  channel or any webhook. Failed scheduled tasks, Git updates that do not load, applications that stop several times
  an hour and a full disk are now reported as well.
- **A password in front of an application**, for other devices and the internet. One checkbox under Access.
- **Changes are waiting, Apply now.** A line on the project, until everything you changed is in use. Most changes only
  need a restart of some seconds, no new build.
- **Databases as files.** Download a copy as SQL, or fill a database from a file. A backup is made first, and a file with
  a mistake changes nothing.
- **Database programs** such as DBeaver can connect from this computer, for 12 hours at a time.
- **Not answering.** Every application is opened once a minute. One that runs but does not answer is shown and reported.
- Another branch, repository address or image version for an existing project, under Settings, Source.
- Start, stop and restart a single part of an application.
- Logs of the version before, "Problems only", and a download.
- Projects from Git are looked at before they start, like folders, so settings and a database are there from the
  beginning. Images can get both as well.
- Scheduled tasks of the previous host are created if you want.
- The files in folders to keep can be listed, downloaded and added.
- A code for the camera of the phone next to the address.
- The dashboard says when there is a new version of Vcloudrunner. Windows says when Vcloudrunner has not been running for
  five minutes.

### Simpler
- Four menu items instead of six: Applications, Backups, Assistant, Settings. Six pages per project instead of eight:
  everything you can change is under Settings, everything stored under Data.
- The launcher shows everyday actions first and the rest under Advanced.
- Times are those of your clock, not UTC. The output of a build has a search and a download.

### Easier on the computer
- The dashboard asks the server for a quarter of what it did: 3 requests for a project page instead of 11 or 12.
- An update only installs packages when their list changed. All stored versions share them.
- Health checks and the regular check start a fifth of the programs they did.
- The parts of Vcloudrunner are built one after another, and Linux ends a build before a database when memory runs out.
- Projects from Git and images may use one processor by default, no longer half of one.
- Leftovers are removed soon after each start, not only after 24 hours without a break. Stopping is 10 seconds faster.

### Fixed
- **Saving the configuration of a project with a Redis server broke that server** at the next update.
- Redis saves at least once a minute, and right before a backup. It could lose up to an hour.
- The first **Update** of a new application no longer builds everything again when nothing changed.
- An open folder window no longer makes the folder helper look as if it was gone.
- **Repair** also solves a conflict on the ports for other devices.

## 2026-12-26

### Fixed
- **Start** no longer fails for applications that need a few seconds. The regular check stopped them meanwhile.
- When the computer stops right after a deployment, the finished work is not done again. That removed the running
  application for the time of a whole build.
- A page stays when Vcloudrunner does not answer for a moment, with everything that was typed into it. It became
  "Page not found" or an error, most often during a build.
- A service that was removed or renamed in the configuration stops with the next update. **Stop** reaches it before.
- Importing a `.env` file keeps every value: comments behind a value, `export`, spaces and keys with several lines.
- Adding a project stops with a reason when its database cannot be created. When the first deployment cannot start,
  no half project stays, and the folder does not have to be chosen again.
- A problem with the database server no longer keeps websites from starting.
- A deployment that waits longer than 30 minutes for others is not marked as failed any more.
- The logs say why something failed. They said `{}`, or repeated the values of a failed query.
- Uninstalling works without the settings file, and names what could not be removed instead of claiming success.
- A project folder can no longer start a program through its Git settings for signatures.
- Getting new commits works on computers whose console uses UTF-8. When a file was in use, not all files could be set
  back there. This was also why the versions of this morning did not pass their tests on GitHub.

### Clean-up
- Everything of the earlier product for teams is gone: members and invitations, domain and certificate reports,
  database "runbooks" and approvals, alert monitor, metrics, uploads of logs to other clouds. More than 30,000 lines,
  tests included, and 274 packages. The tables in the database are kept.
- **Account** and **API tokens** are new. Changing the password no longer reports a failure although it worked, and
  creating a token no longer breaks the page.
- "Already exists" is said when a project, domain, database or email address does. It was "unexpected error".
- After changing which service uses a database, the answer names the new service, not the one before.
- Type `back` in the launcher to return to the version before the last update. Data stays.
- Images of earlier versions of Vcloudrunner are removed after an update.
- Uninstalling with DELETE also removes volumes that only earlier versions used.
- GitHub builds and starts the whole platform for every version and runs the end-to-end tests. Migrations and
  database errors are tested on a real PostgreSQL.
- One page for [development](development.md) instead of three outdated ones. Old documents are in `archive`.

### Projects from a folder
- **Update** gets new commits from the online repository into the folder first, if it belongs to one. Work in the
  folder is never overwritten. If it fails, the page says why and offers to use the folder as it is.
- After **Update**, a box says whether new changes were added or everything was up to date already. When files and
  settings are the same as in the running version, nothing is built.
- When the assistant updates a project and the folder cannot be used, its card says so. It said "started".

## 2026-12-24

### Updating
- **Update** downloads the newest version by itself, also when Vcloudrunner was installed from a ZIP file. Only
  versions that passed their tests on GitHub are taken, replaced files are saved first, and files changed on this
  computer are never overwritten.
- The new version finishes the update with its own steps, not with those of the version before.

### After the first days of use
- An application that is open to the home network or the internet shows the address that works there. It
  showed the one that only works on this computer.
- A full backup drive could never make room for the next backup. The oldest automatic copies are deleted now.
- A copy stays in the backup folder when its backup is deleted by hand, as the dashboard says.
- Folders that `.dockerignore` names are not copied any more when the project has its own Dockerfile. Updates
  and backups get smaller.
- The overview says when the folder helper is not running. A failed automatic start shows a notification and
  is written to `start.log`.
- Notifications carry the name Vcloudrunner and stay in the action center of Windows until they were seen.
- Caddy 2.11 instead of 2.8. Update now also renews the databases, the proxy and the tunnel.

### Assistant
- New page **Assistant**, also reachable from a failed deployment: explains problems with Claude, through
  Claude Code on this computer and the owner's own plan.
- It can also do things: update, start and stop, settings, configuration, databases, addresses, scheduled tasks,
  backups, new projects, and changes to the code of projects from a folder. Each step is a card that the person
  confirms. Changes to code are made in a copy, shown line by line, and can be undone.
  See the [guide](guide.md#asking-the-assistant) and the [architecture](architecture.md#assistant).
- No answer of the real Claude was seen yet, because Claude Code was not signed in on the computer it was
  built on. Everything around it was tested, see [Windows verification](windows-verification.md#still-open-after-the-desktop-pc).

### First run on a real Windows computer
Tested on Windows 11 with Docker Desktop 4.103. See [Windows verification](windows-verification.md).

- After a restart of Docker or the proxy, every address answered "403", and deleting a project could cut
  off all of them. The published ports now belong to a small service of their own (`edge`).
- "Trust secure addresses" never worked on Windows. It does now, and the same menu entry switches it off.
- The first start made Windows ask whether PowerShell may be reached from the network. It no longer does.
- Cleaning up could delete images with the same names that an earlier installation had made. Only images
  with the label of this platform are removed now. Uninstalling with DELETE removes its images as well.
- The control service and the deployment service survive a restart of the platform database.
- Deleting a project no longer fails when the regular check runs at the same moment.
- An application that runs out of memory while it starts is explained as such, also when Docker has
  already restarted it.
- Files behind paths of more than 260 characters are copied instead of being left out silently.
- The address for phones and the network check ignore VPN connections.
- An application that was stopped by hand can be started again after uninstalling and installing.
- Docker Desktop is also found where its installer puts it for a single user.
- The automatic start never waits for an answer in an invisible window.
- Clearer messages: Docker Desktop is closed, not installed yet, a project was only found in a subfolder.
- New tests for the parts that only exist on Windows: `npm run test:windows`, also in CI.

### First use on a Windows 10 laptop
- After a restart of Windows, the launcher could stop with "You cannot call a method on a null-valued
  expression", and the folder helper stayed away. Its process number had gone to a program of Windows.
- A forgotten password of the dashboard can be replaced: "More actions", Set a new password for the
  dashboard.
- After a failed update, the page no longer says that visitors notice nothing.

## 2026-12-23

### Personal hosting on Windows
- Launcher for Windows with checks, installation, start, repair, update, diagnostics and removal
- Projects from a folder: native folder window, filtered copies, analysis, review, one-click deployment
- New dashboard for everyday use, with explanations for failures
- Separate network per project, separate database server for applications, dashboard only on this computer
- New versions have to answer before they are used; going back restarts the stored version
- Encrypted backups with test restore, copies on another drive, restore as a separate copy, moving to a
  new computer
- Home-network and internet access per application, with a check of domains
- Scheduled tasks, automatic updates from Git, Windows notifications, resource history, disk usage
- PostgreSQL and Redis per project
- Next.js 16, React 19, Fastify 5, Drizzle 0.45, BullMQ 6

### Removed or replaced
- Landing page with plans, guided tour, and the pages status, logs, deployments and environment. Their
  content moved to the overview and the projects.
- Pages for members and invitations. The dashboard can only be opened on this computer, so other people
  could not use them. The API still supports them.
- Registration for everybody. The first account owns the installation (`ALLOW_REGISTRATION` changes that).
- Addresses such as `name.apps.platform.example.com`. Applications are at `name.localhost`.

---

## 2026-04-02

### Auth/Team Basics
- Added email+password authentication (bcrypt, 12 salt rounds)
- Added `POST /v1/auth/register`, `POST /v1/auth/login`, `POST /v1/auth/me/change-password` API endpoints
- Session tokens: 30-day API tokens labeled "Dashboard session"
- Redesigned sign-in page: email+password primary, API token secondary
- Added registration page at `/register`
- Added Change Password card to account settings
- Added Next.js middleware for route protection (unauthenticated → `/sign-in`)
- Added `InvalidCredentialsError` (401) and `EmailAlreadyRegisteredError` (409) domain errors
- Migration 0030: `password_hash` column on users table

### Docs Cleanup
- Rewrote `database-schema.md` to cover all 17 tables, 21 enums, relationships, and migration workflow
- Created `changelog.md` (this file)
- Removed obsolete audit docs (`code-health-audit.md`, `production-readiness-audit.md`, `ui-ux-audit.md`)
- Updated `roadmap.md` completion status

---

## 2026-04-01

### Code Health Audit — Batches A–F
- **Batch A**: Split monolithic `api.ts` (1308 lines) into 12 domain-specific API modules; deleted dead files (`.gitkeep`, `.tmp/`)
- **Batch B**: Decomposed `domains/page.tsx` (1574 → 200 lines) into 3 components + domain diagnostics helper library
- **Batch C**: Extracted ~3000 lines of pure helpers from `projects.service.ts` (3854 → 873 lines) into `project-domain-helpers.ts`
- **Batch D**: Split `projects.repository.ts` (1486 → 148 lines) into `ProjectDomainsRepository` and `ProjectMembersRepository`
- **Batch E**: Split `project-databases.service.ts` (1802 → 967 lines) into types + pure helpers modules
- **Batch F**: Collapsed 12 pass-through proxy factories and 11 wiring-only tests (23 files deleted) from worker

### Project Composition Model
- Added `PATCH /projects/:projectId` API endpoint with service removal guard
- Added project settings page with service editor (add/remove services, edit kind/exposure/runtime)
- Added `POST /projects/:projectId/deployments/all` deploy-all endpoint
- Added "Deploy All" button on project detail page (visible when >1 service)

---

## 2026-03-17

### Deployment/Auth/Config Hardening
- Hardened queued-deployment cancellation (fallback scan, stranded-record prevention)
- Hardened deployment creation follow-through (env decrypt failure → mark `failed`)
- Hardened worker state persistence (best-effort audit logging, event emission, route cleanup)
- Hardened cancellation finalization (runtime cleanup verification, `deployment.cancelled` event consistency)
- Fixed Fastify plugin scoping for auth-context and error-handler inheritance
- Strict boolean/numeric env parsing (`z.coerce.boolean()` → strict string parsing)
- Explicit dev-auth bypass boundaries (no longer grants access on malformed headers)
- `.env` loading alignment: repo-root first, app-local override, cwd-independent resolution
- Deterministic test env fixtures (no `.env` leakage into test suites)
- API startup/shutdown lifecycle hardening (telemetry cleanup, idempotent shutdown)
- Worker lifecycle hardening (idempotent ready handling, scheduler startup resilience)
- Overlap-safe polling for alert-monitor, worker background sweeps, and live-log SSE
- Timeout-bounded external calls (alert webhooks, Caddy admin, GCS token exchange — 10s)
- Normalized timeout/network failure messages across all outbound HTTP paths
- Per-item continuation across worker reconciliation/archive/cleanup sweeps
- Fixed route-level authorization (scope enforcement, membership-based access)
- Added comprehensive auth route test coverage (all API surfaces)
- Alert-monitor idempotent lifecycle, per-signal continuation, webhook cooldown
- Rate limiting: CORS 403, trusted-proxy support, preserved `429` status codes
- Dashboard resilience: partial-outage-aware loaders for projects, deployments, envs, tokens, logs
- Bounded dashboard server-side fetches with 10s timeouts
- Overlap-safe client-side polling, visibility-aware auto-refresh and live log streaming
- Cancellation UX: explicit `cancelling` badge across all deployment surfaces
- Redis queue URL strict parsing (integer database indexes only)

---

## 2026-03-14

### UI/UX Implementation Tranche
- Route architecture overhaul: project-scoped routes (`/projects/[id]/deployments`, `/domains`, `/databases`, `/members`, `/settings`)
- Component extraction: `ProjectSubnav`, `DeploymentStatusBadge`, `DeployLogViewer`, `FormSubmitButton`, `ConfirmSubmitButton`, `EmptyState`, `LiveDataUnavailableState`
- shadcn/ui adoption: Card, Button, Badge, Dialog, Input, Label, Select, Tabs, Tooltip
- Project domain management page with verification, TLS status, certificate chain, domain events
- Project members page with role management and invitation lifecycle
- Project databases page with health, backup, restore, service links, credentials, events
- Account settings page (profile and API tokens)
- Platform status page with deployment metrics, queue health trending, worker status
- Action feedback via `sonner` toasts with `showActionResult()` helper
- Deployment detail page with full lifecycle display
- Global deployments page with status/project filters
- Global environment shortcut page

---

## 2026-03-12

### Production Hardening Tranche
- Deployment concurrency invariant (single active deployment per project+service)
- Workspace/image/container cleanup after deployment failures
- Deployment state reconciliation sweep (stale `building`/`queued` recovery)
- Container health checks and runtime inspection
- Caddy reverse-proxy route management (add/remove on deploy/stop)
- Deployment lifecycle webhook delivery
- Operational alert monitor (queue depth, worker heartbeat, webhook cooldown)
- API health/metrics endpoints (`/health`, `/health/queue`, `/health/worker`, `/metrics/*`)

### Archive & Logging
- Deployment log archive builder (gzip-ndjson)
- Archive upload backend with provider abstraction (local, GCS, S3, Azure)
- Archive upload retry/backoff with configurable attempts
- Archive provider signing (pre-signed URLs)
- Archive lifecycle cleanup controls (retention, local delete after upload)
- Scheduled log archival sweep
- Compressed log export and download endpoints

### Token & Auth
- DB-backed API tokens with SHA-256 hash lookup, scopes, revocation, expiry
- Token lifecycle endpoints (create, list, rotate, revoke)
- Dashboard token management UX (copy-once reveal, rotate, revoke)
- Bearer auth boundary with scope enforcement

---

## 2026-03-11

### Foundation Slices
- DB migration workflow (Drizzle ORM, committed SQL migrations)
- Worker cleanup + idempotency guards
- Live log streaming (SSE endpoint, dashboard EventSource client)
- Structured logging (pino, request-id propagation)
- Bounded log retention policy
- Worker failure-class retry tuning
- CI checks pipeline baseline (typecheck, lint, test)
- Workspace type/build blockers resolved

### Dashboard Vertical Slices
- Deploy trigger page
- Environment variable editor
- Logs viewer with polling + deployment selector
- Environment project selector
- Project creation form

---

## 2026-03-08

### Initial Dashboard
- Dashboard deploy trigger vertical slice
- Dashboard env editor vertical slice
- Dashboard logs viewer vertical slice
- Dashboard logs polling + selector vertical slice
- Dashboard env project selector vertical slice
