# User guide

- [Starting and stopping](#starting-and-stopping)
- [Adding a project](#adding-a-project)
- [Settings and secrets](#settings-and-secrets)
- [PostgreSQL](#postgresql)
- [Redis](#redis)
- [Files that have to be kept](#files-that-have-to-be-kept)
- [Updating a project](#updating-a-project)
- [Changing where a project comes from](#changing-where-a-project-comes-from)
- [Reading logs](#reading-logs)
- [Going back to an older version](#going-back-to-an-older-version)
- [Opening an application on your phone](#opening-an-application-on-your-phone)
- [Opening an application to the internet](#opening-an-application-to-the-internet)
- [Scheduled tasks and automatic updates](#scheduled-tasks-and-automatic-updates)
- [When something goes wrong](#when-something-goes-wrong)
- [Asking the assistant](#asking-the-assistant)
- [Memory and disk space](#memory-and-disk-space)
- [Updating Vcloudrunner](#updating-vcloudrunner)
- [Removing Vcloudrunner](#removing-vcloudrunner)
- [What is protected, and what is not](#what-is-protected-and-what-is-not)

Backups have [their own page](backups.md).

## Starting and stopping

| You want to | Do this |
|---|---|
| Start and open the dashboard | Double-click **Vcloudrunner** on the desktop |
| Stop everything | Start menu, **Stop Vcloudrunner** |
| Check, repair, update | Start menu, **Vcloudrunner - More actions** |

**Starting by itself.** In "More actions", choose *Start automatically after signing in*. Docker
Desktop belongs to your Windows account, so nothing runs before you sign in. After a restart or a
Windows update, sign in once and everything comes back.

**A laptop as a server.** While it sleeps, applications cannot be reached. Windows decides about that
under Settings > System > Power. Vcloudrunner does not change it for you.

Applications that you stopped yourself stay stopped after a restart. All others start again.

## Adding a project

**From a folder** is the simplest way. Vcloudrunner copies the files it needs and leaves these out:
`node_modules`, Git history, build results, everything your `.gitignore` excludes, and private files
such as `.env` and key files. If your own `Dockerfile` builds the project, updates also leave out
folders that your `.dockerignore` names.

The application keeps running if you later move the folder, delete it or unplug its drive. You only
need the folder again for the next update.

**From Git.** Enter the address of a repository. For private repositories on GitHub, connect GitHub
under Settings. That needs a GitHub App, see [architecture](architecture.md#github).

**From a Docker image.** For finished programs such as `ghost:5-alpine`. Only use images you trust.

**If several things are found**, for example a game and its server, you choose what should run. The
first web page gets the address. Everything else is only reachable inside the project.

**Development or production?** Vcloudrunner always builds the finished version of a project, never the
development server. Differences to `npm run dev` on your computer are normal: settings can be
required, and error pages show less.

## Settings and secrets

Settings are the values that a project reads from its `.env` file. In the review and later under
**Settings** of the project you can:

- take over values from the `.env` file in the folder. They never leave this computer.
- let Vcloudrunner create secure random values for secrets
- enter values yourself, or import a whole `.env` file

All values are stored encrypted.

**After a change,** the project shows **Changes are waiting** until you choose **Apply now**. Most values take effect
with a restart, which takes a few seconds. Only what becomes part of the application itself needs a new build, for
example public values or another build command. Unfinished work in your folder is not published by this.

Settings whose names start with `NEXT_PUBLIC_`, `VITE_` or `PUBLIC_` become part of the website.
Everyone who opens it can read them. Never put a password there.

`localhost` in a setting means something else inside an application: the application itself, not your
computer. Vcloudrunner points this out and replaces the addresses it knows.

## PostgreSQL

If a project needs a database, leave **Create a PostgreSQL database** switched on in the review.
A database, a user and a password are created, and the application receives the address as
`DATABASE_URL`. You can add one later under **Data**.

If the project has database migrations (Prisma, Drizzle), they run before each new version starts. If
one fails, the new version is not used and the old one keeps running.

**Going back to an older version does not undo changes to the database.** Before an update that
changes the database, make a backup.

**Moving existing data in and out:** open **Data** and the menu (⋯) of the database.

- **Download a copy** saves everything as one SQL file.
- **Fill from a file** replaces everything in the database by the contents of a file: SQL, SQL with gzip, or a dump of
  `pg_dump`, DBeaver or pgAdmin. A backup is made first. The file goes into a new database, which only takes the
  place of yours when everything in it worked. The application is started again afterwards.

**Looking into it with a program** such as DBeaver or pgAdmin: under **Data**, open **Connect a database program** and
switch it on. Programs on this computer can then connect to `localhost` with the port that is shown. The menu of the
database shows the user and the password. It switches itself off after 12 hours, and other devices can never connect.

## Redis

Some applications use Redis for queues, sessions or caches. Leave **Create a Redis server** switched
on in the review, or choose **Add Redis** later under **Data**. The application
receives the address as `REDIS_URL`. Each project has its own Redis. It saves its data at least once a minute, so a
power cut costs the changes of the last minute.

## Files that have to be kept

Everything an application writes is lost with the next update, except in folders you name. Typical
examples are uploads, game saves and SQLite databases.

Vcloudrunner recognises SQLite databases and folders that a setting such as `UPLOAD_DIR` names. Add others
under **Settings**, for example: name `uploads`, folder `/app/uploads`. Projects always live in `/app`.

Under **Data**, **Show files** lists what is in these folders. You can download files and add new ones. Stop the
application first when you replace a file that it is using.

Projects with such folders pause for a few seconds during an update, because two versions must not
write to the same files.

## Updating a project

1. Change your project as usual.
2. Open it in the dashboard and choose **Update**.

A box below the button then says what happened, and stays until you close it:

- **New changes were added**: how many commits and files came from the online repository, and whether the new
  version runs.
- **Already up to date**: the running version has exactly the same files and settings, so nothing was built.
  **Update anyway** builds it all the same.
- Or the reason why it did not work, and what you can do.

**If the folder belongs to a Git repository,** for example one on GitHub, **Update** first gets new commits
into the folder. So when somebody pushed something from another computer, one click is enough. This needs
[Git for Windows](https://git-scm.com/download/win) and uses the sign-in that Git has saved. If there is none, a
window of Git may ask you to sign in.

Your own work in the folder is never overwritten. If the new commits do not fit, or GitHub cannot be reached,
nothing is changed and nothing is updated. You see the reason and can choose **Try again** or **Update with the
folder as it is**. Only the branch that is open in the folder is updated, and only if it also exists online.

The new version has to start and answer before visitors reach it. If it does not, you see the reason
and the previous version keeps running.

An update only downloads the packages of your project again when their list has changed. **Rebuild without cache** in the menu (⋯) next to Update helps when an update seems to have no effect.

## Changing where a project comes from

Under **Settings**, **Source**: another branch, a repository that moved, or a newer version of a Docker image, for
example `ghost:6-alpine` instead of `ghost:5-alpine`. Make a backup before you change to a new main version. Then
choose **Apply now**.

## Reading logs

**Logs** shows what the application writes. **Problems only** leaves out the rest. **Version before** shows the last
messages of the version that was replaced, which often contain the reason for a problem. The arrow downloads
everything as a text file.

If an application consists of several parts, each one has its own menu (⋯) on the overview: start, stop, restart.

## Going back to an older version

Open **Versions** and choose **Go back to this version**. It takes a few seconds, because the last
three versions are stored. Settings and database contents stay as they are now.

## Opening an application on your phone

This works for devices that use the same router.

1. Start menu, **Vcloudrunner - More actions**, choose **Home network**. Needed once.
2. In Windows Settings, open Network & internet, choose your connection and set it to
   **Private network**.
3. In the project, open **Access**, choose **Home network** and save.
4. Point the camera of your phone at the code, or open the address next to it, for example
   `http://192.168.1.20:8100`.

If Windows Security asks about Docker Desktop, allow it for private networks. Vcloudrunner does not
change your firewall.

Only applications you open this way can be reached. The dashboard never can. If the application has no sign-in of its
own, set a **password** on the same page. Other devices then have to enter it once, and stay signed in for 90 days.
This computer never needs it.

Browsers treat these addresses as insecure, so the camera, the microphone and some other functions do
not work there. They do work on this computer and through the internet address.

## Devices in your home

An application can reach the internet and its own database, but no other device in your home and no program on this
computer. So if somebody breaks into it, they do not get to your computers, your router or your network drive.

Some applications need such a device: a printer, a network drive, a lamp, or a program that runs on this computer. Open
**Access** and tick **This application may use other devices in my home**. It counts at once, only for this application,
and you can take it back the same way. Only do this for applications you trust, and rather not for one that is open to
the internet.

An application that calls its own address in the home network, such as `http://192.168.1.20:8100`, needs it as well.

## Opening an application to the internet

You need your own domain and a free account at Cloudflare. A *tunnel* connects your computer to
Cloudflare from the inside, so your router does not have to be changed. It also works when your
internet provider shares one address between several customers.

The project page guides you: open **Access**, choose **Internet** and follow the four steps. **Check**
tells you whether the domain leads to your application, and what is missing if not.

Think about this first:

- Everything without a sign-in can be read by everyone. If the application has none, set a password under **Access** first.
- Your internet connection and computer carry the visitors.
- Leave **This application may use other devices in my home** switched off, under Access.
- Keep the project up to date. Published software is attacked automatically, whoever owns it.
- Tunnels carry websites and WebSocket connections, but no UDP. Games that need UDP do not work.

To close everything at once: "More actions", **Internet access** switches the tunnel off.

## Scheduled tasks and automatic updates

Under **Settings** of a project:

- **Scheduled tasks** open an address of the application at set times. This replaces the cron jobs or
  scheduled functions of hosting services. If the address needs a secret, choose the setting that
  contains it, for example `CRON_SECRET`. Tasks that your previous host ran are found when you add the project, and
  created if you want.
- **Deploy new commits by itself** is for projects from Git. Your computer looks for changes every two
  minutes. Nothing on the internet has to be able to reach it.

## When something goes wrong

Vcloudrunner opens the page of every running application once a minute. After three failures in a row it is shown as
**Not answering**. This and other problems are reported as Windows notifications: failed updates, applications that
keep stopping, failed backups and scheduled tasks, and a disk that is nearly full.

**On your phone as well:** open **Settings**, **Notifications**, and choose **Also send them to my phone**. The page shows
how to set up the free app ntfy, which takes a minute and needs no account. **Send a test** shows whether it works. The
messages contain the names of your applications and pass through the server of ntfy. Under *Advanced* you can choose
what is reported, and send the same messages to a Discord channel.

If Vcloudrunner itself does not run for five minutes although the computer is on, Windows shows that too.

## Asking the assistant

**Assistant** in the menu answers questions and does things for you: "Why did the last deployment fail?
Please fix it.", "Give the shop more memory", "Back up everything every night". A failed deployment has a
button that leads there. It uses your own Claude plan, so it costs nothing extra, but every question
counts towards the limits of the plan. Questions about code use more of it.

Set it up once. In PowerShell, install Claude Code:

```powershell
irm https://claude.ai/install.ps1 | iex
```

Open PowerShell again and sign in with the account of your plan:

```powershell
claude auth login
```

Good to know:

- **You decide about every step.** The assistant suggests steps as cards. A card says what exactly happens,
  and nothing happens before you choose **Do this**. Before anything is deleted, you have to type its name.
  Suggestions can be wrong, so read them.
- It can do almost everything the dashboard can: update, start, stop, go back to an earlier version, change
  settings, configuration, databases, addresses and scheduled tasks, create projects from Git or a Docker
  image, make and restore backups, free disk space. Accounts, passwords, access tokens and deleting backups
  stay with you.
- When a password or key is needed, you type it into the card. Claude does not see it.
- With each question, Claude gets the state of your projects, the names of their settings and the newest
  log lines of the project you chose. Without a choice, that is up to three projects with a problem.
- Passwords and keys are removed before. Other private data in logs, such as names or email addresses of
  visitors, is not recognised. Folder paths, network addresses and the name of the computer are not part
  of the description, but a log can mention them.
- The conversation is not stored. It is gone when Vcloudrunner restarts.

### Letting it change code

This works for projects from a folder on this computer. Choose the project, and leave **Let Claude read the
code of this project** switched on.

- Claude works in a copy. You see every changed line, and your folder changes only when you confirm. Then
  choose **Do this** on the card that updates the project as well.
- **Undo** puts the files back, as long as you did not change them yourself in the meantime. If you use Git,
  commit your own work first anyway.
- The code Claude reads is sent to Anthropic. Files that usually hold passwords, such as `.env`, files that
  Git ignores, and files with something that looks like a key are left out. That cannot recognise every
  password that is written into code.
- It cannot run or test the code, delete files, or change pictures and very large files. Whether a change
  works shows after the update. If it fails, the version before it keeps running.

### Limits

- Only the account that set up this installation can use it. A Claude plan belongs to one person.
- If Claude Code is signed in with an account that is billed per use, nothing is sent.

## Memory and disk space

The bar below your applications shows what uses your memory. Every application has a limit, 512 MB unless you
change it under **Settings**. One that needs more is stopped and started again, so it cannot
slow down everything else.

Docker itself may use half of the memory of the computer. That is the right amount for most computers. **With 8 GB
of memory, leave it as it is:** more for Docker would take it away from Windows, and both become slow. With 16 GB or
more, you can raise the limit. Create the file `.wslconfig` in your user folder:

```powershell
notepad "$env:USERPROFILE\.wslconfig"
```

Enter these two lines, and use at most two thirds of the memory of your computer, for example with 16 GB:

```ini
[wsl2]
memory=10GB
```

Then restart Docker's part of Windows. This stops all applications for a moment:

```powershell
wsl --shutdown
```

**Settings > Disk space** shows what uses the disk. Leftovers are removed once a day. Files and
databases of your applications are never removed by that.

## Updating Vcloudrunner

The dashboard tells you when there is a new version. It asks GitHub once a day for that.

Make a backup first. Then "More actions", **Update**. The newest version is downloaded from GitHub and
installed. Settings and data are stored elsewhere and are kept.

- Only a version that passed its tests is installed. A very new one may still be in its tests. Then choose
  Update again a few minutes later.
- The program files that are replaced are saved first, under `%LOCALAPPDATA%\Vcloudrunner\backups`. So is the
  platform's own data.
- Program files that you changed yourself are never overwritten. The new version is left out then, and the
  window names the files.
- Without internet access, the version you have is prepared again.

Your applications keep running while the new version is prepared and are interrupted for about a minute
when it starts.

**If the new version causes trouble,** open "More actions" again, **Advanced**, **Go back to the version before the last
update**. The version before the last update starts
again within a minute. Applications, databases, backups and settings stay as they are, also what you added since
the update. The next **Update** skips the version you left and takes the one after it. The way back exists until the
next update, and for the first time after the second update from December 2026 on.

## Removing Vcloudrunner

"More actions", **Advanced**, **Remove Vcloudrunner**. You are asked whether data should be deleted as well. Unless you
type DELETE, databases, files and settings are kept and come back when you install it again.

Your project folders and the copies in your backup folder are never touched. Docker Desktop stays
installed. Remove it under Settings > Apps if nothing else uses it.

## What is protected, and what is not

Vcloudrunner expects that an application can have a security hole, and limits what can happen then:

- Every project has its own network. It reaches its own database, its own Redis and the internet, but
  no other project, not the platform's database and not the control of Docker.
- It cannot reach other devices in your home, programs on this computer or the dashboard either, unless you
  [allow it](#devices-in-your-home).
- Applications that Vcloudrunner packages itself run without administrator rights inside their container. A project with
  its own Dockerfile, and a finished image, decide this themselves. They still cannot give themselves more rights.
- Somebody who guesses the password of an application is stopped after ten attempts a minute. Other visitors from the
  internet can still sign in. In the home network, all devices share these attempts.
- A new password for the dashboard ends the sign-ins in all other browsers.
- Known security holes in the parts of Vcloudrunner are looked for every week, and the dashboard reminds you when you did
  not install updates for a month.
- Secrets are stored encrypted, hidden in logs and left out of diagnostic information.
- The dashboard only answers on this computer.
- The assistant only suggests. It runs no commands, works in a copy of your code, and nothing changes before you
  confirm the step. So text in a log cannot make it do something.

What this cannot do:

- While an application is being installed and built, its installation programs can reach your home network. The same is
  true for the first seconds after Docker started. Do not run software you do not trust.
- Every application can use the internet, so one that was broken into could still attack others there.
- Everyone who uses your Windows account can control Vcloudrunner.
- The file `vcloudrunner.env` in `%LOCALAPPDATA%\Vcloudrunner` contains the key for all secrets. Do not
  share it. Backups with a recovery password do not need it.
