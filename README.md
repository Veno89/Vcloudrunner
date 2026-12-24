# Vcloudrunner

Runs your own websites, apps and games on your own Windows computer.

**Select a folder → review → deploy → open the application.**

You choose the folder of a project. Vcloudrunner works out what it is, builds it, gives it a
database if it needs one, starts it and shows you the address. Updating, going back to an older
version, backups, and opening an application to your home network or the internet work the same way:
in a dashboard, without commands.

- [Quick start](docs/quick-start.md): from nothing to a running application
- [User guide](docs/guide.md): everything you can do, explained step by step
- [Backups and moving to a new computer](docs/backups.md)
- [When something does not work](docs/troubleshooting.md)

## What runs on it

| Kind of project | Support |
|---|---|
| Websites (HTML, Vite, React, Vue, Svelte, Astro, Phaser games) | Built and served |
| Next.js, Express, Fastify, NestJS and other Node.js servers | npm, pnpm, yarn and bun, with the versions the project asks for |
| WebSocket servers | Connections stay open while other projects are deployed |
| Python | Flask is tested. Django and FastAPI are recognised, but not tested yet |
| Anything with a Dockerfile, or a finished Docker image | Yes |
| PostgreSQL and Redis | Created with one click, separate for each project |
| Several services in one project, background workers | Yes |

An [assistant](docs/guide.md#asking-the-assistant) in the dashboard can explain and fix problems with your own Claude plan. It suggests each step, and nothing changes until you confirm it.

## What it is not

- It does not replace a data center. When the computer sleeps, is switched off or loses its internet
  connection, your applications cannot be reached.
- It is made for one person or household, not for hosting projects of strangers. Applications are
  separated from each other and from the platform, but they share one computer.
- Updates are nearly free of interruptions, not completely: a connection that is opened at the exact
  moment of a change can be cut off. Projects that store files pause for a few seconds.

## For developers

The platform is a TypeScript monorepo: a Next.js dashboard, a Fastify API, a worker that controls
Docker, PostgreSQL, Redis and Caddy. See [architecture](docs/architecture.md),
[database schema](docs/database-schema.md) and the [plan and progress](docs/personal-hosting-plan.md).

```bash
npm install
npm run lint
npm run typecheck
npm test
```

`npm test` needs neither Docker nor a database. `npm run test:windows` tests the launcher and the folder
helper on a Windows computer and changes nothing on it. The end-to-end tests run against a real installation
and create and remove projects whose names start with "e2e". Use a separate test installation:

```bash
pwsh -File windows/Vcloudrunner.ps1 start -NoHelper -NonInteractive
```

```bash
npm run test:e2e
```

The launcher also works on Linux with PowerShell 7. What was confirmed on a real Windows computer, and
what was not, is listed in [Windows verification](docs/windows-verification.md).
