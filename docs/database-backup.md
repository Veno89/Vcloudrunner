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
