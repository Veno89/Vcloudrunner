# User guide

- [Starting and stopping](#starting-and-stopping)
- [Adding a project](#adding-a-project)
- [Settings and secrets](#settings-and-secrets)
- [PostgreSQL](#postgresql)
- [Redis](#redis)
- [Files that have to be kept](#files-that-have-to-be-kept)
- [Updating a project](#updating-a-project)
- [Going back to an older version](#going-back-to-an-older-version)
- [Opening an application on your phone](#opening-an-application-on-your-phone)
- [Opening an application to the internet](#opening-an-application-to-the-internet)
- [Scheduled tasks and automatic updates](#scheduled-tasks-and-automatic-updates)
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

All values are stored encrypted. The running version keeps the earlier values until the next update. The
Settings page offers one after a change. It uses the stored copy of your folder, so unfinished work in
the folder is not published by it.

Settings whose names start with `NEXT_PUBLIC_`, `VITE_` or `PUBLIC_` become part of the website.
Everyone who opens it can read them. Never put a password there.

`localhost` in a setting means something else inside an application: the application itself, not your
computer. Vcloudrunner points this out and replaces the addresses it knows.

## PostgreSQL

If a project needs a database, leave **Create a PostgreSQL database** switched on in the review.
A database, a user and a password are created, and the application receives the address as
`DATABASE_URL`. You can add one later under **Storage and databases**.

If the project has database migrations (Prisma, Drizzle), they run before each new version starts. If
one fails, the new version is not used and the old one keeps running.

**Going back to an older version does not undo changes to the database.** Before an update that
changes the database, make a backup.

Moving existing data into the database: open **Storage and databases**, show the address and give it
to the person or tool that has your data. The address only works from inside the project.

## Redis

Some applications use Redis for queues, sessions or caches. Leave **Create a Redis server** switched
on in the review, or choose **Add Redis** later under **Storage and databases**. The application
receives the address as `REDIS_URL`. Each project has its own Redis.

## Files that have to be kept

Everything an application writes is lost with the next update, except in folders you name. Typical
examples are uploads, game saves and SQLite databases.

Vcloudrunner recognises SQLite databases and folders that a setting such as `UPLOAD_DIR` names. Add others
under **Configuration**, for example: name `uploads`, folder `/app/uploads`. Projects always live in `/app`.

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

**Rebuild without cache** in the menu (⋯) next to Update helps when an update seems to have no effect.

## Going back to an older version

Open **Versions** and choose **Go back to this version**. It takes a few seconds, because the last
three versions are stored. Settings and database contents stay as they are now.

## Opening an application on your phone

This works for devices that use the same router.

1. Start menu, **Vcloudrunner - More actions**, choose **Home network**. Needed once.
2. In Windows Settings, open Network & internet, choose your connection and set it to
   **Private network**.
3. In the project, open **Access**, choose **Home network** and save.
4. Open the address it shows on your phone, for example `http://192.168.1.20:8100`.

If Windows Security asks about Docker Desktop, allow it for private networks. Vcloudrunner does not
change your firewall.

Only applications you open this way can be reached. The dashboard never can. There is no password in
front of the application, unless it has its own sign-in.

Browsers treat these addresses as insecure, so the camera, the microphone and some other functions do
not work there. They do work on this computer and through the internet address.

## Opening an application to the internet

You need your own domain and a free account at Cloudflare. A *tunnel* connects your computer to
Cloudflare from the inside, so your router does not have to be changed. It also works when your
internet provider shares one address between several customers.

The project page guides you: open **Access**, choose **Internet** and follow the four steps. **Check**
tells you whether the domain leads to your application, and what is missing if not.

Think about this first:

- Everything without a sign-in can be read by everyone.
- Your internet connection and computer carry the visitors.
- Keep the project up to date. Published software is attacked automatically, whoever owns it.
- Tunnels carry websites and WebSocket connections, but no UDP. Games that need UDP do not work.

To close everything at once: "More actions", **Internet access** switches the tunnel off.

## Scheduled tasks and automatic updates

Under **Automation** of a project:

- **Scheduled tasks** open an address of the application at set times. This replaces the cron jobs or
  scheduled functions of hosting services. If the address needs a secret, choose the setting that
  contains it, for example `CRON_SECRET`.
- **Deploy new commits by itself** is for projects from Git. Your computer looks for changes every two
  minutes. Nothing on the internet has to be able to reach it.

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

The bar on the overview shows what uses your memory. Every application has a limit, 512 MB unless you
change it under **Configuration**. One that needs more is stopped and started again, so it cannot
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

**If the new version causes trouble,** type `back` in the same window. The version before the last update starts
again within a minute. Applications, databases, backups and settings stay as they are, also what you added since
the update. The next **Update** skips the version you left and takes the one after it. The way back exists until the
next update, and for the first time after the second update from December 2026 on.

## Removing Vcloudrunner

"More actions", type `uninstall`. You are asked whether data should be deleted as well. Unless you
type DELETE, databases, files and settings are kept and come back when you install it again.

Your project folders and the copies in your backup folder are never touched. Docker Desktop stays
installed. Remove it under Settings > Apps if nothing else uses it.

## What is protected, and what is not

Vcloudrunner expects that an application can have a security hole, and limits what can happen then:

- Every project has its own network. It reaches its own database, its own Redis and the internet, but
  no other project, not the platform's database and not the control of Docker. It can reach the sign-in page of
  the dashboard, which asks for your password and limits attempts.
- Applications run without administrator rights inside their container.
- Secrets are stored encrypted, hidden in logs and left out of diagnostic information.
- The dashboard only answers on this computer.
- The assistant only suggests. It runs no commands, works in a copy of your code, and nothing changes before you
  confirm the step. So text in a log cannot make it do something.

What this cannot do:

- An application can still open connections to other devices in your home network, and to programs that
  run on this computer and accept connections. Do not run software you do not trust.
- Everyone who uses your Windows account can control Vcloudrunner.
- The file `vcloudrunner.env` in `%LOCALAPPDATA%\Vcloudrunner` contains the key for all secrets. Do not
  share it. Backups with a recovery password do not need it.
