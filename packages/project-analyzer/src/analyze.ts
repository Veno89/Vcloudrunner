import { parse as parseYaml } from 'yaml';

import { parseEnvText } from './env-file.js';
import {
  allDependencies,
  analyzeNodeProject,
  join,
  readPackageJson,
  type NodeProject
} from './node-service.js';
import type {
  AnalysisNotice,
  AnalysisReadiness,
  ComposeServiceHint,
  EnvSuggestion,
  EnvVariableHint,
  ProjectAnalysis,
  ProjectFiles,
  ScheduledJobHint,
  ServiceCandidate
} from './types.js';

const ENV_EXAMPLE_NAMES = ['.env.example', '.env.sample', '.env.template', '.env.dist', 'env.example', 'example.env', '.env.local.example'];
const COMPOSE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
const PLACEHOLDER = /^(<.*>|\.{3,}|x{3,}|\*{3,})$|replace[-_ ]?(me|with|this)|change[-_ ]?(me|this)|your[-_ ]|\bexample[-_](key|secret|token)|^(todo|secret|password|changeit)$/i;
const GENERATED_SECRET = /(^|_)(JWT|SESSION|AUTH|NEXTAUTH|COOKIE|CRON|APP|ENCRYPTION|SIGNING|CSRF|BETTER_AUTH)_(SECRET|KEY)$|(^|_)(SECRET_KEY_BASE|APP_SECRET|SECRET_KEY)$/;
const APP_URL = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|NUXT_PUBLIC_|REACT_APP_)?(APP|BASE|SITE|PUBLIC|NEXTAUTH|AUTH|BETTER_AUTH|WEB|FRONTEND|CLIENT|SERVER)_(URL|ORIGIN)$|^(ORIGIN|CORS_ORIGIN|ALLOWED_ORIGIN)$/;
const BUILD_TIME = /^(NEXT_PUBLIC_|VITE_|REACT_APP_|PUBLIC_|NUXT_PUBLIC_|EXPO_PUBLIC_|GATSBY_)/;
const POSTGRES_URL = /^(DATABASE_URL|POSTGRES_URL|POSTGRESQL_URL|PG_URL|DB_URL|PGURL|POSTGRES_PRISMA_URL|\w+_DATABASE_URL)$/;
const REDIS_URL = /^(REDIS_URL|REDIS_URI|KV_URL|QUEUE_REDIS_URL|CACHE_URL)$/;

