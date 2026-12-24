# Personal hosting: audit and implementation plan

Goal: `SELECT A FOLDER → REVIEW → DEPLOY → OPEN APPLICATION` on one Windows laptop, with no
terminal, configuration files or Docker knowledge needed.

This file is the hand-over document. It holds the audit, the decisions behind the design and the
state of each phase. Update the **Progress** section when a phase changes.

## Audit (2026-12-23, commit 552b447)

Everything below was checked against the code, not the README.

### Reliable and reused

- Fastify API: layering, error mapping, API tokens with scopes, encrypted environment variables.
- BullMQ deployment queue, job processor with cancellation and failure classification.
- PostgreSQL schema and migrations, project services model, managed PostgreSQL provisioning.
- Dashboard authentication, session handling, component library, log streaming.
- Log retention and archiving, worker heartbeat, stuck-deployment recovery.

### Broken or missing

| # | Finding | Effect |
|---|---------|--------|
| 1 | A running service cannot be redeployed (`createIfNoActiveDeployment` counts `running` as active) | Every update needs a manual stop, so every update is downtime |
| 2 | Rollback stops the live app, then rebuilds the *latest* branch commit; `commitSha` is never used | Rollback does not roll back |
| 3 | `running` is set as soon as `docker start` returns | Crashing apps are reported as running |
| 4 | Stopping an app deletes its container; there is no start or restart | "Stop" is not reversible without a rebuild |
| 5 | Build output is never captured, and `execFile` fails after 1 MB of output | Failed builds cannot be diagnosed; verbose builds fail for no visible reason |
| 6 | There are no runtime logs, only deployment status messages | Running apps cannot be debugged |
| 7 | Caddy routes live only in Caddy's memory | All app addresses disappear when Caddy restarts |
| 8 | On worker start, any app whose container is not up yet is marked failed and its route deleted | A laptop restart can take every app down permanently |
| 9 | No platform service has a restart policy | The platform does not come back after a restart |
| 10 | Internal services never get a container record | Workers and private APIs cannot be stopped |
| 11 | `begin`/`commit` are sent through a connection pool | The "transaction" can span connections and leave locks behind |
| 12 | The API removes domain routes under an id the worker never uses | A removed custom domain keeps serving |
| 13 | Generated Dockerfiles only suit npm projects with a lockfile and a `dist` folder | Next.js, pnpm, yarn, TypeScript servers and static sites fail |
| 14 | Only Git sources exist | No local-folder deployment |
| 15 | API tests hang without Redis, 14 tests fail, about 90 worker tests never run on Linux, CI runs no tests | Regressions are invisible |

### Security and data-loss risks

| # | Finding | Severity |
|---|---------|----------|
| S1 | Hosted apps join the platform network, so they can reach the unauthenticated Caddy admin API, the platform database and Redis | Critical |
| S2 | Every app is published on a random port on *all* interfaces | High |
| S3 | PostgreSQL, Redis and the Caddy admin API are published on all interfaces | Critical |
| S4 | Anyone who can open the dashboard can register an account | High |
| S5 | Managed app databases share a server with the platform's own database | High |
| S6 | Deployment jobs store decrypted secrets and Git tokens in Redis | Medium |
| S7 | Losing `.env` loses the encryption key; nothing prevents generating a new one over existing data | High |
| S8 | The API process has no Docker access; only the worker holds the socket | Good, kept |

### What stops Windows and beginners today

A hand-written `.env`, Node.js on the host to run migrations, a restart after migrating, editing the
hosts file, `nip.io` names that many home routers block (DNS rebinding protection) with certificate
warnings, and no way to use a project that is not on GitHub.

### Real workloads (read-only inspection)

- **Veno Foundry**: Next.js 16, npm, no database. Sends `upgrade-insecure-requests`, which breaks
  plain-HTTP home-network access unless the proxy removes it.
- **Kvarterio**: Next.js 16 with Prisma 7 and PostgreSQL. `engine-strict` with Node 22.15 and npm
  11.6, so detected versions must be honoured. Uses `prisma migrate deploy`, local upload storage,
  SMTP, and two *Netlify scheduled functions* that must be replaced by scheduled HTTP calls. They
  refuse non-HTTPS targets.
- **Everlasting Oblivion**: a Vite/Phaser client next to a Dockerfile with three targets and a
  hardened Compose stack (PostgreSQL, Redis, profile, director, expedition servers) using WebSocket
  and a UDP data-channel port. A Dockerfile-first detector would deploy the wrong thing: the person
  has to be offered a choice. HTTP tunnels cannot carry its UDP traffic.

## Decisions

1. **Docker Compose on Docker Desktop (WSL2)** stays the foundation. No desktop framework.
2. **PowerShell launcher** (Windows PowerShell 5.1, present on every Windows 10/11). Nothing else to
   install besides Docker Desktop.
