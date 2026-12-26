# Backups of the database

Projects, their databases, files and settings are covered by the [backups of the dashboard](backups.md).

The database of the platform itself (accounts, tokens, history) is not needed for a restore. The
launcher saves a copy in `%LOCALAPPDATA%\Vcloudrunner\backups` before every update. To make one by hand:

```powershell
docker exec vcloudrunner-postgres-1 pg_dump -U postgres -Fc -f /tmp/platform.dump vcloudrunner
```

```powershell
docker cp vcloudrunner-postgres-1:/tmp/platform.dump .\platform.dump
```

It can only be used together with the settings file of the same installation, because secrets in it are
sealed with `ENCRYPTION_KEY`.

## Putting a copy back

Only needed when the database itself is damaged. For a version of Vcloudrunner that causes trouble, type `back` in
the launcher instead: that keeps the data.

**Everything that happened after the copy is lost:** projects, versions and settings that were added since. The
applications themselves keep their databases and files. Make a new copy first, as above. Then, with the name of the
copy that you want back:

```powershell
docker stop vcloudrunner-api-1 vcloudrunner-worker-1
```

```powershell
docker cp "$env:LOCALAPPDATA\Vcloudrunner\backups\platform-before-update-20261226-120000.dump" vcloudrunner-postgres-1:/tmp/platform.dump
```

```powershell
docker exec vcloudrunner-postgres-1 dropdb -U postgres --force vcloudrunner
```

```powershell
docker exec vcloudrunner-postgres-1 createdb -U postgres vcloudrunner
```

```powershell
docker exec vcloudrunner-postgres-1 pg_restore -U postgres -d vcloudrunner /tmp/platform.dump
```

Then choose **Start** in the launcher. These steps were not tried on a real installation yet.