async function readJson(files: ProjectFiles, path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await files.read(path) ?? 'null');
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function workspacePatterns(files: ProjectFiles, rootWorkspaces: unknown): Promise<string[]> {
  const declared = Array.isArray(rootWorkspaces)
    ? rootWorkspaces
    : (rootWorkspaces as { packages?: unknown } | undefined)?.packages;
  if (Array.isArray(declared)) {
    return declared.filter((item): item is string => typeof item === 'string');
  }

  const pnpm = await files.read('pnpm-workspace.yaml');
  if (pnpm) {
    try {
      const packages = (parseYaml(pnpm) as { packages?: unknown } | null)?.packages;
      return Array.isArray(packages) ? packages.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  return [];
}

function matchesWorkspace(directory: string, patterns: string[]) {
  return patterns.some((pattern) => {
    const source = pattern.replace(/^\.\//, '').replace(/\/$/, '').split('**')
      .map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+'))
      .join('.+');
    return new RegExp(`^${source}$`).test(directory);
  });
}

async function findNodeProjects(files: ProjectFiles): Promise<NodeProject[]> {
  const rootPackage = await readPackageJson(files, '.');
  const patterns = await workspacePatterns(files, rootPackage?.workspaces);
  const directories = files.paths
    .filter((path) => path.endsWith('/package.json') && path.split('/').length <= 4)
    .map((path) => path.slice(0, -'/package.json'.length))
    .filter((directory) => !/(^|\/)(node_modules|vendor|test|tests|__tests__|e2e|examples?|fixtures|templates?|docs)(\/|$)/.test(directory));
  const projects: NodeProject[] = rootPackage ? [{ root: '.', pkg: rootPackage, workspaceMember: false }] : [];

  for (const directory of directories.sort()) {
    const pkg = await readPackageJson(files, directory);
    if (pkg) {
      projects.push({ root: directory, pkg, workspaceMember: matchesWorkspace(directory, patterns) });
    }
  }

  return projects;
}

async function findDockerfiles(files: ProjectFiles): Promise<ServiceCandidate[]> {
  const candidates: ServiceCandidate[] = [];
  const paths = files.paths.filter((path) => /(^|\/)Dockerfile$/i.test(path) && path.split('/').length <= 3).slice(0, 8);

  for (const path of paths) {
    const text = await files.read(path);
    if (!text) {
      continue;
    }

    const lines = text.split(/\r?\n/);
    const stages: Array<{ name: string | null; ports: number[]; runs: boolean }> = [];
    for (const line of lines) {
      const from = /^\s*FROM\s+(?:--\S+\s+)*\S+(?:\s+AS\s+(\S+))?/i.exec(line);
      if (from) {
        stages.push({ name: from[1] ?? null, ports: [], runs: false });
      }
      const stage = stages.at(-1);
      const expose = /^\s*EXPOSE\s+(.+)$/i.exec(line);
      if (stage && expose) {
        stage.ports.push(...[...expose[1]!.matchAll(/(\d+)(?:\/(tcp|udp))?/gi)].filter((match) => match[2]?.toLowerCase() !== 'udp').map((match) => Number(match[1])));
      }
      if (stage && /^\s*(CMD|ENTRYPOINT)\b/i.test(line)) {
        stage.runs = true;
      }
    }

    const directory = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.';
    const runnable = stages.filter((stage, index) => stage.runs || index === stages.length - 1);
    const several = runnable.length > 1 && runnable.every((stage) => stage.name);

    for (const stage of several ? runnable : stages.slice(-1)) {
      const port = stage.ports[0];
      const suffix = several ? stage.name! : directory === '.' ? 'app' : directory.split('/').at(-1)!;
      const name = suffix.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 32) || 'app';
      candidates.push({
        id: `${path}#${stage.name ?? 'final'}`,
        name,
        label: several ? `Docker service "${stage.name}"` : 'Application with its own Dockerfile',
        root: directory,
        kind: 'web',
        build: {
          kind: 'dockerfile',
          framework: 'Docker',
          dockerfilePath: path,
          ...(several ? { dockerfileTarget: stage.name! } : {})
        },
        port: port ?? 3000,
        volumes: [],
        usesWebSockets: false,
        confidence: several ? 'medium' : port ? 'high' : 'low',
        reasons: [
          `Uses ${path}${several ? `, stage "${stage.name}"` : ''}`,
          ...(port ? [`Listens on port ${port}`] : ['The Dockerfile does not say which port the application uses'])
        ]
      });
    }
  }

  return candidates;
}

function findStaticSite(files: ProjectFiles): ServiceCandidate | null {
  const directory = ['.', 'public', 'dist', 'build', 'site', 'www', 'docs', 'src'].find((root) => files.paths.includes(join(root, 'index.html')));
  if (!directory) {
    return null;
  }

  return {
    id: 'static-site', name: 'app', label: 'Website (HTML)', root: '.', kind: 'web', port: 3000, volumes: [], usesWebSockets: false,
    build: { kind: 'static', framework: 'HTML', outputDirectory: directory },
    confidence: 'high',
    reasons: [directory === '.' ? 'Contains an index.html page' : `Contains an index.html page in the "${directory}" folder`]
  };
}

async function findPython(files: ProjectFiles): Promise<ServiceCandidate | null> {
  const requirements = await files.read('requirements.txt');
  const pyproject = await files.read('pyproject.toml');
  if (requirements === null && pyproject === null) {
    return null;
  }

  const text = `${requirements ?? ''}\n${pyproject ?? ''}`.toLowerCase();
  const entry = ['main.py', 'app.py', 'server.py', 'wsgi.py', 'app/main.py', 'src/main.py'].find((path) => files.paths.includes(path));
  const module = entry?.replace(/\.py$/, '').replace(/\//g, '.');
  const manage = files.paths.includes('manage.py');
  const wsgi = files.paths.find((path) => /^[^/]+\/wsgi\.py$/.test(path));
  const gunicorn = /\bgunicorn\b/.test(text) ? '' : ' gunicorn';
  const framework = /\bfastapi\b|\bstarlette\b/.test(text) ? 'FastAPI' : /\bdjango\b/.test(text) ? 'Django' : /\bflask\b/.test(text) ? 'Flask' : null;
  const install = requirements !== null ? 'pip install --user -r requirements.txt' : 'pip install --user .';
  const start = framework === 'FastAPI' && module
    ? `python -m uvicorn ${module}:app --host 0.0.0.0 --port 3000`
    : framework === 'Flask' && module
      ? `python -m gunicorn ${module}:app --bind 0.0.0.0:3000`
      : framework === 'Django' && manage && wsgi
        ? `python -m gunicorn ${wsgi.split('/')[0]}.wsgi --bind 0.0.0.0:3000`
        : entry ? `python ${entry}` : null;
  if (!start) {
    return null;
  }

  return {
    id: 'python', name: 'app', label: framework ? `${framework} application` : 'Python application', root: '.', kind: 'web', port: 3000, volumes: [], usesWebSockets: false,
    build: {
      kind: 'python', framework: framework ?? 'Python',
      installCommand: `${install}${framework === 'FastAPI' ? (/\buvicorn\b|fastapi\[/.test(text) ? '' : ' uvicorn') : framework ? gunicorn : ''}`,
      startCommand: start
    },
    confidence: framework ? 'medium' : 'low',
    reasons: [`Uses ${framework ?? 'Python'} and starts from ${entry ?? 'manage.py'}`]
  };
}

async function readCompose(files: ProjectFiles): Promise<ComposeServiceHint[]> {
  const path = COMPOSE_NAMES.find((name) => files.paths.includes(name));
  const text = path ? await files.read(path) : null;
  if (!text) {
    return [];
  }

  try {
    const services = (parseYaml(text, { merge: true, maxAliasCount: 200 }) as { services?: Record<string, { image?: unknown; build?: unknown } | null> } | null)?.services ?? {};
    return Object.entries(services).slice(0, 30).map(([name, service]) => {
      const image = typeof service?.image === 'string' ? service.image : undefined;
      const build = service?.build !== undefined;
      const imageName = image?.split('@')[0]!.split(':')[0]!.split('/').at(-1) ?? '';
      return {
        name,
        ...(image ? { image } : {}),
        build,
        role: !build && /^(postgres|postgis|pgvector|timescaledb)/.test(imageName) ? 'postgres' as const
          : !build && /^(redis|valkey|keydb)/.test(imageName) ? 'redis' as const
            : build ? 'application' as const : 'other' as const
      };
    });
  } catch {
    return [];
  }
}

async function collectEnv(files: ProjectFiles, roots: string[]): Promise<EnvVariableHint[]> {
  const hints = new Map<string, EnvVariableHint>();

  for (const root of ['.', ...roots.filter((item) => item !== '.')]) {
    for (const name of ENV_EXAMPLE_NAMES) {
      const text = await files.read(join(root, name));
      if (text === null) {
        continue;
      }

      for (const entry of parseEnvText(text)) {
        if (hints.has(entry.key) || ['NODE_ENV', 'PORT', 'HOST', 'HOSTNAME'].includes(entry.key)) {
          continue;
        }

        const placeholder = PLACEHOLDER.test(entry.value);
        const pointsHere = /localhost|127\.0\.0\.1/.test(entry.value);
        const suggestion: EnvSuggestion | undefined = POSTGRES_URL.test(entry.key) ? 'database-url'
          : REDIS_URL.test(entry.key) ? 'redis-url'
            : GENERATED_SECRET.test(entry.key) ? 'generate-secret'
              : APP_URL.test(entry.key) ? 'app-url' : undefined;
        const requiredByComment = /\brequired\b(?!\s+(when|if|for|only|by|once|unless))/i.test(entry.comment) && !/\bnot required\b|\boptional\b|\bonly\b/i.test(entry.comment);
        const example = entry.value && !placeholder && suggestion !== 'generate-secret' ? entry.value : undefined;

        hints.set(entry.key, {
          key: entry.key,
          required: !entry.commented && !/\boptional\b/i.test(entry.comment)
            && (placeholder || requiredByComment || (suggestion !== undefined && (suggestion !== 'app-url' || pointsHere))),
          ...(example ? { example } : {}),
          ...(entry.comment ? { description: entry.comment.slice(0, 300) } : {}),
          ...(suggestion ? { suggestion } : {}),
          buildTime: BUILD_TIME.test(entry.key)
        });
      }
    }
  }

  return [...hints.values()];
}

async function findSchedules(files: ProjectFiles): Promise<ScheduledJobHint[]> {
  const jobs: ScheduledJobHint[] = [];

  for (const path of files.paths.filter((item) => /^netlify\/functions\/[^/]+\.(m?js|ts)$/.test(item)).slice(0, 20)) {
    const text = await files.read(path) ?? '';
    const schedule = /schedule\s*[:(]\s*['"]([^'"]+)['"]/.exec(text)?.[1];
    if (schedule) {
      const target = /new URL\(\s*['"](\/[^'"]+)['"]/.exec(text)?.[1];
      jobs.push({ name: path.split('/').at(-1)!.replace(/\.\w+$/, ''), schedule, ...(target ? { path: target } : {}) });
    }
  }

  const vercel = await readJson(files, 'vercel.json');
  for (const cron of Array.isArray(vercel?.crons) ? vercel.crons as Array<{ path?: unknown; schedule?: unknown }> : []) {
    if (typeof cron.path === 'string' && typeof cron.schedule === 'string') {
      jobs.push({ name: cron.path.replace(/^\/+/, '').replace(/[^a-z0-9]+/gi, '-'), schedule: cron.schedule, path: cron.path });
    }
  }

  return jobs;
}

/** Works out how a project can be hosted, without running any of its code. */
export async function analyzeProject(files: ProjectFiles, options: { folderName?: string } = {}): Promise<ProjectAnalysis> {
  const notices: AnalysisNotice[] = [];
  const nodeProjects = await findNodeProjects(files);
  const candidates: ServiceCandidate[] = [];

  for (const project of nodeProjects) {
    candidates.push(...await analyzeNodeProject(files, project));
  }
  // A workspace root usually only delegates to its members.
  if (nodeProjects[0]?.root === '.' && nodeProjects[0].pkg.workspaces && candidates.some((candidate) => candidate.root !== '.')) {
    const delegates = candidates.filter((candidate) => candidate.root === '.' && candidate.confidence !== 'high');
    delegates.forEach((candidate) => candidates.splice(candidates.indexOf(candidate), 1));
  }

  const dockerfiles = await findDockerfiles(files);
  const singleDockerfile = dockerfiles.length === 1 && dockerfiles[0]!.confidence === 'high' ? dockerfiles[0]! : null;
  const python = await findPython(files);
  if (python) {
    candidates.push(python);
  }
  if (candidates.length === 0) {
    const site = findStaticSite(files);
    if (site) {
      candidates.push(site);
    }
  }
  candidates.push(...dockerfiles);

  // Persistent files: SQLite databases and folders that the project configures for uploads.
  const env = await collectEnv(files, nodeProjects.map((project) => project.root));
  const everyDependency = Object.assign({}, ...nodeProjects.map((project) => allDependencies(project.pkg))) as Record<string, string>;
  const depends = (name: string) => everyDependency[name] !== undefined;
  for (const hint of env.filter((item) => /(^|_)(DIR|DIRECTORY|PATH|FOLDER)$/.test(item.key) && item.example && !/^[a-z]+:/i.test(item.example))) {
    const relative = hint.example!.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!/(upload|storage|data|media|files|save|db)/i.test(`${hint.key} ${relative}`) || relative.startsWith('/') || relative.includes('..') || /\.[a-z0-9]{1,5}$/i.test(relative)) {
      continue;
    }
    for (const candidate of candidates.filter((item) => item.build.kind === 'node')) {
      candidate.volumes.push({ name: relative.split('/').at(-1)!.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'data', mountPath: `/app/${relative}` });
    }
  }
  if (['better-sqlite3', 'sqlite3', 'libsql', '@libsql/client'].some(depends)) {
    notices.push({ code: 'sqlite', level: 'warning', title: 'Uses a database file', detail: 'This project uses SQLite. Add the folder of the database file under "Folders to keep", or its data is lost with every update.' });
  }

  // Databases.
  const prismaPath = files.paths.find((path) => /(^|\/)schema\.prisma$/.test(path));
  const prisma = prismaPath ? await files.read(prismaPath) : null;
  const compose = await readCompose(files);
  const databaseHint = env.find((item) => item.suggestion === 'database-url' && item.required) ?? env.find((item) => item.suggestion === 'database-url');
  const prismaPostgres = prisma !== null && /provider\s*=\s*"postgres(ql)?"/.test(prisma);
  const postgresDriver = ['pg', 'postgres', 'pg-promise', '@neondatabase/serverless', '@vercel/postgres'].find(depends);
  const composePostgres = compose.some((service) => service.role === 'postgres');
  const database = prismaPostgres || postgresDriver || composePostgres || databaseHint?.example?.startsWith('postgres')
    ? {
        required: prismaPostgres || Boolean(databaseHint?.required),
        reason: prismaPostgres ? 'Prisma is set up for PostgreSQL' : postgresDriver ? `Uses the PostgreSQL package "${postgresDriver}"` : composePostgres ? 'The Compose file contains a PostgreSQL service' : 'The example settings contain a PostgreSQL address',
        envKey: databaseHint?.key ?? /env\("([A-Z_][A-Z0-9_]*)"\)/.exec(prisma ?? '')?.[1] ?? 'DATABASE_URL',
        verifyTls: false
      }
    : null;
  const checks = (await Promise.all(files.paths
    .filter((path) => /(^|\/)(env|config|db|database|middleware|proxy)\.[cm]?[jt]s$/.test(path) && path.split('/').length <= 6 && !/(test|spec)/.test(path))
    .slice(0, 40)
    .map((path) => files.read(path)))).filter((text): text is string => text !== null);
  const verifyTls = checks.some((text) => /['"`=]verify-full\b/.test(text));
  const requiresHttps = checks.some((text) => /x-forwarded-proto/i.test(text) && /['"`]https:?['"`]/.test(text) && /redirect/i.test(text));
  const redisHint = env.find((item) => item.suggestion === 'redis-url');
  const redisDriver = ['ioredis', 'redis', '@redis/client', 'bullmq', 'bull'].find(depends);
  if (database && verifyTls) {
    database.verifyTls = true;
  }
  if (requiresHttps) {
    notices.push({ code: 'requires-https', level: 'warning', title: 'This project only works over HTTPS', detail: 'It sends visitors of plain HTTP addresses to HTTPS, so its address on this computer uses HTTPS too. Turn on secure addresses in the Vcloudrunner menu once, or the browser shows a warning.' });
  }
  const redis = redisDriver || redisHint || compose.some((service) => service.role === 'redis')
    ? {
        required: Boolean(redisHint?.required) || ['bullmq', 'bull'].some(depends),
        reason: redisDriver ? `Uses the Redis package "${redisDriver}"` : 'The project settings mention Redis',
        envKey: redisHint?.key ?? 'REDIS_URL'
      }
    : null;

  if (prismaPath) {
    const hasMigrations = files.paths.some((path) => path.startsWith(prismaPath.replace(/schema\.prisma$/, 'migrations/')));
    const prismaRoot = nodeProjects.filter((project) => project.root === '.' || prismaPath.startsWith(`${project.root}/`)).at(-1);
    const scripts = Object.values(prismaRoot?.pkg.scripts ?? {}).join('\n');
    for (const candidate of candidates.filter((item) => item.build.kind === 'node' && item.root === (prismaRoot?.root ?? '.'))) {
      if (!/prisma generate/.test(scripts) && candidate.build.buildCommand) {
        candidate.build.buildCommand = `npx prisma generate && ${candidate.build.buildCommand}`;
      }
      if (hasMigrations && prismaPostgres) {
        candidate.build.releaseCommand = 'npx prisma migrate deploy';
      }
    }
    if (hasMigrations && prismaPostgres) {
      notices.push({ code: 'prisma-migrations', level: 'info', title: 'Database changes are applied automatically', detail: 'Before a new version starts, "prisma migrate deploy" applies the migrations in the project. A rollback restores the application, not the database.' });
    }
  }

  // Things that worked on another host and need attention here.
  const schedules = await findSchedules(files);
  if (schedules.length > 0) {
    notices.push({ code: 'schedules', level: 'warning', title: `${schedules.length} scheduled ${schedules.length === 1 ? 'task' : 'tasks'} from another host`, detail: `${schedules.map((job) => job.name).join(', ')} ran on your previous hosting service and will not run here by itself.` });
  }
  const providerPackages: Array<[string, string]> = [
    ['@neondatabase/serverless', 'The Neon serverless driver only talks to Neon. Use the "pg" package to connect to a database on this computer.'],
    ['@vercel/postgres', 'Vercel Postgres only works on Vercel. Use the "pg" package to connect to a database on this computer.'],
    ['@vercel/blob', 'Vercel Blob stores files at Vercel. It keeps working with its token, or can be replaced by a storage folder.'],
    ['@vercel/kv', 'Vercel KV stores data at Vercel. It keeps working with its token, or can be replaced by Redis.'],
    ['@netlify/blobs', 'Netlify Blobs only works on Netlify. Use a storage folder instead.'],
    ['@netlify/functions', 'Netlify Functions only run on Netlify.']
  ];
  for (const [name, detail] of providerPackages) {
    if (depends(name)) {
      notices.push({ code: `provider:${name}`, level: 'warning', title: `Depends on ${name}`, detail });
    }
  }
  if (files.paths.some((path) => path.startsWith('src-tauri/')) || depends('electron')) {
    notices.push({ code: 'desktop-app', level: 'info', title: 'Contains a desktop application', detail: 'Only the web part can be hosted here. The installable desktop program still has to be built and downloaded separately.' });
  }
  if (compose.length > 0) {
    notices.push({ code: 'compose', level: 'info', title: `Has a Compose file with ${compose.length} services`, detail: 'Compose files are not run as they are, because they can give containers access to this whole computer. The applications found in the project can be added one by one below.' });
  }

  // Which candidates to use when nobody decides otherwise.
  const strong = candidates.filter((candidate) => candidate.confidence === 'high' && candidate.build.kind !== 'dockerfile');
  const multiStage = dockerfiles.length > 1;
  let recommended: string[];
  let needsChoice = false;
  if (singleDockerfile && !strong.some((candidate) => candidate.build.kind === 'static')) {
    // The author's own Dockerfile knows best how a server has to run.
    recommended = [singleDockerfile.id];
  } else if (strong.length > 0) {
    const perFolder = new Map<string, ServiceCandidate>();
    strong.forEach((candidate) => perFolder.has(candidate.root) || perFolder.set(candidate.root, candidate));
    recommended = [...perFolder.values()].map((candidate) => candidate.id);
    needsChoice = candidates.some((candidate) => candidate.root === strong[0]!.root && candidate.confidence === 'medium') || multiStage;
  } else {
    recommended = candidates.slice(0, 1).map((candidate) => candidate.id);
    needsChoice = candidates.length > 1 || candidates[0]?.confidence === 'low';
  }

  const names = new Map<string, number>();
  for (const candidate of candidates) {
    const count = (names.get(candidate.name) ?? 0) + 1;
    names.set(candidate.name, count);
    if (count > 1) {
      candidate.name = `${candidate.name.slice(0, 29)}-${count}`;
    }
  }

  const missing = env.filter((item) => item.required && !item.suggestion);
  const readiness: AnalysisReadiness = candidates.length === 0 ? 'unsupported'
    : needsChoice ? 'needs-choice'
      : missing.length > 0 ? 'needs-configuration' : 'ready';

  return {
    suggestedName: (options.folderName ?? nodeProjects[0]?.pkg.name?.replace(/^@[^/]+\//, '') ?? '').trim().slice(0, 64) || 'My project',
    candidates, recommended, needsChoice, database, redis, env, schedules, composeServices: compose, requiresHttps, notices, readiness
  };
}