3. **Folder helper on the host**. A browser cannot read arbitrary folders, and Docker bind mounts of
   Windows paths are unreliable for drives plugged in after WSL starts. The launcher starts a small
   helper that only makes *outgoing* calls to the platform. It opens the native folder picker and
   sends a filtered copy of a folder the person picked. It never listens on a port, and it only
   accepts folder ids it created itself from that picker, so neither a web page nor a compromised
   container can make it read another path.
4. **Immutable snapshots**. Each folder deployment stores a compressed copy, so apps keep running
   and can be rebuilt after the folder is moved or the drive is unplugged.
5. **`http://<app>.localhost`** as the automatic address. Browsers resolve `*.localhost` to the same
   computer without DNS and treat it as a secure origin. Home-network access uses a port per app.
6. **Declarative routing**. The worker renders the whole Caddy configuration from the database and
   re-applies it when it drifts. The admin API is a Unix socket only the worker can reach. The
   dashboard, local apps, home-network apps and public apps are separate listeners.
7. **One network per project**. Only Caddy and the app database server join it.
8. **Separate PostgreSQL server for apps**.
9. **Replace, then retire**. A new version must answer before traffic moves and the old one stops.
   Services with persistent storage stop the old version first, because two copies must not write to
   the same files. Images of recent versions are kept, so a rollback restarts the real old version.
10. **Published ports belong to a service with one network** (`edge`). Docker Desktop leads the ports of a
    container through any one of its networks after a restart, and the proxy has one network per project.
11. **The worker stays the only privileged component**, with a narrow authenticated internal API
    keyed by deployment id. Nothing exposes Docker itself.

## Phases

| Phase | Scope | Accepted when |
|-------|-------|---------------|
| 0 | Audit, trustworthy tests | All suites pass without Redis or a database, and CI runs them |
| 1 | Windows foundation, network isolation, secure defaults | One action installs, starts and opens the dashboard; running it again changes nothing |
| 2 | Local folder deployment | A folder deploys, opens, redeploys and rolls back; it survives the folder disappearing |
| 3 | Dashboard simplification | The overview answers the five questions in the brief; failures explain themselves |
| 4 | Compatibility | Static, Vite, Next.js, Node API, WebSocket, database, storage and multi-service apps verified |
| 5 | Reliability and resources | Restarts reconcile; limits, usage and safe cleanup work |
| 6 | Backup and recovery | Back up, verify, restore into a separate database, move computers |
| 7 | Home network and public access | Visibility levels enforced structurally |
| 8 | Automation and polish | Git push deploys, schedules, notifications |

## Progress

- **Phase 0**: done.
- **Phase 1**: done. Windows launcher (`Vcloudrunner.cmd`, `windows/`), automatic secrets, ports,
  migrations and health checks; loopback-only ports; separate networks and application database
  server; owner-only sign-up; readiness checks, replace-then-retire, real rollback, start/stop,
  build and runtime logs, reconciliation after restarts. The folder helper and the import, analysis
  and launch API are included as well.
- **Phase 2**: done. Choose a folder, review, deploy, open, update, change folder, roll back.
- **Phase 3**: done. Overview, projects, databases and settings; guided review; plain-English status
  and failure explanations; versions, logs, storage, access and configuration per project. Removed:
  the landing page with plans, the guided tour, and the separate status, logs, deployments and
  environment pages, whose content moved into the overview and the projects.
- **Phase 4**: done. `tests/e2e` proves static sites, Vite, Next.js, Node APIs, WebSockets, PostgreSQL,
  several services, storage and broken updates against a real installation. Veno Foundry, Kvarterio
  and the Everlasting Oblivion client deploy without changes. Optional HTTPS on this computer and
  verified database connections for projects that insist on them.
- **Phase 5**: done. Tested: a memory-hungry application is stopped alone, a killed deployment
  service continues its build, and the proxy, the platform database and the queue may restart.
  Resource history, disk usage, daily removal of leftovers, warnings before a deployment.
- **Phase 6**: done. Encrypted backups with a test restore of every database, schedule with catch-up,
  retention, copies in a folder of the person, restore as a separate project, recovery password. Moving
  to an installation with new keys was tested with Kvarterio: 55 tables and all rights arrived.
- **Phase 7**: done, except for a connected tunnel, which needs an account and a domain. Home-network
  access was checked through a real network address: one opened application answers, nothing else does.
- **Phase 8**: done. Scheduled requests (with the three cron addresses of Kvarterio), automatic updates from
  Git, Windows notifications, Redis per project, current versions of the frameworks, documentation.

An installation of the original version was taken over in a test: account and password, settings, projects
and an application database were kept and usable.

### Open

- What [Windows verification](windows-verification.md#still-open-on-the-laptop) lists as open: a Cloudflare tunnel,
  sleep, online-only OneDrive files.
- zod 4 (the installed version 3 has a known problem with very large requests, which the API limits to 1 MB).
- The server part of Everlasting Oblivion needs UDP, which neither the proxy nor a tunnel carries.
- Django and FastAPI projects are detected, but were not tested end to end. Flask was.

