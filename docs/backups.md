# Backups and moving to a new computer

- [Set it up once](#set-it-up-once)
- [What is in a backup](#what-is-in-a-backup)
- [Restoring a project](#restoring-a-project)
- [Moving to a new computer](#moving-to-a-new-computer)
- [After a broken disk](#after-a-broken-disk)
- [Practise once](#practise-once)

## Set it up once

Open **Backups** in the dashboard.

1. **Automatic backups:** switch them on and choose a time. If the computer is off then, the backup is
   made as soon as it is on again. A failed backup is tried twice more, an hour apart.
2. **Backup folder:** choose a folder on an external drive, or a folder that OneDrive or a similar
   service synchronises. Each new backup is copied there. If the drive is not connected, copying is
   tried again later and the overview tells you. If the drive is full, the oldest copies of automatic
   backups are deleted to make room. The newest copy and backups you made yourself stay.
3. **Recovery password:** set one, write it down and keep it away from the computer. Without it,
   backups can only be opened by the installation that made them. Nobody can restore this password.

A backup that only exists on the same disk helps against mistakes, not against a broken disk.

## What is in a backup

For each project: the PostgreSQL databases, the folders that are kept between updates (with Redis and
SQLite data), all settings and secrets, scheduled tasks, and the copy of the project folder.
That copy has what is needed to run the project, see [what is left out](guide.md#adding-a-project).

Not included: your Vcloudrunner account, older versions, logs, and domains, because a domain can only
lead to one place at a time. For projects from Git, the address of the repository is stored, not the
code.

Every backup is one file, always encrypted. After it is made, Vcloudrunner reads it back and restores
every database into a temporary one. Only then does it count as good.

While files are copied, the application pauses, so that files fit together. This usually takes
seconds, and longer for many gigabytes. Projects without such folders are not paused.

## Restoring a project

1. Open **Backups** and choose a backup.
2. Choose **Restore** next to the project and keep the suggested name.
3. Open the restored project and look at it.

A restore never overwrites anything. You always get a separate copy with its own address, database and
files. If the copy is the right one, delete the original, or keep both.

Scheduled tasks of the copy are switched off, so that it does not send mails next to the original.
Switch them on under **Automation** when you decide for the copy.

If you only need some data back, restore the copy, take the data out of it and delete it.

## Moving to a new computer

On the old computer:

1. Set a recovery password if there is none.
2. Choose **Back up now**.
3. Wait until the backup says *Copied to the backup folder*, or make sure that the file with the ending
   `.vcrbackup` is on a drive you can connect to the new computer.

On the new computer:

1. Install Docker Desktop and Vcloudrunner as described in the [quick start](quick-start.md) and create
   your account.
2. Open **Backups**, choose **Open backup file** and select the file.
3. Enter the recovery password of the old computer.
4. Open the backup and restore the projects one after the other. On an empty installation they keep
   their names and addresses.
5. For updates from a folder, choose the folder once more: open the menu (⋯) of the project and select
   **Change folder and update**.
6. If you use your own domains: switch on internet access with a new token, set the projects to
   *Internet* and add the domains.
7. Switch on scheduled tasks and automatic backups, and set a recovery password on this computer.

Keep the old computer until everything works.

## After a broken disk

The same steps as for a new computer, with the newest file from your backup folder.

If Docker was reset or its data is gone, but Windows still works: open Vcloudrunner, choose
**Uninstall** and type DELETE when asked, then install again and open the backup file. Do this only
after you have made sure that the file is in your backup folder.

## Practise once

Restore one project while everything works, look at the copy and delete it. It takes five minutes, and
you know that your backups, your password and these steps are right.
