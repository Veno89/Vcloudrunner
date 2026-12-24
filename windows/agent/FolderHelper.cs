// Vcloudrunner folder helper.
//
// Compiled at start by Windows PowerShell 5.1, so this file is limited to C# 5 and ASCII.
// It only makes outgoing requests to the platform on this computer. The platform can ask it to:
//   - let the person choose a project folder, or copy one that was chosen before
//   - let the person choose the backup folder, and store backups in it
//   - let the person choose a backup file from another computer
//   - show a notification
//   - answer a question with the Claude Code program of the person, which gets no tools
// Folder ids are created here and mapped to paths in a private file, so no caller can name a path.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
#if WINDOWS_DESKTOP
using System.Windows.Forms;
#endif

namespace Vcloudrunner
{
    public class HelperException : Exception
    {
        public readonly string Code;
        public HelperException(string code, string message) : base(message) { Code = code; }
    }

    public static class FolderHelper
    {
        const long MaxTotalBytes = 2L * 1024 * 1024 * 1024;
        const int MaxFiles = 60000;
        static string baseUrl;
        internal static string DashboardAddress { get { return baseUrl.Replace("127.0.0.1", "localhost"); } }
        static string token;
        static string home;
        static string programFolder;
        static readonly bool OnWindows = Environment.OSVersion.Platform == PlatformID.Win32NT;

