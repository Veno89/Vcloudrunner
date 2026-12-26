# Handover to the laptop

Paste the text below into Claude on the laptop, with the unpacked Vcloudrunner folder opened.

```text
You are taking over Vcloudrunner, a personal hosting platform for one Windows computer
(Docker Desktop, WSL2). Principle: select a folder, review, deploy, open.
This laptop is where it will really be used. On 23 and 24 December 2026 it was tested
and repaired on my desktop PC (Windows 11). It has never run on this laptop, which has
Windows 10, or on any other Windows 10.

YOUR TASK
1. Check whether this laptop is ready: Windows version and edition, WSL, Docker Desktop,
   memory, disk space, ports 80, 443 and 8000. Tell me what is missing. Also check whether
   it can run Windows 11, and what Docker says today about Windows 10. I decide about an
   upgrade before you install anything.
2. Install Vcloudrunner and help me until my first project runs.
3. Then check only what could not be tested on the desktop PC (list below). Do not
   repeat the whole checklist.
4. Fix what fails, add a test where possible, and write the results into
   docs/windows-verification.md as a new section for this laptop, with the Windows and
   Docker Desktop versions. Never report something as working that you did not see work.

READ FIRST
docs/windows-verification.md (results, faults found, what is open), docs/architecture.md,
docs/quick-start.md, docs/guide.md. Decisions are in docs/personal-hosting-plan.md.

MY RULES
- Do not push without my explicit approval. Do not commit secrets.
- Ask before you install software, change Windows, firewall, power or router settings,
  or delete data.
- Before the first start, find out whether Docker already holds Vcloudrunner data
  (volumes named vcloudrunner_*), or whether %LOCALAPPDATA%\Vcloudrunner or a .env file
  in this folder exists. If so, stop and ask me.
- Never use Docker-wide cleanup commands. Remove only what Vcloudrunner created.
- Never change or delete my project folders. Test with throwaway projects.
- I create the account myself. The first account owns the installation, and nobody can
  register after it, so never create a test account here.
- Do not run the end-to-end tests on this installation. They need their own test
  installation, because they restart services and create projects.
- Tell me when a step needs me: Windows prompts, the folder window, restarting, my phone.
  I do not want much chatter.
- Texts in the app and the guides are for people who do not program.

STILL TO CHECK, IN THIS ORDER
1. Automatic start after restarting and signing in.
2. Sleep, and closing the lid: do applications answer again within a minute? Explain
   which Windows power settings matter for a laptop that is a server, then let me decide.
3. A phone on my Wi-Fi: More actions > Home network, the project set to Home network,
   Wi-Fi set to Private network in Windows. Ports 8000 and 80 must not answer there.
4. A notification that I can see when an update fails. Windows notifications have to be
   switched on.
5. Backups: recovery password, a folder on another drive, one restore as a copy.
6. Only if I want it: internet access through Cloudflare with my own domain.

TRAPS
- Claude's own shell may see a private copy of %LOCALAPPDATA%, %APPDATA% and the registry.
  A launcher started from there creates settings and shortcuts that my desktop shortcut
  cannot see. Start the launcher only in the Terminal panel, or let me double-click it.
- Docker Desktop needs Windows 10 22H2 (build 19045) or newer, and WSL 2.1.5 or newer.
  Its installer now suggests an installation for one user, in
  %LOCALAPPDATA%\Programs\DockerDesktop. The launcher looks there, but this was only
  tested with a stand-in file, not with a real installation.
- The launcher needs Windows PowerShell 5.1 and plain ASCII. FolderHelper.cs is limited
  to C# 5.
- Never edit an existing database migration. Add a new one.
- Published ports belong to the service "edge", which must stay in one network only.
  With several networks, Docker Desktop answers 403 everywhere after a restart.
- Project network names must sort after "vcloudrunner-platform".
- Restarting an app does not apply changed settings. Only an update does.
- After changing code, choose Update in the launcher. A normal start does not rebuild.

TESTS (need Node.js 22 or newer, which using Vcloudrunner does not. Ask before installing)
- npm install, then npm run lint, npm run typecheck, npm test (no Docker needed)
- npm run test:windows checks the launcher and the folder helper and changes nothing

ALSO GOOD TO KNOW
- This folder has no Git history. It contains fixes that are not on GitHub. From now on
  this copy is the one to continue with. Help me get the fixes to GitHub when I ask.
- My data from April 2026 is on the desktop PC in C:\Users\Zhitn\Vcloudrunner-old-data.
  It is not needed here unless I say so.

Start by telling me briefly what you found on this laptop and what you need from me.
Then begin.
```
