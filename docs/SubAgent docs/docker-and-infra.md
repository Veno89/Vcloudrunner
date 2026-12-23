# Docker and Infrastructure

Reference for work on Docker, Compose, Caddy, networking or containers. The current description is in
[architecture](../architecture.md) and [deployment flow](../deployment-flow.md).

Rules that are easy to break:

- Only the worker may use Docker. The API reaches it through `apps/worker/src/services/internal-api.ts`,
  by the id of a deployment, never by the name of a container.
- Never publish a port on all interfaces. `docker-compose.yml` binds to `127.0.0.1`.
- Never change routes in Caddy by hand. They are rendered in
  `apps/worker/src/services/ingress/caddy-config.ts` and overwritten otherwise.
- Names of project networks have to sort after `vcloudrunner-platform`, or attaching Caddy interrupts
  all published ports.
- Remove only what carries the labels in `DOCKER_LABELS`. Volumes with `app-data` belong to the person.
- Never change a migration that was released. Add a new one.