        public static void Run(string url, string agentToken, string homePath, string helperFolder)
        {
            if (string.IsNullOrEmpty(agentToken)) throw new HelperException("NO_TOKEN", "The settings file contains no HOST_AGENT_TOKEN.");
            baseUrl = url;
            token = agentToken;
            home = homePath;
            programFolder = helperFolder;
            ServicePointManager.Expect100Continue = false;
            Log("started");

            // Holding the lock file open makes a second helper stop by itself.
            using (new FileStream(Path.Combine(home, "agent.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            {
                int failures = 0;
                while (true)
                {
                    try
                    {
                        Dictionary<string, string> task = Poll();
                        failures = 0;
                        if (task != null) Handle(task);
                    }
                    catch (Exception error)
                    {
                        // The platform restarts from time to time. Wait a little longer each time.
                        failures++;
                        if (failures == 3 || failures % 200 == 0) Log("platform not reachable: " + error.Message);
                        Thread.Sleep(Math.Min(15000, 1000 * failures));
                    }
                }
            }
        }

        // ---- Talking to the platform ----

        internal static HttpWebRequest CreateRequest(string method, string path, int timeout)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(baseUrl + "/agent/v1" + path);
            request.Method = method;
            request.Timeout = timeout;
            request.ReadWriteTimeout = timeout;
            request.Proxy = null;
            request.KeepAlive = false;
            request.Headers["Authorization"] = "Bearer " + token;
            return request;
        }

        internal static string Send(string method, string path, string json, int timeout)
        {
            HttpWebRequest request = CreateRequest(method, path, timeout);
            byte[] body = Encoding.UTF8.GetBytes(json);
            request.ContentType = "application/json";
            request.ContentLength = body.Length;
            using (Stream stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            return ReadResponse(request);
        }

        internal static string ReadResponse(HttpWebRequest request)
        {
            try
            {
                using (WebResponse response = request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
            }
            catch (WebException error)
            {
                HttpWebResponse response = error.Response as HttpWebResponse;
                if (response == null) throw;
                using (response)
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    string text = reader.ReadToEnd();
                    Match message = Regex.Match(text, "\"message\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                    throw new HelperException("REJECTED", message.Success ? Regex.Unescape(message.Groups[1].Value) : "The platform answered with error " + (int)response.StatusCode);
                }
            }
        }

        static Dictionary<string, string> Poll()
        {
            // The answer is a list of "name=value" lines, or empty when there is nothing to do.
            string answer = Send("POST", "/poll", HostInformation.ToJson(), 60000);
            Dictionary<string, string> task = new Dictionary<string, string>();
            foreach (string line in answer.Split('\n'))
            {
                int separator = line.IndexOf('=');
                if (separator > 0) task[line.Substring(0, separator)] = line.Substring(separator + 1).Trim();
            }
            return task.ContainsKey("id") ? task : null;
        }

        static void Handle(Dictionary<string, string> task)
        {
            string id = task["id"];
            string resultPath = "/tasks/" + id + "/result";
            try
            {
                if (!Regex.IsMatch(id, "^[0-9a-f-]{36}$")) throw new HelperException("BAD_TASK", "Unknown task.");
                string folderId, kind;
                task.TryGetValue("folderId", out folderId);
                if (task.TryGetValue("kind", out kind) && kind.Length > 0)
                {
                    if (kind == "notify") { Notifications.Show(task["title"], task["text"]); return; }
                    if (kind == "ask-assistant") { Assistant.Start(id, home, Path.Combine(programFolder, "assistant-instructions.txt")); return; }
                    resultPath = "/backup-tasks/" + id + "/result";
                    string status = Backups.Handle(kind, id, folderId, task, home);
                    Send("POST", resultPath, "{\"status\":\"" + status + "\"}", 60000);
                    return;
                }

                string path;
                if (string.IsNullOrEmpty(folderId))
                {
                    path = FolderDialog.Choose("Choose the folder of your project");
                    if (path == null)
                    {
                        Send("POST", "/tasks/" + id + "/result", "{\"status\":\"cancelled\"}", 30000);
                        return;
                    }
                    folderId = ChosenFolders.Remember(home, path);
                }
                else
                {
                    path = ChosenFolders.Find(home, folderId);
                    if (path == null) throw new HelperException("FOLDER_UNKNOWN", "This folder was not chosen on this computer. Choose it again.");
                }

                CheckFolder(path);
                Send("POST", "/tasks/" + id + "/folder", "{\"folderId\":" + Json(folderId) + ",\"name\":" + Json(FolderName(path)) + ",\"path\":" + Json(path) + "}", 30000);
                Copy(id, path);
            }
            catch (Exception error)
            {
                HelperException known = error as HelperException;
                Log("task failed: " + error.GetType().Name + ": " + error.Message);
                string code = known != null ? known.Code : "COPY_FAILED";
                string message = known != null ? known.Message : "This did not work: " + error.Message;
                try { Send("POST", resultPath, "{\"status\":\"failed\",\"code\":" + Json(code) + ",\"message\":" + Json(message) + "}", 30000); }
                catch (Exception sendError) { Log("could not report the problem: " + sendError.Message); }
            }
        }

        static string FolderName(string path)
        {
            string name = new DirectoryInfo(path).Name;
            return name.TrimEnd('\\', '/', ':');
        }

        static void CheckFolder(string path)
        {
            string root = Path.GetPathRoot(path);
            if (OnWindows && !string.IsNullOrEmpty(root) && !root.StartsWith("\\\\") && !Directory.Exists(root))
                throw new HelperException("DRIVE_MISSING", "The drive " + root + " is not connected. Connect it and try again.");
            if (!Directory.Exists(path))
                throw new HelperException("FOLDER_MISSING", "The folder " + path + " does not exist any more. It may have been moved or renamed.");
            if (OnWindows && string.Equals(path.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                throw new HelperException("FOLDER_NOT_ALLOWED", "This is a whole drive. Choose the folder of one project.");
            foreach (Environment.SpecialFolder folder in new[] { Environment.SpecialFolder.UserProfile, Environment.SpecialFolder.Windows, Environment.SpecialFolder.ProgramFiles })
            {
                string special = Environment.GetFolderPath(folder);
                if (special.Length > 0 && string.Equals(path.TrimEnd('\\', '/'), special.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase))
                    throw new HelperException("FOLDER_NOT_ALLOWED", "This folder holds much more than one project. Choose the folder of the project itself.");
            }
            try { Directory.GetFileSystemEntries(path); }
            catch (UnauthorizedAccessException) { throw new HelperException("ACCESS_DENIED", "Windows does not allow reading the folder " + path + "."); }
        }

        static void Copy(string id, string path)
        {
            FolderScan scan = new FolderScan(path, MaxFiles, MaxTotalBytes);
            Log("copying " + scan.Files.Count + " files");

            HttpWebRequest request = CreateRequest("PUT", "/tasks/" + id + "/content", 30 * 60 * 1000);
            request.ContentType = "application/gzip";
            request.SendChunked = true;
            request.AllowWriteStreamBuffering = false;
            request.Headers["X-Folder-Files"] = scan.Files.Count.ToString(CultureInfo.InvariantCulture);
            request.Headers["X-Folder-Bytes"] = scan.TotalBytes.ToString(CultureInfo.InvariantCulture);
            request.Headers["X-Folder-Withheld"] = scan.Withheld.ToString(CultureInfo.InvariantCulture);

            int unreadable = 0;
            try
            {
                using (Stream stream = request.GetRequestStream())
                using (GZipStream gzip = new GZipStream(stream, CompressionLevel.Fastest))
                {
                    TarWriter tar = new TarWriter(gzip);
                    foreach (ScannedFile file in scan.Files) if (!tar.TryAdd(file)) unreadable++;
                    tar.Finish();
                }
            }
            catch (WebException) { ReadResponse(request); throw; }
            catch (IOException)
            {
                // The platform stops reading when it refuses the copy. Its answer explains why.
                ReadResponse(request);
                throw;
            }
            ReadResponse(request);
            Send("POST", "/tasks/" + id + "/result", "{\"status\":\"done\",\"unreadable\":" + unreadable.ToString(CultureInfo.InvariantCulture) + "}", 60000);
        }

        public static string Json(string value)
        {
            if (value == null) return "null";
            StringBuilder text = new StringBuilder("\"");
            foreach (char character in value)
            {
                if (character == '"' || character == '\\') text.Append('\\').Append(character);
                else if (character < ' ' || character > '~') text.Append("\\u").Append(((int)character).ToString("x4"));
                else text.Append(character);
            }
            return text.Append('"').ToString();
        }

        public static void Log(string message)
        {
            try { File.AppendAllText(Path.Combine(home, "agent.log"), DateTime.Now.ToString("s") + " " + message + Environment.NewLine); }
            catch (IOException) { }
        }
    }

    // Answers questions with Claude Code, which the person installed and signed in to with their own plan.
    // It gets no tools, no settings and no connections: text goes in, text comes out. The platform only
    // supplies the text. Which program runs, and how, is decided here.
    public static class Assistant
    {
        const int AnswerSeconds = 180;
        const int StatusSeconds = 30;
        static readonly object OneAtATime = new object();

        public static void Start(string id, string home, string instructions)
        {
            // An answer takes a while. Folder windows and backups must not wait for it.
            Thread thread = new Thread(delegate()
            {
                lock (OneAtATime) Answer(id, home, instructions);
            });
            thread.IsBackground = true;
            thread.Start();
        }

        static void Answer(string id, string home, string instructions)
        {
            string result;
            try
            {
                string prompt = FolderHelper.ReadResponse(FolderHelper.CreateRequest("GET", "/assistant-tasks/" + id + "/prompt", 30000));
                string output = Ask(Find(ProgramFolders()), home, instructions, prompt);
                result = "{\"status\":\"done\",\"output\":" + FolderHelper.Json(output) + "}";
            }
            catch (Exception error)
            {
                HelperException known = error as HelperException;
                FolderHelper.Log("the assistant failed: " + error.GetType().Name + ": " + error.Message);
                result = "{\"status\":\"failed\",\"code\":" + FolderHelper.Json(known != null ? known.Code : "CLAUDE_FAILED")
                    + ",\"message\":" + FolderHelper.Json(known != null ? known.Message : "Claude Code could not be used: " + error.Message) + "}";
            }
            try { FolderHelper.Send("POST", "/assistant-tasks/" + id + "/result", result, 30000); }
            catch (Exception error) { FolderHelper.Log("could not deliver the answer: " + error.Message); }
        }

        // The usual folder first: a program that was just installed is not in the search path of a running helper.
        static List<string> ProgramFolders()
        {
            List<string> folders = new List<string>();
            folders.Add(Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".local"), "bin"));
            folders.AddRange((Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator));
            folders.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft\\WinGet\\Links"));
            return folders;
        }

        public static string Find(IEnumerable<string> folders)
        {
            string name = Environment.OSVersion.Platform == PlatformID.Win32NT ? "claude.exe" : "claude";
            foreach (string folder in folders)
            {
                try
                {
                    string path = Path.Combine(folder.Trim().Trim('"'), name);
                    if (Path.IsPathRooted(path) && File.Exists(path)) return path;
                }
                catch (ArgumentException) { }
            }
            throw new HelperException("NOT_INSTALLED", "Claude Code is not installed on this computer.");
        }

        public static string Ask(string program, string home, string instructions, string prompt)
        {
            if (!File.Exists(instructions)) throw new HelperException("BAD_TASK", "A file of the folder helper is missing. Download Vcloudrunner again.");
            // An empty folder, so nothing in the surroundings becomes part of the question.
            string folder = Path.Combine(home, "assistant");
            Directory.CreateDirectory(folder);

            // Only a plan is used. A sign-in that is billed per use has to be a decision of the person.
            string status = Run(program, "auth status", folder, "", StatusSeconds);
            Match method = Regex.Match(status, "\"authMethod\"\\s*:\\s*\"([^\"]*)\"");
            if (!method.Success || method.Groups[1].Value == "none") throw new HelperException("NOT_SIGNED_IN", "Claude Code is not signed in on this computer.");
            if (method.Groups[1].Value != "claude.ai" && method.Groups[1].Value != "oauth_token")
                throw new HelperException("NOT_A_PLAN", "Claude Code is signed in with an account that is billed per use, not with a Claude plan. Nothing was sent.");

            return Run(program, "-p --output-format json --model sonnet --max-turns 1 --tools \"\" --strict-mcp-config --restricted --safe-mode"
                + " --disable-slash-commands --no-chrome --no-session-persistence --permission-prompts none --system-prompt-file \"" + instructions + "\"", folder, prompt, AnswerSeconds);
        }

        static string Run(string program, string arguments, string folder, string input, int seconds)
        {
            ProcessStartInfo info = new ProcessStartInfo(program, arguments);
            info.WorkingDirectory = folder;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            // Variables of other programs could switch to a paid key, another service or another behaviour.
            List<string> names = new List<string>();
            foreach (string name in info.EnvironmentVariables.Keys) names.Add(name);
            foreach (string name in names)
            {
                string upper = name.ToUpperInvariant();
                if (upper == "CLAUDE_CODE_OAUTH_TOKEN" || upper == "CLAUDE_CONFIG_DIR") continue;
                if (upper.StartsWith("ANTHROPIC") || upper.StartsWith("CLAUDE")) info.EnvironmentVariables.Remove(name);
            }

            using (Process process = Process.Start(info))
            {
                // Read before writing, or both sides could wait for each other.
                Task<string> output = process.StandardOutput.ReadToEndAsync();
                Task<string> errors = process.StandardError.ReadToEndAsync();
                try
                {
                    byte[] bytes = new UTF8Encoding(false).GetBytes(input);
                    process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
                    process.StandardInput.Close();
                }
                catch (IOException) { } // It ended early. What it printed explains why.

                if (!process.WaitForExit(seconds * 1000))
                {
                    try { process.Kill(); } catch (InvalidOperationException) { }
                    throw new HelperException("TIMED_OUT", "Claude Code did not answer in time. Try again.");
                }
                if (!output.Wait(5000)) throw new HelperException("NO_ANSWER", "Claude Code gave no answer. Try again.");
                if (output.Result.Trim().Length == 0 && errors.Wait(1000) && errors.Result.Trim().Length > 0)
                {
                    string reason = errors.Result.Trim();
                    throw new HelperException("CLAUDE_FAILED", "Claude Code reports: " + reason.Substring(0, Math.Min(300, reason.Length)));
                }
                return output.Result;
            }
        }
    }

    // Stores backups in a folder of the person, which may be on an external drive.
    public static class Backups
    {
        // Only files with names of this form are ever written or deleted.
        static readonly Regex FileName = new Regex(@"^vcloudrunner-\d{8}-\d{6}-[0-9a-f]{8}\.vcrbackup$");

        public static string Handle(string kind, string id, string folderId, Dictionary<string, string> task, string home)
        {
            if (kind == "choose-backup-folder")
            {
                string path = FolderDialog.Choose("Choose a folder for backups, best on another drive");
                if (path == null) return "cancelled";
                CheckWritable(path);
                FolderHelper.Send("POST", "/backup-tasks/" + id + "/folder", "{\"folderId\":" + FolderHelper.Json(ChosenFolders.Remember(home, path)) + ",\"path\":" + FolderHelper.Json(path) + "}", 30000);
                return "done";
            }
            if (kind == "save-backup")
            {
                string path = ChosenFolders.Find(home, folderId ?? "");
                if (path == null) throw new HelperException("FOLDER_UNKNOWN", "The backup folder was not chosen on this computer. Choose it again.");
                Save(id, path, task);
                return "done";
            }
            if (kind == "open-backup")
            {
                string file = FolderDialog.ChooseFile("Choose a backup of Vcloudrunner", "Backups of Vcloudrunner (*.vcrbackup)|*.vcrbackup");
                if (file == null) return "cancelled";
                SendFile(id, file);
                return "done";
            }
            throw new HelperException("BAD_TASK", "The folder helper is older than Vcloudrunner. Start Vcloudrunner again.");
        }

        static void CheckWritable(string path)
        {
            if (!Directory.Exists(path)) throw new HelperException("FOLDER_MISSING", "The backup folder " + path + " is not available. If it is on another drive, connect the drive.");
            string test = Path.Combine(path, ".vcloudrunner-" + Guid.NewGuid().ToString("N"));
            try
            {
                File.WriteAllText(test, "");
                File.Delete(test);
            }
            catch (UnauthorizedAccessException) { throw new HelperException("ACCESS_DENIED", "Windows does not allow saving files in " + path + ". Choose another folder."); }
            catch (IOException error) { throw new HelperException("FOLDER_NOT_WRITABLE", "Files cannot be saved in " + path + ": " + error.Message); }
        }

        static void Save(string id, string folder, Dictionary<string, string> task)
        {
            string name = task["name"];
            long size = long.Parse(task["size"], CultureInfo.InvariantCulture);
            if (!FileName.IsMatch(name)) throw new HelperException("BAD_TASK", "Unknown file name.");
            CheckWritable(folder);
            string root = Path.GetPathRoot(folder);
            if (!string.IsNullOrEmpty(root) && !root.StartsWith("\\\\"))
            {
                long free = new DriveInfo(root).AvailableFreeSpace;
                if (free < size + 50L * 1024 * 1024) throw new HelperException("DRIVE_FULL", "There is not enough space in the backup folder. " + (free / 1024 / 1024) + " MB are free, " + (size / 1024 / 1024) + " MB are needed.");
            }

            string target = Path.Combine(folder, name);
            string partial = target + ".part";
            try
            {
                HttpWebRequest request = FolderHelper.CreateRequest("GET", "/backup-tasks/" + id + "/content", 30 * 60 * 1000);
                using (WebResponse response = request.GetResponse())
                using (Stream source = response.GetResponseStream())
                using (FileStream file = new FileStream(partial, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    source.CopyTo(file, 1024 * 1024);
                    // Until this returns, the data may only be in the memory of Windows.
                    file.Flush(true);
                }
                if (new FileInfo(partial).Length != size) throw new HelperException("COPY_INCOMPLETE", "The copy is incomplete. It is tried again later.");
                if (File.Exists(target)) File.Delete(target);
                File.Move(partial, target);
            }
            finally { if (File.Exists(partial)) File.Delete(partial); }

            string remove;
            if (!task.TryGetValue("remove", out remove)) return;
            foreach (string old in remove.Split('|'))
            {
                if (!FileName.IsMatch(old) || old == name) continue;
                try { File.Delete(Path.Combine(folder, old)); }
                catch (Exception error) { FolderHelper.Log("could not delete an old backup copy: " + error.Message); }
            }
        }

        static void SendFile(string id, string path)
        {
            using (FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                HttpWebRequest request = FolderHelper.CreateRequest("PUT", "/backup-tasks/" + id + "/content", 60 * 60 * 1000);
                request.ContentType = "application/octet-stream";
                request.ContentLength = file.Length;
                request.AllowWriteStreamBuffering = false;
                using (Stream target = request.GetRequestStream()) file.CopyTo(target, 1024 * 1024);
                FolderHelper.ReadResponse(request);
            }
        }
    }

    // Remembers which folders were chosen on this computer, as "id<TAB>path" lines.
    public static class ChosenFolders
    {
        static string StorePath(string home) { return Path.Combine(home, "folders.txt"); }

        static string Normalize(string path)
        {
            string full = Path.GetFullPath(path);
            return full.Length > Path.GetPathRoot(full).Length ? full.TrimEnd('\\', '/') : full;
        }

        static List<string[]> Read(string home)
        {
            List<string[]> entries = new List<string[]>();
            if (File.Exists(StorePath(home)))
            {
                foreach (string line in File.ReadAllLines(StorePath(home), Encoding.UTF8))
                {
                    string[] parts = line.Split(new[] { '\t' }, 2);
                    if (parts.Length == 2) entries.Add(parts);
                }
            }
            return entries;
        }

        // The same folder always gets the same id, which is how a second import is recognised.
        public static string Remember(string home, string path)
        {
            string full = Normalize(path);
            StringComparison comparison = Environment.OSVersion.Platform == PlatformID.Win32NT ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            foreach (string[] entry in Read(home)) if (string.Equals(entry[1], full, comparison)) return entry[0];

            byte[] random = new byte[16];
            using (RandomNumberGenerator generator = RandomNumberGenerator.Create()) generator.GetBytes(random);
            string id = BitConverter.ToString(random).Replace("-", "").ToLowerInvariant();
            File.AppendAllText(StorePath(home), id + "\t" + full + "\n", new UTF8Encoding(false));
            return id;
        }

        public static string Find(string home, string id)
        {
            foreach (string[] entry in Read(home)) if (entry[0] == id) return entry[1];
            return null;
        }
    }

    public class ScannedFile
    {
        public string FullPath;
        public string Name;
        public long Size;
        public DateTime Modified;
    }

    // Lists the files worth copying. Links are never followed, so a copy cannot leave the folder.
    public class FolderScan
    {
        static readonly HashSet<string> SkippedFolders = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "node_modules", "bower_components", ".git", ".hg", ".svn", ".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".turbo", ".cache",
            ".parcel-cache", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".tox", ".gradle", ".idea", ".vs", ".vercel",
            ".netlify", ".terraform", "$RECYCLE.BIN", "System Volume Information"
        };
        static readonly Regex PrivateFile = new Regex(@"(^id_(rsa|dsa|ecdsa|ed25519)$|\.(pem|pfx|p12|key|keystore|jks|kdbx|ppk)$|^\.(netrc|pgpass|git-credentials)$|^(credentials|service-account.*)\.json$)", RegexOptions.IgnoreCase);

        public readonly List<ScannedFile> Files = new List<ScannedFile>();
        public long TotalBytes;
        public int Withheld;
        readonly Dictionary<string, long> sizes = new Dictionary<string, long>();
        readonly HashSet<string> ignored = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        readonly int maxFiles;
        readonly long maxBytes;

        public FolderScan(string root, int maxFiles, long maxBytes)
        {
            this.maxFiles = maxFiles;
            this.maxBytes = maxBytes;
            Walk(OpenFolder(root), "", "");
        }

        // Windows hides everything behind a path of more than 260 characters unless the long form is
        // used, and nothing would tell that files are missing in the copy.
        static DirectoryInfo OpenFolder(string root)
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT || root.StartsWith("\\\\?\\")) return new DirectoryInfo(root);
            string full = Path.GetFullPath(root);
            try { return new DirectoryInfo(full.StartsWith("\\\\") ? "\\\\?\\UNC\\" + full.Substring(2) : "\\\\?\\" + full); }
            catch (ArgumentException) { return new DirectoryInfo(full); }
        }

        void Walk(DirectoryInfo directory, string prefix, string top)
        {
            FileInfo[] files;
            DirectoryInfo[] folders;
            try
            {
                files = directory.GetFiles();
                folders = directory.GetDirectories();
            }
            catch (UnauthorizedAccessException) { return; }
            catch (DirectoryNotFoundException) { return; }

            // The platform reads ignore rules while files arrive, so rules have to come first.
            Array.Sort(files, delegate(FileInfo left, FileInfo right)
            {
                bool leftFirst = left.Name == ".gitignore", rightFirst = right.Name == ".gitignore";
                return leftFirst != rightFirst ? (leftFirst ? -1 : 1) : string.CompareOrdinal(left.Name, right.Name);
            });
            Array.Sort(folders, delegate(DirectoryInfo left, DirectoryInfo right) { return string.CompareOrdinal(left.Name, right.Name); });
            if (files.Length > 0 && files[0].Name == ".gitignore") ReadSimpleRules(files[0], prefix);

            bool hasCargo = false, hasDotnet = false;
            foreach (FileInfo file in files)
            {
                hasCargo |= file.Name.Equals("Cargo.toml", StringComparison.OrdinalIgnoreCase);
                hasDotnet |= file.Extension.Equals(".csproj", StringComparison.OrdinalIgnoreCase) || file.Extension.Equals(".fsproj", StringComparison.OrdinalIgnoreCase);
                if (LinkCheck.IsLink(file)) continue;
                if (PrivateFile.IsMatch(file.Name)) { Withheld++; continue; }
                Add(file, prefix, top.Length > 0 ? top : "the project folder itself");
            }

            foreach (DirectoryInfo folder in folders)
            {
                if (SkippedFolders.Contains(folder.Name) || LinkCheck.IsLink(folder)) continue;
                if (hasCargo && folder.Name.Equals("target", StringComparison.OrdinalIgnoreCase)) continue;
                if (hasDotnet && (folder.Name.Equals("bin", StringComparison.OrdinalIgnoreCase) || folder.Name.Equals("obj", StringComparison.OrdinalIgnoreCase))) continue;
                if (ignored.Contains(prefix + folder.Name) || ignored.Contains("**/" + folder.Name)) continue;
                Walk(folder, prefix + folder.Name + "/", top.Length > 0 ? top : folder.Name);
            }
        }

        void Add(FileInfo file, string prefix, string top)
        {
            long size;
            try { size = file.Length; } catch (IOException) { return; }
            Files.Add(new ScannedFile { FullPath = file.FullName, Name = prefix + file.Name, Size = size, Modified = file.LastWriteTimeUtc });
            TotalBytes += size;
            long known;
            sizes.TryGetValue(top, out known);
            sizes[top] = known + size;
            if (Files.Count > maxFiles || TotalBytes > maxBytes)
            {
                string largest = "";
                long most = -1;
                foreach (KeyValuePair<string, long> entry in sizes) if (entry.Value > most) { most = entry.Value; largest = entry.Key; }
                throw new HelperException("FOLDER_TOO_LARGE", (Files.Count > maxFiles
                    ? "The folder contains more than " + maxFiles.ToString("N0", CultureInfo.InvariantCulture) + " files."
                    : "The folder is larger than " + (maxBytes / 1073741824) + " GB.")
                    + " Most of it is in \"" + largest + "\". Choose the folder of the project itself, or list folders that are not needed in a .gitignore file.");
            }
        }

        // Only a shortcut to avoid sending large folders. The platform applies all rules exactly.
        void ReadSimpleRules(FileInfo file, string prefix)
        {
            string[] lines;
            try { lines = File.ReadAllLines(file.FullName, Encoding.UTF8); } catch (IOException) { return; } catch (UnauthorizedAccessException) { return; }
            foreach (string line in lines) if (line.TrimStart().StartsWith("!")) return;
            foreach (string line in lines)
            {
                string rule = line.Trim();
                if (rule.Length == 0 || rule.StartsWith("#") || rule.IndexOfAny(new[] { '*', '?', '[', '\\' }) >= 0) continue;
                rule = rule.TrimEnd('/');
                if (rule.Length == 0) continue;
                if (rule.StartsWith("/")) ignored.Add(prefix + rule.Substring(1));
                else if (rule.IndexOf('/') >= 0) ignored.Add(prefix + rule);
                else if (prefix.Length == 0) ignored.Add("**/" + rule);
                else ignored.Add(prefix + rule);
            }
        }
    }

