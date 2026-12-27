export type RecoveryAction = 'retry' | 'rebuild' | 'configuration' | 'settings' | 'storage' | 'versions' | 'logs' | 'source' | 'access';

export interface FailureHelp {
  /** What happened. */
  title: string;
  /** Why it probably happened. */
  reason: string;
  /** What to do about it, most useful first. */
  steps: string[];
  actions: RecoveryAction[];
}

type Rule = [pattern: RegExp, help: FailureHelp];

const BUILD_RULES: Rule[] = [
  [/package\.json and package-lock\.json.*in sync|lock file.*does not satisfy|frozen-lockfile|lockfile.*(outdated|needs to be updated)/is, {
    title: 'The list of installed packages is out of date',
    reason: 'package.json was changed, but the lock file next to it was not updated.',
    steps: ['Run the install command of the project once on your computer, for example "npm install".', 'Then deploy the folder again.'],
    actions: ['source']
  }],
  [/EBADENGINE|Unsupported engine|engine "node" is incompatible/i, {
    title: 'The project needs another Node.js version',
    reason: 'The project only accepts certain versions of Node.js or its package manager.',
    steps: ['Open Configuration and enter the Node.js version that the project asks for.'],
    actions: ['configuration']
  }],
  [/gyp ERR|node-gyp|find Python|make: not found/i, {
    title: 'A package has to be compiled, but the tools for it are missing',
    reason: 'One of the packages contains native code and offers no ready-made version.',
    steps: ['Open Configuration, then Advanced, and add these system packages: python3 make g++'],
    actions: ['configuration']
  }],
  [/heap out of memory|exit code:? 137|Killed$/im, {
    title: 'The build ran out of memory',
    reason: 'Building needs more memory than Docker may use at the moment.',
    steps: ['Stop applications you do not need right now and try again.', 'Or give Docker more memory in the .wslconfig file of your user folder.'],
    actions: ['retry']
  }],
  [/ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|network|TLS handshake/i, {
    title: 'A download was interrupted',
    reason: 'A package could not be downloaded, usually because of the internet connection.',
    steps: ['Check the internet connection and try again.'],
    actions: ['retry']
  }],
  [/Missing script|missing script/i, {
    title: 'The build command does not exist',
    reason: 'The project has no script with the configured name in package.json.',
    steps: ['Open Configuration and correct or remove the build command.'],
    actions: ['configuration']
  }],
  [/(sh|\/bin\/sh): .*: not found|command not found/i, {
    title: 'A command was not found',
    reason: 'The build uses a program that is not part of the project.',
    steps: ['Check the commands under Settings, Advanced.', 'If the program is a package, add it to the project and deploy again.'],
    actions: ['configuration', 'source']
  }],
  [/Module not found|Cannot find module|Could not resolve|Can't resolve/i, {
    title: 'A file or package is missing',
    reason: 'The code uses something that is not in the project folder. Windows ignores upper and lower case in file names, but Linux does not, so this often is a name with different capitals.',
    steps: ['Compare the name in the message with the real file name, including capitals.', 'Check that the package is listed in package.json.'],
    actions: ['source']
  }],
  [/error TS\d+|Type error|SyntaxError|ESLint/i, {
    title: 'The code contains an error',
    reason: 'The project itself could not be compiled.',
    steps: ['Fix the error shown below in the project, then deploy again.'],
    actions: ['source']
  }],
  [/environment is invalid|invalid environment|must be a valid|production requires|Invalid url|ZodError/i, {
    title: 'A setting has a value that the project does not accept',
    reason: 'The project checks its settings before it runs, and one of them did not pass.',
    steps: ['Read below which setting is meant and what is expected.', 'Change it under Settings, then try again.'],
    actions: ['settings', 'storage']
  }],
  [/DATABASE_URL|P1001|P1012|Environment variable not found|is not defined|Missing required env/i, {
    title: 'A setting is missing during the build',
    reason: 'The project needs a setting, such as a database address, before it can be built.',
    steps: ['Add the setting that is named below under Settings, then try again.'],
    actions: ['settings', 'storage']
  }]
];

const READY_RULES: Rule[] = [
  [/(EHOSTUNREACH|No route to host|Host is unreachable)[^\n]*\b(10\.\d|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|host\.docker\.internal/i, {
    title: 'The application needs a device in your home',
    reason: 'It tries to reach another device in your home network, or a program on this computer. Vcloudrunner keeps applications away from both until you allow it.',
    steps: ['If you trust the application, open Access and tick "This application may use other devices in my home". Then start it again.'],
    actions: ['access', 'retry']
  }],
  [/P3009|P3018|migration.*failed/i, {
    title: 'A change to the database failed',
    reason: 'One of the migrations of the project stopped with an error. The database remembers this and refuses further changes until it is resolved.',
    steps: ['Read the message below. It names the migration and the reason.', 'Correct the migration in the project and deploy again.', 'If the database is new and empty, delete it under Data and create it again.'],
    actions: ['storage', 'source']
  }],
  [/ECONNREFUSED.*(5432|127\.0\.0\.1:5432|::1:5432)|Can't reach database|P1001|password authentication failed/is, {
    title: 'The application cannot reach its database',
    reason: 'The database address points to another computer, or no database is connected.',
    steps: ['Connect a database under Data.', 'Remove an old DATABASE_URL under Settings if it contains "localhost".'],
    actions: ['storage', 'settings']
  }],
  [/ECONNREFUSED.*6379/is, {
    title: 'The application cannot reach Redis',
    reason: 'The Redis address points to this container instead of a Redis server.',
    steps: ['Add a Redis server under Data.', 'If you use another one, check REDIS_URL under Settings.'],
    actions: ['storage', 'settings']
  }],
  [/relation ".*" does not exist|P2021|no such table/i, {
    title: 'The database has no tables yet',
    reason: 'The database is connected, but the changes that create its tables have not been applied.',
    steps: ['Open Configuration and enter the command that prepares the database, for example "npx prisma migrate deploy".'],
    actions: ['configuration']
  }],
  [/Environment variable|is required|must be set|is not set|Missing .*(env|variable|secret)|undefined.*process\.env/i, {
    title: 'A setting is missing',
    reason: 'The application stopped because it needs a setting that has no value.',
    steps: ['Add the setting that is named in the messages below, then try again.'],
    actions: ['settings']
  }],
  [/EADDRINUSE/i, {
    title: 'The application tried to use its port twice',
    reason: 'Two parts of the application listen on the same port.',
    steps: ['Check the start command under Settings, Advanced.'],
    actions: ['configuration']
  }],
  [/EACCES|permission denied|EROFS/i, {
    title: 'The application may not write to a folder',
    reason: 'It tries to save files in a place that belongs to the system.',
    steps: ['Add a storage folder for the path in the message under Data.'],
    actions: ['storage']
  }]
];

