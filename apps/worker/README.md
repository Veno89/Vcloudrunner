# Worker

The only part with access to Docker. It takes deployments from the queue and answers short, authenticated requests of
the API (`src/services/internal-api.ts`). Everything is created and connected in `src/composition.ts`.

| Folder or file in `src` | Task |
|---|---|
| `workers/` | A deployment from the queue to a running application |
| `services/runtime/` | Building images, starting and inspecting containers |
| `services/runtime-reconciler.ts` | Every 30 seconds: compares Docker with the database and repairs differences |
| `services/runtime-control.ts` | Start, stop, logs and measurements |
| `services/ingress/` | The configuration of Caddy, rendered from the database |
| `services/backup/` | Dumps of databases, copies of files, the format of backup files |
| `services/storage-maintenance.ts`, `version-retention.ts` | Disk usage, removal of what nothing needs any more |

See [architecture](../../docs/architecture.md) and [development](../../docs/development.md).
