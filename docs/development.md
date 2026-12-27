# Development

For people and AI tools that change Vcloudrunner. How the parts work together is in [architecture](architecture.md),
the way of a deployment in [deployment flow](deployment-flow.md), the tables in [database schema](database-schema.md).

## Layout

| Folder | Content |
|---|---|
| `apps/dashboard` | Next.js 16, React 19, Tailwind. Talks to the API on the server side only |
| `apps/api` | Fastify 5, Drizzle, BullMQ. No access to Docker |
| `apps/worker` | Builds, starts, routes, measures, copies. The only part with the Docker socket |
| `packages/project-analyzer` | Works out what a folder contains, writes the Dockerfile |
| `packages/shared-types` | Types, sealing of secrets, names and labels |
| `windows/` | Launcher (Windows PowerShell 5.1) and folder helper (C# 5) |
| `tests/` | End-to-end tests, tests of the launcher |

Node.js 22 or newer, npm workspaces, ES modules everywhere.

## Commands

```bash
npm install
npm run lint
npm run typecheck
npm test
npm run build
npm run test:windows
```

`npm test` needs neither Docker nor a database server. `npm run test:e2e` needs a running test installation, see the
[README](../README.md#for-developers). After changing code, choose **Update** in the launcher: a normal start does not
rebuild.

## Conventions

- **API:** `modules/<name>/` has `*.routes.ts` (checks the request with zod, then the rights), `*.service.ts` (the work)
  and, where it helps, `*.repository.ts` (queries). Errors are classes in `server/domain-errors.ts`. Answers are
  `{ data }` or `{ code, message }`. A route calls `requireActor`, `requireScope` and `ensureProjectAccess`.
- **Worker:** plain classes, created once and connected in `composition.ts`.
- **Dashboard:** pages load through `lib/hosting-api.ts`. Changes are server actions that use `runAction`
  (`lib/action-result.ts`) and return a result. Never call `redirect()` inside `try`: it works by throwing, so the
  `catch` turns a success into an error message.
- **Imports** end in `.js` in the API, the worker and the packages, and use `@/` in the dashboard.
- **Settings** are read once in `config/env-core.ts`. A new one that the installation needs also goes into
  `docker-compose.yml`.
- **Words** in the app and the guides are for people who do not program: what happened, why, what to do.

## Security checks

`.github/workflows/security.yml` looks for known holes every Monday: in the packages that run (`npm audit`) and in all images
(`scripts/scan-images.sh`). GitHub sends an email when an own part has a serious one that can be fixed. Holes in the
ready-made images (PostgreSQL, Redis, Caddy, cloudflared) are only listed, because their publishers have to fix them.
GitHub switches the check off when nothing happened in the repository for 60 days. Its results never keep the launcher from installing a version: jobs whose name
starts with `security` are left out there (`Get-VcrNewestVersion`, `update-check.service.ts`).

The building blocks of the workflows are fixed to one exact version. Change the comment behind it as well.

## Rules that are easy to break

- Only the worker may use Docker. The API reaches it through `apps/worker/src/services/internal-api.ts`, by the id of
  a deployment, never by the name of a container.
- Never publish a port on all interfaces. `docker-compose.yml` binds to `127.0.0.1`. Published ports belong to `edge`,
  which stays in one network only. With several, Docker Desktop answers 403 everywhere after a restart.
- Never change routes in Caddy by hand. They are rendered in `apps/worker/src/services/ingress/caddy-config.ts`.
- Names of project networks have to sort after `vcloudrunner-platform`, or attaching Caddy interrupts all ports.
- Remove only what carries the labels in `DOCKER_LABELS`, or the label of this compose project. Volumes with
  `app-data` belong to the person.
- Never change a migration that was released. Change `src/db/schema.ts` and run
  `npm --workspace @vcloudrunner/api run db:generate`. A test compares both.
- The version before a migration has to work with the database after it, because `back` in the launcher returns to the
  earlier program and keeps the data. So add columns with a default, and remove them one version later.
- The launcher has to work in Windows PowerShell 5.1 and in plain ASCII. `FolderHelper.cs` is limited to C# 5.
- Database errors arrive wrapped: use `violatesConstraint` in `db/errors.ts`, never `error.code`.

## Tests

- They are next to the code: `name.test.ts`. API, worker and packages use `node:test`, the dashboard uses `vitest`.
- Queries and constraints are tested against a real PostgreSQL inside the test process (`src/test/database.ts`), not
  against made-up answers. Requests sign in with `src/test/sign-in.ts`.
- A test says what a person or another part can rely on. Test the behaviour, not which method was called.
- GitHub runs everything on each push. It also builds the images, starts the whole platform on Linux and runs the
  end-to-end tests. **Update** in the launcher only installs versions that passed.

## Rules of the owner

- Do not push without explicit approval. Do not commit secrets.
- Ask before installing software, changing Windows, firewall, power or router settings, or deleting data.
- Never use Docker-wide cleanup commands. Never change or delete project folders. Test with throwaway projects.
- Never create a test account or run the end-to-end tests on the real installation.
- Never report something as working that was not seen working.