const BY_CODE: Record<string, FailureHelp> = {
  DEPLOYMENT_NOT_READY: {
    title: 'The application did not start correctly',
    reason: 'It was built, but it stopped or did not answer.',
    steps: ['Read the last messages of the application below.', 'Check that the port under Settings, Advanced, is the one the application uses.'],
    actions: ['configuration', 'settings', 'retry']
  },
  DEPLOYMENT_OUT_OF_MEMORY: {
    title: 'The application needs more memory',
    reason: 'It used more memory than its limit and was stopped.',
    steps: ['Raise the memory limit under Settings and try again.'],
    actions: ['configuration']
  },
  DEPLOYMENT_RELEASE_COMMAND_FAILED: {
    title: 'Preparing the database failed',
    reason: 'The command that runs before the start reported an error, so the new version was not used.',
    steps: ['Read the messages below. They usually name the table or migration.', 'Check that a database is connected.'],
    actions: ['storage', 'configuration', 'retry']
  },
  DEPLOYMENT_TIMEOUT: {
    title: 'The deployment took too long',
    reason: 'It was stopped after the time limit.',
    steps: ['Try again. Downloads that finished are kept, so the next attempt is faster.'],
    actions: ['retry']
  },
  DEPLOYMENT_DISK_FULL: {
    title: 'The disk is full',
    reason: 'There was no space left to build the application.',
    steps: ['Free up at least 10 GB on this computer.', 'Remove projects you no longer need.'],
    actions: ['retry']
  },
  DEPLOYMENT_SOURCE_UNAVAILABLE: {
    title: 'The code could not be loaded',
    reason: 'The repository, branch or stored folder copy is not available.',
    steps: ['Check the source under Settings.', 'Deploy from the folder again.'],
    actions: ['configuration', 'source']
  },
  DEPLOYMENT_REPOSITORY_AUTH_FAILED: {
    title: 'The repository cannot be opened',
    reason: 'It is private, or its address is wrong.',
    steps: ['Connect GitHub under Settings, or check the address of the repository.'],
    actions: ['configuration']
  },
  DEPLOYMENT_REPOSITORY_NOT_FOUND: {
    title: 'The repository was not found',
    reason: 'Its address is wrong, or it was deleted or renamed.',
    steps: ['Check the address of the repository under Settings, Source.'],
    actions: ['configuration']
  },
  DEPLOYMENT_IMAGE_UNAVAILABLE: {
    title: 'The version is not available',
    reason: 'The image could not be downloaded, or it was already removed from this computer.',
    steps: ['Check the name of the image, or choose another version.'],
    actions: ['configuration', 'versions']
  },
  DEPLOYMENT_DOCKERFILE_NOT_FOUND: {
    title: 'Vcloudrunner does not know how to run this project',
    reason: 'No supported type of application was found in the folder.',
    steps: ['Choose the type of application under Settings, Advanced.'],
    actions: ['configuration']
  },
  CONTAINER_MISSING: {
    title: 'The application was removed outside Vcloudrunner',
    reason: 'Its container was deleted, for example in Docker Desktop.',
    steps: ['Wait a minute. It is usually brought back by itself.', 'If it stays off, deploy it again. Stored data is kept.'],
    actions: ['retry']
  },
  DEPLOYMENT_STUCK: {
    title: 'The deployment was interrupted',
    reason: 'Vcloudrunner or the computer stopped while it was running.',
    steps: ['Try again.'],
    actions: ['retry']
  }
};

/** Explains a failed deployment. `output` may contain the last messages of the build or the app. */
export function explainFailure(code: string | null, message: string | null, output = ''): FailureHelp {
  const text = `${message ?? ''}\n${output}`;
  const rules = code === 'DEPLOYMENT_BUILD_FAILED' ? BUILD_RULES
    : code === 'DEPLOYMENT_NOT_READY' || code === 'DEPLOYMENT_RELEASE_COMMAND_FAILED' ? READY_RULES : [];
  const match = rules.find(([pattern]) => pattern.test(text));
  if (match) {
    return match[1];
  }

  return BY_CODE[code ?? ''] ?? (code === 'DEPLOYMENT_BUILD_FAILED'
    ? {
        title: 'The application could not be built',
        reason: 'One of the build steps reported an error.',
        steps: ['Read the last messages below. The first error usually names the problem.'],
        actions: ['configuration', 'source', 'retry']
      }
    : {
        title: 'The deployment failed',
        reason: 'Something unexpected happened.',
        steps: ['Try again. If it keeps happening, save diagnostic information from the Vcloudrunner menu.'],
        actions: ['retry']
      });
}
