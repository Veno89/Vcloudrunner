# Deployment flow

1. **Source.** For a folder, the helper sends a compressed copy. The API filters it (ignore rules,
   private files, unsafe entries), stores it as a snapshot and analyses it. Git and image projects start
   with step 2.
2. **Queue.** The API creates a deployment per service and puts a job with sealed settings into the
   queue. A service can only have one active deployment.
3. **Room.** Below 2 GB of free disk space the job is refused.
4. **Image.** The worker unpacks or clones, detects the type if necessary, writes a Dockerfile unless the
   project uses its own, and builds with BuildKit. Finished images are only downloaded.
5. **Start.** The new container joins the network of its project. A service with stored files stops its
   old version first. A command such as `prisma migrate deploy` runs before the application starts.
6. **Check.** The application has to answer. A container that stops, restarts or runs out of memory fails
   the deployment. The old version keeps running, or is started again.
7. **Switch.** Caddy leads to the new container, then the database records it as the current version, then
   the old container is stopped and removed.
8. **Keep.** The last three versions stay available. Going back starts the stored image. Nothing is built,
   and the database is not changed.

If the worker or the computer stops in between, the job continues after about 30 seconds. Every 30
seconds the worker compares Docker with the database: it starts what should run, removes containers of
replaced versions, and never starts what a person stopped.

Cancelling works while a deployment waits or builds.
