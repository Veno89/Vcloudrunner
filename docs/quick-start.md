# Quick start

About 30 minutes the first time. Most of it is waiting for downloads.

## 1. Check your computer

- Windows 11 (23H2 or newer) or Windows 10 (22H2), 64-bit
- 16 GB of memory is comfortable. 8 GB is the minimum for Docker Desktop.
- 25 GB of free disk space or more

## 2. Install Docker Desktop

Vcloudrunner runs applications with Docker Desktop. It is free for personal use.

1. Download it from
   [docs.docker.com/desktop/setup/install/windows-install](https://docs.docker.com/desktop/setup/install/windows-install/)
   and install it. Keep the suggested settings.
2. Restart the computer.
3. Open **Docker Desktop** from the Start menu once and accept its terms. You do not need an account.

If Docker Desktop asks for WSL, open the Start menu, type `PowerShell`, choose **Run as
administrator**, enter this line and restart the computer:

```powershell
wsl --install
```

## 3. Install Vcloudrunner

1. Download Vcloudrunner and unpack it into a folder that stays where it is, for example
   `C:\Vcloudrunner`. Do not use the Downloads folder.
2. Double-click **Vcloudrunner.cmd** in that folder.
3. If Windows warns about an unknown program, choose **More info**, then **Run anyway**. Windows
   shows this for every program that was downloaded and is not signed.

Vcloudrunner checks the computer, prepares itself (3 to 10 minutes the first time), puts shortcuts
on the desktop and opens the dashboard.

## 4. Create your account

Enter a name, an email address and a password. This account belongs only to your computer. Nothing is
sent anywhere, and nobody else can register afterwards.

## 5. Deploy your first project

1. Choose **Add application**, then **Choose folder**.
2. A window opens. Select the folder of your project: the one that contains `package.json`,
   `index.html` or a `Dockerfile`.
3. Read the summary. Usually everything is filled in. If a setting is missing, it is marked.
4. Choose **Deploy** and wait until the status is **Running**.
5. Choose **Open application**.

This does not change your folder. If it belongs to a Git repository, a later **Update** gets new commits into it.

## 6. Protect your work

Open **Backups**, switch on automatic backups, choose a folder on another drive and set a recovery
password. That takes two minutes and is the difference between a bad afternoon and a lost project.

## Next time

Double-click **Vcloudrunner** on the desktop. After changing your project, open it in the dashboard
and choose **Update**.

Something did not work? See [When something does not work](troubleshooting.md).
