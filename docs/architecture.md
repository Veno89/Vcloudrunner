# Architecture

One computer, Docker Compose, no orchestration framework. The decisions behind this and their reasons
are in the [plan](personal-hosting-plan.md#decisions).

## Parts

```
 Browser ──▶ 127.0.0.1:8000 ─┐                          ┌─▶ dashboard (Next.js)
 Browser ──▶ 127.0.0.1:80/443┼─▶ edge ─┐                ├─▶ api (Fastify) ──▶ postgres, redis
 Phone ────▶ :8100-8129 ─────┘         ├─▶ caddy ───────┤          │ queue        │ internal API
 Cloudflare ─▶ cloudflared ────────────┘    │           │          ▼              ▼
                                            │           │        worker ──▶ Docker
                                            └─▶ project networks ─▶ applications ──▶ apps-postgres
 Windows: folder helper ──▶ /agent/v1/* (outgoing calls only)
```

| Part | Task |
|---|---|
| `windows/` | Launcher (PowerShell 5.1) and folder helper (C# 5, compiled when it starts). Settings are in `%LOCALAPPDATA%\Vcloudrunner` |
| `apps/dashboard` | User interface. Talks to the API on the server side only |
| `apps/api` | Accounts, projects, settings, launch, backups, schedules. Has no access to Docker. Applies migrations when it starts |
| `apps/worker` | The only service with the Docker socket: builds, starts, routes, measures, copies data |
| `packages/project-analyzer` | Works out what a folder contains and writes the Dockerfile. Reads files, never runs them |
| `packages/shared-types` | Types, sealing of secrets, names of containers, networks and volumes, removal of secrets from logs |
| `edge` | Has the published ports and passes every connection on to Caddy (`apps/api/src/edge.ts`) |
| `postgres` | Data of the platform |
| `apps-postgres` | Databases of applications, a separate server |

## Listeners

Caddy has separate listeners, so opening one can never expose another. The worker renders the whole
configuration from the database and loads it through a Unix socket. It checks every few seconds
whether Caddy still runs it, and everything every 30 seconds.

| Port in Caddy | Published as | Serves |
|---|---|---|
| 8000 | `127.0.0.1:8000` | Dashboard, API tokens (`api.localhost`), folder helper |
| 8080, 8443 | `127.0.0.1:80`, `:443` | All applications as `<name>.localhost` |
| 8100-8129 | this computer only, until home-network access is on. `VCR_NETWORK_PORTS` | One application each |
| 8081 | not published | Public applications by their domain. The only one the tunnel may use |
| 8082 | not published | Scheduled requests and the check of the API whether applications answer, with a token |
| none | `127.0.0.1:5433` | `apps-postgres`, for database programs. `edge` asks the API for every connection and refuses it unless a person switched this on in the last 12 hours |

Listeners for this computer refuse requests that come from the networks of hosted applications.

The ports do not belong to Caddy itself. Caddy joins the network of every project, and after a restart
Docker Desktop leads published ports through any one of the networks of a container. Caddy would then
refuse everybody, and deleting that one project would cut off every address. `edge` only has the network
of the platform.

## Password in front of an application

For visitors from other devices and the internet, not on this computer. The page that asks for it comes from the API
(`apps/api/src/modules/access`), reached through one fixed address of the application. After that only Caddy decides:
it compares a cookie with a value that is derived from the platform key and the stored hash. So applications stay
reachable while the platform is updated, and a new password makes every earlier cookie worthless. Applications on the
home network share one address, so browsers send the cookies of one to all others. Caddy removes those of Vcloudrunner
before a request reaches an application, and leads `localhost:8100` to `name.localhost`, because `localhost` is the name
of the dashboard.

Attempts are counted per visitor and for all together (`attempt-limit.ts`). Behind the tunnel, Caddy takes the visitor
from `Cf-Connecting-Ip`, which only Cloudflare can set, and tells it to the application as `X-Forwarded-For`. In the home
network Docker Desktop hides who is asking, so all devices count as one.

## Isolation

- One Docker network per project (`10.213.x.0/24`). Only Caddy and `apps-postgres` are connected to it.
  A project with a database of an early version is also connected to `postgres`, where that database is.
  Restoring a backup of such a project creates its database on `apps-postgres`, which ends that exception.
- Applications have no published ports, limits for memory, processor and processes, no new privileges
  and reduced capabilities. Generated images run as an unprivileged user.
- **The wall to the home network** (`apps/worker/src/services/network-wall.ts`). Applications may answer, reach their own
  project and the internet, and nothing in a private range: not the home network, not this computer. Exceptions are
  per project (`projects.reaches_home`). The rules are one table of nftables, `inet vcloudrunner`, in the network where
  Docker itself works, on Windows inside the virtual machine of Docker Desktop. The worker writes it through a
  helper container with `NET_ADMIN` and the network of the host, first thing after its start and whenever something
  changed. The table is separate from the rules of Docker, so neither disturbs the other, and it does not touch the
  Windows firewall. It is gone after a restart of Docker, and then the worker starts again as well.
- Known limits: programs that run while an image is built use Docker's own network, which other software on the
  computer shares, so they are not behind the wall. Neither are applications in the seconds until the worker runs.
- The services of the platform have no more rights than they need (`docker-compose.yml`, checked by a test), except the
  worker: whoever controls Docker controls the computer.

## Secrets

- `ENCRYPTION_KEY` seals settings, database passwords, queued jobs and requests between API and worker
  (AES-256-GCM). Tokens between parts are derived from it.
- Build secrets are mounted while building and do not become part of an image, except settings that a
  framework builds into the website.
- Values that look like secrets are masked in logs.

## Deployment

See [deployment flow](deployment-flow.md).

## Changed settings

Every version stores two keyed hashes (`describeApplied` in `deployments.service.ts`): of what was built into it, and
of what it reads when it starts. When one differs from now, the project shows "Changes are waiting". If only the
second one does, the stored image is started again with the new values. The command before the start, usually database
migrations, runs then as well, because a new database may be among the changes.

Generated Dockerfiles copy the lists of packages first (`install-files.ts`), so Docker reuses installed packages while
these lists stay the same. Projects whose installation may need other files get all of them first, and if an
installation fails, it is tried once more that way.

## Notifications

The API looks for problems once a minute, right after it opened the page of every running application. Messages go to
the folder helper, and if wanted to a channel of ntfy or a webhook. They are tried again for an hour when there is no
internet. The folder helper itself reports when the platform does not answer for five minutes.

## Databases as files

The worker fills a new database as the user of the project, with `\restrict` of psql, so a file can neither start
programs nor reach another database. Then both names are exchanged in one transaction. The API makes a backup before.

## New commits for project folders

An update of a project from a folder carries `fetchChanges` for the folder helper (`Repository` in
`FolderHelper.cs`). It runs the Git program of the person in the folder, before the folder is copied:

- Only when the current branch follows an online one. Otherwise the folder is copied as before.
- `git fetch`, then `git merge --ff-only`. Files with unsaved changes, new files and ignored files are never
  overwritten. When both sides have commits of their own, nothing happens.
- Git stops halfway when a file is in use. The helper then sets back the files that were unchanged before, so
  the folder is never a mixture of two versions.
- Hooks are switched off, and a repository whose own settings can start programs is refused: before, a folder
  from somebody else could only run code inside a container.
- Any problem ends the update with `FETCH_FAILED`. The dashboard then offers `folderAsItIs`.
- Nothing is built when the running version is the same (`runsAlready` in `deployments.service.ts`): the checksum
  of the copied files, and a keyed hash of settings, databases, domains and services that is stored with every
  version. Settings count, because they only take effect with an update. `evenIfUnchanged` skips this.
- The helper asks every few seconds whether the update is still wanted. This also shows that it is still there.

## Assistant

```
 dashboard ──▶ api: state, logs, minus secrets ──▶ folder helper ──▶ claude -p, in a copy of the code
                                                                              │
 person confirms a card ◀── api: checks and describes each step ◀── answer, suggested steps, changed files
        │
        ├──▶ step: the ordinary API route, with the sign-in of the person
        └──▶ changed files: folder helper ──▶ project folder
```

Claude only suggests. The rule behind everything here: no text from a log, a file or Claude can change
anything without a click of the person on a card that says what happens.

- Claude Code runs on Windows, because that is where the person is signed in. The platform never sees
  the sign-in. It is the unmodified program, started by the folder helper.
- The API only supplies text and the id of a folder. The program, its arguments, its instructions
  (`windows/agent/assistant-instructions.txt`) and the form of its answer (`assistant-answer.schema.json`) are
  fixed in the helper: no commands, no web access, no MCP servers, no settings, hooks or skills, nothing stored.
- **Steps** (`apps/api/src/modules/assistant/assistant-actions.ts`): Claude names an action and its values. The
  API looks up what is meant, writes the card itself, and refuses what does not exist. Confirming sends the
  request of the matching button through the ordinary route with `app.inject` and the headers of the person, so
  permissions and validation are the same. A configuration that changed after the card was made is refused.
  To add an action, extend the schema there, the answer schema and the instructions. A test compares them.
- **Code**: the helper copies the text files of the project to `assistant/copies` in its own folder and starts
  Claude there with Read, Glob, Grep, Edit and Write. `--restricted` keeps these tools inside that folder.
  Secret files, ignored files and files that contain a key are not copied. The difference is stored in
  `assistant/changes`, and the platform only gets it for display. To apply it, the platform names the change,
  never its content. The helper then checks that every file is still as it was, that nothing leads out of the
  folder through a link, and writes all files or none. Undoing works the same way. The last 20 are kept.
- While Claude works, the helper asks every few seconds whether the answer is still wanted, and stops it if not.
- `ANTHROPIC_*` and `CLAUDE_*` variables are not passed on, and the helper checks the kind of sign-in,
  so a paid key is never used by accident.
- Secrets are removed from the finished text: values of all projects, database passwords, and what looks
  like a credential. When they cannot be loaded, nothing is sent. The logs of running applications come
  straight from Docker and are not cleaned anywhere else.
- Only the first account may ask, not even an administrator: a plan must not be used for other people.
- One conversation, in the memory of the API. The dashboard asks for news every two seconds.

## Backups

One file: a readable header, then a compressed tar archive in blocks of 1 MB, each sealed with
AES-256-GCM and bound to its position. The data key is stored twice in the header: sealed with a key
derived from `ENCRYPTION_KEY`, and sealed with a key derived from the recovery password (scrypt). See
`apps/worker/src/services/backup/archive.ts` for the exact format.

The API decides what belongs in a backup and creates the project of a restore. The worker copies: dumps
with the tools of the database server, files through a container that is never started, folder copies
from its volume. Both sides exchange short tasks that are asked for repeatedly, so nothing depends on a
long connection.

## GitHub

Private repositories need a GitHub App of your own, because the platform is not a hosted service:

1. On GitHub: Settings, Developer settings, GitHub Apps, New GitHub App. Permission *Contents: read*, no
   webhook, callback and setup address `http://localhost:8000/github/callback`.
2. Generate a private key and a client secret.
3. Add `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and
   `GITHUB_APP_PRIVATE_KEY` (one line, line breaks as `\n`) to
   `%LOCALAPPDATA%\Vcloudrunner\vcloudrunner.env` and restart.

## Settings of the platform

The launcher creates `vcloudrunner.env`. Useful optional values:

| Name | Meaning |
|---|---|
| `DEPLOYMENT_CONCURRENCY` | Builds at the same time, 1 by default |
| `ALLOW_REGISTRATION` | `true` lets further people register |
| `LOG_LEVEL` | `debug` for more details |
| `VCR_DASHBOARD_PORT`, `VCR_APPS_PORT`, `VCR_APPS_HTTPS_PORT`, `VCR_DATABASE_PORT` | Ports on this computer |
| `VCR_NETWORK_PORTS` | Ports for other devices, for example `8200-8229` |
| `VCR_UPDATE_CHECK` | `false` stops asking GitHub for new versions |

All variables with their defaults are in `apps/api/src/config/env-core.ts` and
`apps/worker/src/config/env-core.ts`.

## API

Everything the dashboard does is available as an API at `http://api.localhost:8000/v1`, with a token
from Settings, API tokens.