    public static class LinkCheck
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct FindData
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            public uint SizeHigh, SizeLow, ReparseTag, Reserved;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr FindFirstFileW(string name, out FindData data);
        [DllImport("kernel32.dll")]
        static extern bool FindClose(IntPtr handle);

        public static bool IsLink(FileSystemInfo entry)
        {
            if ((entry.Attributes & FileAttributes.ReparsePoint) == 0) return false;
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) return true;

            // OneDrive marks ordinary files the same way. Only links and junctions are left out.
            FindData data;
            IntPtr handle = FindFirstFileW(entry.FullName, out data);
            if (handle == new IntPtr(-1)) return true;
            FindClose(handle);
            return data.ReparseTag == 0xA000000C || data.ReparseTag == 0xA0000003;
        }
    }

    public class TarWriter
    {
        readonly Stream output;
        readonly byte[] buffer = new byte[128 * 1024];

        public TarWriter(Stream output) { this.output = output; }

        // Returns false when the file cannot be read, for example because a program locks it.
        public bool TryAdd(ScannedFile file)
        {
            FileStream input;
            try { input = new FileStream(file.FullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete); }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }

            using (input)
            {
                long size = input.Length;
                WriteName(file.Name);
                WriteHeader(ShortName(file.Name), size, '0', file.Modified);

                // A file may change while it is read. The announced size is always kept.
                long remaining = size;
                while (remaining > 0)
                {
                    int read = input.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
                    if (read <= 0)
                    {
                        Array.Clear(buffer, 0, buffer.Length);
                        read = (int)Math.Min(buffer.Length, remaining);
                    }
                    output.Write(buffer, 0, read);
                    remaining -= read;
                }
                Pad(size);
            }
            return true;
        }

        public void Finish() { output.Write(new byte[1024], 0, 1024); }

        static bool IsPlain(string name)
        {
            if (name.Length > 100) return false;
            foreach (char character in name) if (character > '~') return false;
            return true;
        }

        static string ShortName(string name) { return IsPlain(name) ? name : "file"; }

        // Long and international names travel in a POSIX extended header, encoded as UTF-8.
        void WriteName(string name)
        {
            if (IsPlain(name)) return;
            byte[] text = Encoding.UTF8.GetBytes(" path=" + name.Normalize(NormalizationForm.FormC) + "\n");
            int length = text.Length + 1;
            while (length.ToString(CultureInfo.InvariantCulture).Length + text.Length != length) length = length.ToString(CultureInfo.InvariantCulture).Length + text.Length;
            byte[] prefix = Encoding.ASCII.GetBytes(length.ToString(CultureInfo.InvariantCulture));
            WriteHeader("PaxHeader", length, 'x', DateTime.UtcNow);
            output.Write(prefix, 0, prefix.Length);
            output.Write(text, 0, text.Length);
            Pad(length);
        }

        void Pad(long size)
        {
            int rest = (int)(size % 512);
            if (rest > 0) output.Write(new byte[512 - rest], 0, 512 - rest);
        }

        void WriteHeader(string name, long size, char type, DateTime modified)
        {
            byte[] header = new byte[512];
            Put(header, 0, name);
            Put(header, 100, "0000644\0");
            Put(header, 108, "0000000\0");
            Put(header, 116, "0000000\0");
            Put(header, 124, Convert.ToString(size, 8).PadLeft(11, '0') + "\0");
            long seconds = Math.Max(0, (long)(modified - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds);
            Put(header, 136, Convert.ToString(seconds, 8).PadLeft(11, '0') + "\0");
            Put(header, 148, "        ");
            header[156] = (byte)type;
            Put(header, 257, "ustar\0" + "00");
            int sum = 0;
            foreach (byte value in header) sum += value;
            Put(header, 148, Convert.ToString(sum, 8).PadLeft(6, '0') + "\0 ");
            output.Write(header, 0, 512);
        }

        static void Put(byte[] header, int offset, string text)
        {
            byte[] bytes = Encoding.ASCII.GetBytes(text);
            Array.Copy(bytes, 0, header, offset, bytes.Length);
        }
    }

    // What the dashboard shows about the computer itself. Docker only sees its own share.
    public static class HostInformation
    {
        [StructLayout(LayoutKind.Sequential)]
        class MemoryStatus
        {
            public uint Length = 64;
            public uint Load;
            public ulong Total, Free, PageTotal, PageFree, VirtualTotal, VirtualFree, Extended;
        }
        [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx([In, Out] MemoryStatus status);
        [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);

        static long lastIdle, lastBusy;

        public static string ToJson()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) return "{}";
            try
            {
                MemoryStatus memory = new MemoryStatus();
                GlobalMemoryStatusEx(memory);
                long idle, kernel, user;
                GetSystemTimes(out idle, out kernel, out user);
                long busy = kernel + user;
                string cpu = "null";
                if (lastBusy > 0 && busy > lastBusy) cpu = Math.Round(100.0 * (1.0 - (double)(idle - lastIdle) / (busy - lastBusy)), 1).ToString(CultureInfo.InvariantCulture);
                lastIdle = idle;
                lastBusy = busy;
                DriveInfo drive = new DriveInfo(Environment.GetEnvironmentVariable("SystemDrive") ?? "C:");
                return "{\"host\":{\"computerName\":" + FolderHelper.Json(Environment.MachineName)
                    + ",\"operatingSystem\":" + FolderHelper.Json("Windows " + (Environment.OSVersion.Version.Build >= 22000 ? "11" : "10"))
                    + ",\"cpuPercent\":" + cpu + ",\"memoryTotalBytes\":" + memory.Total + ",\"memoryFreeBytes\":" + memory.Free
                    + ",\"diskTotalBytes\":" + drive.TotalSize + ",\"diskFreeBytes\":" + drive.AvailableFreeSpace
                    + ",\"lanAddresses\":[" + string.Join(",", LanAddresses().ToArray()) + "]}}";
            }
            catch (Exception) { return "{}"; }
        }

        static List<string> LanAddresses()
        {
            List<string> addresses = new List<string>();
            foreach (NetworkInterface network in NetworkInterface.GetAllNetworkInterfaces())
            {
                IPInterfaceProperties properties = network.GetIPProperties();
                List<IPAddress> routers = new List<IPAddress>();
                foreach (GatewayIPAddressInformation gateway in properties.GatewayAddresses) routers.Add(gateway.Address);
                if (network.OperationalStatus != OperationalStatus.Up || !LeadsToHomeNetwork(network.NetworkInterfaceType, routers)) continue;
                foreach (UnicastIPAddressInformation address in properties.UnicastAddresses)
                    if (address.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(address.Address)) addresses.Add(FolderHelper.Json(address.Address.ToString()));
            }
            return addresses;
        }

        // Virtual adapters of WSL and Docker have no router, and a VPN names 0.0.0.0 or is a tunnel.
        // Phones cannot open their addresses.
        public static bool LeadsToHomeNetwork(NetworkInterfaceType type, IEnumerable<IPAddress> routers)
        {
            if (type == NetworkInterfaceType.Tunnel || type == NetworkInterfaceType.Ppp) return false;
            foreach (IPAddress router in routers) if (router.AddressFamily == AddressFamily.InterNetwork && !IPAddress.Any.Equals(router)) return true;
            return false;
        }
    }

    // Shown by Windows in the corner of the screen. Clicking it opens the dashboard.
    public static class Notifications
    {
        public static void Show(string title, string text)
        {
            FolderHelper.Log("notification: " + title);
#if WINDOWS_DESKTOP
            string address = FolderHelper.DashboardAddress;
            Thread thread = new Thread(delegate()
            {
                try
                {
                    using (NotifyIcon icon = new NotifyIcon { Icon = System.Drawing.SystemIcons.Information, Text = "Vcloudrunner", Visible = true })
                    {
                        icon.BalloonTipClicked += delegate { System.Diagnostics.Process.Start(address); };
                        icon.ShowBalloonTip(10000, title, text, ToolTipIcon.Warning);
                        for (int step = 0; step < 100; step++) { Application.DoEvents(); Thread.Sleep(100); }
                    }
                }
                catch (Exception error) { FolderHelper.Log("the notification could not be shown: " + error.Message); }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
#endif
        }
    }

    public static class FolderDialog
    {
#if WINDOWS_DESKTOP
        [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog { }

        [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr parent);
            void SetFileTypes(uint count, IntPtr types);
            void SetFileTypeIndex(uint index);
            void GetFileTypeIndex(out uint index);
            void Advise(IntPtr events, out uint cookie);
            void Unadvise(uint cookie);
            void SetOptions(uint options);
            void GetOptions(out uint options);
            void SetDefaultFolder(IShellItem folder);
            void SetFolder(IShellItem folder);
            void GetFolder(out IShellItem folder);
            void GetCurrentSelection(out IShellItem item);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem item);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr context, ref Guid handler, ref Guid type, out IntPtr result);
            void GetParent(out IShellItem parent);
            void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        }

        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);

        public static string Choose(string title)
        {
            const uint PickFolders = 0x20, FileSystemOnly = 0x40, PathMustExist = 0x800;
            const uint FileSystemPath = 0x80058000;
            const int Cancelled = unchecked((int)0x800704C7);

            // The browser is in front, so an invisible topmost window brings the dialog forward.
            using (Form owner = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Opacity = 0, Width = 1, Height = 1, StartPosition = FormStartPosition.CenterScreen })
            {
                owner.Show();
                SetForegroundWindow(owner.Handle);
                try
                {
                    IFileDialog dialog = (IFileDialog)new FileOpenDialog();
                    uint options;
                    dialog.GetOptions(out options);
                    dialog.SetOptions(options | PickFolders | FileSystemOnly | PathMustExist);
                    dialog.SetTitle(title);
                    dialog.SetOkButtonLabel("Use this folder");
                    int result = dialog.Show(owner.Handle);
                    if (result == Cancelled) return null;
                    Marshal.ThrowExceptionForHR(result);
                    IShellItem item;
                    dialog.GetResult(out item);
                    string path;
                    item.GetDisplayName(FileSystemPath, out path);
                    return path;
                }
                catch (Exception error)
                {
                    FolderHelper.Log("the modern folder window is not available: " + error.Message);
                    using (FolderBrowserDialog simple = new FolderBrowserDialog { Description = title, ShowNewFolderButton = true })
                        return simple.ShowDialog(owner) == DialogResult.OK ? simple.SelectedPath : null;
                }
            }
        }
        public static string ChooseFile(string title, string filter)
        {
            using (Form owner = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Opacity = 0, Width = 1, Height = 1, StartPosition = FormStartPosition.CenterScreen })
            using (OpenFileDialog dialog = new OpenFileDialog { Title = title, Filter = filter, CheckFileExists = true })
            {
                owner.Show();
                SetForegroundWindow(owner.Handle);
                return dialog.ShowDialog(owner) == DialogResult.OK ? dialog.FileName : null;
            }
        }
#else
        // Development computers without Windows have no windows to choose in.
        public static string ChooseFile(string title, string filter) { return Choose(title); }

        public static string Choose(string title)
        {
            string file = Environment.GetEnvironmentVariable("VCR_TEST_FOLDER_FILE");
            if (string.IsNullOrEmpty(file)) throw new HelperException("NO_WINDOW", "Choosing a folder is only possible on Windows.");
            string path = File.ReadAllText(file).Trim();
            return path.Length == 0 ? null : path;
        }
#endif
    }
}
