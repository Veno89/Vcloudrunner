import type { PackageManager, ServiceBuildConfig } from '@vcloudrunner/shared-types';

import type { Confidence, ProjectFiles, ServiceCandidate } from './types.js';
import { resolveNodeVersion } from './versions.js';

export interface PackageJson {
  name?: string;
  main?: string;
  type?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  engines?: { node?: string };
  volta?: { node?: string };
  packageManager?: string;
  workspaces?: string[] | { packages?: string[] };
  prisma?: { schema?: string };
}

export interface NodeProject {
  root: string;
  pkg: PackageJson;
  /** Workspace packages are installed from the project folder. */
  workspaceMember: boolean;
}

const SERVER_FRAMEWORKS: Array<[dependency: string, name: string]> = [
  ['@nestjs/core', 'NestJS'],
  ['fastify', 'Fastify'],
  ['express', 'Express'],
  ['koa', 'Koa'],
  ['@hapi/hapi', 'hapi'],
  ['hono', 'Hono'],
  ['colyseus', 'Colyseus'],
  ['@colyseus/core', 'Colyseus'],
  ['socket.io', 'Socket.IO'],
  ['ws', 'WebSocket'],
  ['uWebSockets.js', 'WebSocket']
];

const WEBSOCKET_DEPENDENCIES = ['ws', 'socket.io', 'uWebSockets.js', 'colyseus', '@colyseus/core', '@fastify/websocket', 'express-ws'];
const WORKER_DEPENDENCIES = ['bullmq', 'bull', 'node-cron', 'cron', 'agenda', 'discord.js', 'amqplib', 'kafkajs'];
const SPA_DEPENDENCIES = ['react', 'vue', 'svelte', 'preact', 'solid-js', '@angular/core'];
const NATIVE_BUILD_DEPENDENCIES = ['node-gyp', 'sqlite3', 'canvas', 'serialport', 'node-pty'];
const ENTRY_FILES = ['server.js', 'server.mjs', 'index.js', 'index.mjs', 'app.js', 'main.js', 'src/server.js', 'src/index.js', 'src/main.js', 'src/app.js'];

export function join(root: string, path: string) {
  return root === '.' ? path : `${root}/${path}`;
}

export function allDependencies(pkg: PackageJson): Record<string, string> {
  return { ...pkg.devDependencies, ...pkg.dependencies };
}

export async function readPackageJson(files: ProjectFiles, root: string): Promise<PackageJson | null> {
  const text = await files.read(join(root, 'package.json'));
  if (!text) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed as PackageJson : null;
  } catch {
    return null;
  }
}

async function detectNodeVersion(files: ProjectFiles, project: NodeProject): Promise<string | null> {
  const roots = project.root === '.' ? ['.'] : [project.root, '.'];

  for (const root of roots) {
    for (const name of ['.nvmrc', '.node-version']) {
      const version = resolveNodeVersion((await files.read(join(root, name)))?.split('\n')[0]);
      if (version) {
        return version;
      }
    }
    const pkg = root === project.root ? project.pkg : await readPackageJson(files, root);
    const version = resolveNodeVersion(pkg?.volta?.node) ?? resolveNodeVersion(pkg?.engines?.node);
    if (version) {
      return version;
    }
  }

  return null;
}

async function detectPackageManager(files: ProjectFiles, project: NodeProject): Promise<{
  packageManager: PackageManager;
  packageManagerVersion?: string;
  installCommand: string;
}> {
  const installRoot = project.workspaceMember ? '.' : project.root;
  const has = (name: string) => files.paths.includes(join(installRoot, name));
  const rootPackage = installRoot === project.root ? project.pkg : await readPackageJson(files, installRoot);
  const declared = /^(npm|pnpm|yarn|bun)@(\d[^+]*)/.exec(rootPackage?.packageManager ?? '');
  const declaredVersion = declared ? { packageManagerVersion: declared[2]! } : {};

  if (declared?.[1] === 'pnpm' || has('pnpm-lock.yaml')) {
    return {
      packageManager: 'pnpm',
      ...(declared?.[1] === 'pnpm' ? declaredVersion : {}),
      installCommand: has('pnpm-lock.yaml') ? 'pnpm install --frozen-lockfile --prod=false' : 'pnpm install --prod=false'
    };
  }
  if (declared?.[1] === 'yarn' || has('yarn.lock')) {
    const modern = has('.yarnrc.yml') || (declared?.[1] === 'yarn' && !declared[2]!.startsWith('1'));
    return {
      packageManager: 'yarn',
      ...(declared?.[1] === 'yarn' ? declaredVersion : modern ? { packageManagerVersion: '4' } : {}),
      installCommand: modern ? 'yarn install --immutable' : 'yarn install --frozen-lockfile --production=false'
    };
  }
  if (declared?.[1] === 'bun' || has('bun.lock') || has('bun.lockb')) {
    return { packageManager: 'bun', ...(declared?.[1] === 'bun' ? declaredVersion : {}), installCommand: 'bun install --frozen-lockfile' };
  }

  return {
    packageManager: 'npm',
    ...(declared?.[1] === 'npm' ? declaredVersion : {}),
    installCommand: has('package-lock.json') || has('npm-shrinkwrap.json') ? 'npm ci --include=dev' : 'npm install --include=dev'
  };
}

function runScript(packageManager: PackageManager, name: string) {
  return `${packageManager} run ${name}`;
}

/** Follows `npm run x` indirections, so a script is judged by what it finally does. */
function expandScript(pkg: PackageJson, name: string, depth = 0): string {
  const command = pkg.scripts?.[name] ?? '';
  return depth > 3
    ? command
    : command.replace(/\b(?:npm|pnpm|yarn|bun) run ([\w:.-]+)/g, (match, inner: string) =>
      pkg.scripts?.[inner] ? expandScript(pkg, inner, depth + 1) : match);
}

/**
 * The program behind a start script. Package managers do not pass the stop signal on reliably, so
 * starting the program itself is what lets an application finish its work before it stops.
 */
function startCommandFor(pkg: PackageJson, packageManager: PackageManager, name: string): string {
  const command = expandScript(pkg, name).trim();
  const isSimple = /^[\w./@:=,+-]+( [\w./@:=,+-]+)*$/.test(command)
    && !/^(npm|npx|pnpm|yarn|bun|cross-env|dotenv|env|sudo|\w+=)/.test(command)
    && !pkg.scripts?.[`pre${name}`] && !pkg.scripts?.[`post${name}`];
  return isSimple ? command : runScript(packageManager, name);
}

function isDevelopmentCommand(command: string) {
  return /\b(nodemon|ts-node-dev|tsx watch|next dev|nuxt dev|astro dev|webpack serve|webpack-dev-server|react-scripts start|ng serve)\b|--watch\b|(^|&&\s*)vite(\s+(dev|serve|--)|\s*$)/.test(command);
}

function toServiceName(value: string, fallback: string) {
  const name = value.toLowerCase().replace(/^@[^/]+\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  return name || fallback;
}

async function findPort(files: ProjectFiles, project: NodeProject, entry: string | null): Promise<{ port: number; honoursPort: boolean } | null> {
  const candidates = [entry, ...ENTRY_FILES, ...ENTRY_FILES.map((path) => path.replace(/\.m?js$/, '.ts'))]
    .filter((path): path is string => Boolean(path))
    .map((path) => join(project.root, path));

  for (const path of candidates) {
    const source = files.paths.includes(path) ? await files.read(path) : null;
    if (!source) {
      continue;
    }
    if (/process\.env\.PORT\b|process\.env\[['"]PORT['"]\]|env\.PORT\b/.test(source)) {
      return { port: 3000, honoursPort: true };
    }
    const literal = /\.listen\(\s*(?:\{\s*(?:host:\s*[^,]+,\s*)?port:\s*)?(\d{2,5})\b/.exec(source) ?? /\bport\s*[:=]\s*(\d{2,5})\b/i.exec(source);
    if (literal) {
      return { port: Number(literal[1]), honoursPort: false };
    }
  }

  return null;
}

async function readConfig(files: ProjectFiles, root: string, base: string) {
  for (const extension of ['ts', 'js', 'mjs', 'cjs', 'mts']) {
    const text = await files.read(join(root, `${base}.${extension}`));
    if (text !== null) {
      return text;
    }
  }
  return null;
}

/** Suggests the ways one package.json can be hosted, best first. */
export async function analyzeNodeProject(files: ProjectFiles, project: NodeProject): Promise<ServiceCandidate[]> {
  const { pkg, root } = project;
  const dependencies = allDependencies(pkg);
  const has = (name: string) => dependencies[name] !== undefined;
  const scripts = pkg.scripts ?? {};
  const version = await detectNodeVersion(files, project);
  const manager = await detectPackageManager(files, project);
  const folderName = root === '.' ? '' : root.split('/').at(-1)!;
  const run = (name: string) => runScript(manager.packageManager, name);
  const start = (name: string) => startCommandFor(pkg, manager.packageManager, name);
  const systemPackages = [
    // The slim image lacks OpenSSL, which Prisma's migration engine needs in every version.
    ...(has('prisma') || has('@prisma/client') ? ['openssl', 'ca-certificates'] : []),
    ...(NATIVE_BUILD_DEPENDENCIES.some(has) ? ['python3', 'make', 'g++'] : [])
  ];
  const base: Omit<ServiceBuildConfig, 'kind'> = {
    ...(version ? { runtimeVersion: version } : {}),
    ...manager,
    ...(project.workspaceMember ? { useProjectRoot: true } : {}),
    ...(systemPackages.length > 0 ? { systemPackages } : {})
  };
  const buildCommand = scripts.build ? { buildCommand: run('build') } : {};
  const usesWebSockets = WEBSOCKET_DEPENDENCIES.some(has);
  const candidates: ServiceCandidate[] = [];
  const add = (input: Omit<ServiceCandidate, 'id' | 'root' | 'volumes' | 'name'> & { name?: string }) => {
    const name = input.name ?? toServiceName(folderName, 'app');
    candidates.push({ ...input, id: `${root}#${name}-${input.build.kind}-${candidates.length}`, root, volumes: [], name });
  };
  const reason = (text: string) => (root === '.' ? text : `${text} (folder "${root}")`);

  if (has('next')) {
    const config = await readConfig(files, root, 'next.config') ?? '';
    if (/output\s*:\s*['"]export['"]/.test(config)) {
      const outputDirectory = /distDir\s*:\s*['"]([^'"]+)['"]/.exec(config)?.[1] ?? 'out';
      add({
        label: 'Next.js static website', kind: 'web', port: 3000, usesWebSockets: false, confidence: 'high',
        build: { ...base, kind: 'static', framework: 'Next.js', buildCommand: scripts.build ? run('build') : 'npx next build', outputDirectory },
        reasons: [reason('Uses Next.js, exported as static files')]
      });
    } else {
      const standalone = /output\s*:\s*['"]standalone['"]/.test(config);
      const customServer = scripts.start !== undefined && !/next start/.test(scripts.start) && !isDevelopmentCommand(scripts.start);
      const build = scripts.build ? run('build') : 'npx next build';
      add({
        label: 'Next.js website', kind: 'web', port: 3000, usesWebSockets, confidence: 'high',
        build: {
          ...base,
          kind: 'node',
          framework: 'Next.js',
          buildCommand: standalone && !customServer
            ? `${build} && cp -r .next/static .next/standalone/.next/static && if [ -d public ]; then cp -r public .next/standalone/public; fi`
            : build,
          startCommand: customServer ? start('start') : standalone ? 'node .next/standalone/server.js' : 'next start'
        },
        reasons: [reason('Uses Next.js')]
      });
    }
    return candidates;
  }

  if (has('nuxt')) {
    add({
      label: 'Nuxt website', kind: 'web', port: 3000, usesWebSockets, confidence: 'high',
      build: { ...base, kind: 'node', framework: 'Nuxt', buildCommand: scripts.build ? run('build') : 'npx nuxt build', startCommand: 'node .output/server/index.mjs' },
      reasons: [reason('Uses Nuxt')]
    });
    return candidates;
  }

  const startScript = scripts.start && !isDevelopmentCommand(expandScript(pkg, 'start')) ? 'start' : null;
  const serverScript = startScript
    ?? ['serve', 'server', 'start:prod', 'start:server', 'start:production'].find((name) =>
      scripts[name] && /\bnode\b|\btsx\b|\bts-node\b|\bbun\b/.test(expandScript(pkg, name)) && !isDevelopmentCommand(expandScript(pkg, name)))
    ?? null;
  const framework = SERVER_FRAMEWORKS.find(([name]) => pkg.dependencies?.[name] !== undefined || dependencies[name] !== undefined);
  const startCommandText = serverScript ? expandScript(pkg, serverScript) : '';
  const startsPreviewServer = /\b(vite preview|serve |http-server|astro preview)\b/.test(startCommandText);

  const viteConfig = await readConfig(files, root, 'vite.config');
  const hasVite = has('vite') || viteConfig !== null;
  const staticTools: Array<[active: boolean, name: string, output: string]> = [
    [has('astro'), 'Astro', 'dist'],
    [has('react-scripts'), 'React', 'build'],
    [has('@angular/cli') || has('@angular/core'), 'Angular', `dist/${pkg.name ?? 'app'}/browser`],
    [hasVite, 'Vite', /outDir\s*:\s*['"]([^'"]+)['"]/.exec(viteConfig ?? '')?.[1] ?? 'dist'],
    [has('webpack') && !framework, 'webpack', 'dist'],
    [has('parcel'), 'Parcel', 'dist']
  ];
  const staticTool = staticTools.find(([active]) => active);
  const hasPage = files.paths.some((path) => path === join(root, 'index.html') || path === join(root, 'public/index.html') || path.startsWith(join(root, 'src/pages/')));
  const hasClient = Boolean(staticTool) && (hasPage || staticTool![1] !== 'webpack');
  const astroServer = has('astro') && /output\s*:\s*['"]server['"]/.test(await readConfig(files, root, 'astro.config') ?? '');

  if (serverScript && framework && !startsPreviewServer && !astroServer) {
    const entry = /\bnode\s+(?:--\S+\s+)*([\w./-]+\.[cm]?js)\b/.exec(startCommandText)?.[1] ?? pkg.main ?? null;
    const port = await findPort(files, project, entry);
    // A web build that also starts a server serves its own pages, so both belong together.
    const isMainScript = serverScript === 'start';
    const confidence: Confidence = isMainScript ? 'high' : 'medium';
    add({
      name: hasClient && !isMainScript ? 'server' : undefined,
      label: `${framework[1]} server`, kind: 'web', port: port?.port ?? 3000, usesWebSockets, confidence,
      build: { ...base, ...buildCommand, kind: 'node', framework: framework[1], startCommand: start(serverScript) },
      reasons: [
        reason(`Uses ${framework[1]} and starts with "${serverScript}"`),
        ...(port && !port.honoursPort ? [`Listens on port ${port.port}`] : [])
      ]
    });
  }

  if (hasClient && !astroServer && !(serverScript === 'start' && framework && !startsPreviewServer)) {
    const spa = SPA_DEPENDENCIES.some(has) && staticTool![1] !== 'Astro';
    const game = has('phaser') || has('three') || has('pixi.js') || has('@babylonjs/core');
    const ui = has('react') ? 'React' : has('vue') ? 'Vue' : has('svelte') ? 'Svelte' : null;
    const name = has('phaser') ? 'Phaser game' : game ? 'Browser game or 3D site' : ui && staticTool![1] === 'Vite' ? `${ui} website (Vite)` : `${staticTool![1]} website`;
    candidates.unshift({
      id: `${root}#static`, root, volumes: [],
      name: toServiceName(folderName, 'app'),
      label: name, kind: 'web', port: 3000, usesWebSockets: false, confidence: 'high',
      build: {
        ...base, kind: 'static', framework: has('phaser') ? `Phaser with ${staticTool![1]}` : staticTool![1],
        buildCommand: scripts.build ? run('build') : 'npx vite build',
        outputDirectory: staticTool![2],
        ...(spa ? { spaFallback: true } : {})
      },
      reasons: [reason(`Built with ${staticTool![1]} into the "${staticTool![2]}" folder`)]
    });
  }

  if (candidates.length > 0) {
    return candidates;
  }

  if (astroServer) {
    add({
      label: 'Astro website', kind: 'web', port: 3000, usesWebSockets, confidence: 'medium',
      build: { ...base, ...buildCommand, kind: 'node', framework: 'Astro', startCommand: 'node ./dist/server/entry.mjs' },
      reasons: [reason('Uses Astro with server rendering')]
    });
    return candidates;
  }

  const entry = pkg.main && files.paths.includes(join(root, pkg.main))
    ? pkg.main
    : ENTRY_FILES.find((path) => files.paths.includes(join(root, path))) ?? null;
  const startCommand = serverScript ? start(serverScript) : entry ? `node ${entry}` : null;
  if (!startCommand) {
    return [];
  }

  const port = await findPort(files, project, entry ?? /\bnode\s+(?:--\S+\s+)*([\w./-]+\.[cm]?js)\b/.exec(startCommandText)?.[1] ?? null);
  const isWorker = !framework && !port && WORKER_DEPENDENCIES.some(has);
  // A library's package.json often names an entry file, which does not make it an application.
  if (!serverScript && !framework && !port) {
    return [];
  }
  add({
    label: isWorker ? 'Background worker' : framework ? `${framework[1]} server` : 'Node.js application',
    kind: isWorker ? 'worker' : 'web', port: port?.port ?? 3000, usesWebSockets,
    confidence: framework || port || isWorker ? 'high' : 'low',
    build: { ...base, ...buildCommand, kind: 'node', framework: framework?.[1] ?? 'Node.js', startCommand },
    reasons: [reason(serverScript ? `Starts with the "${serverScript}" script` : `Starts with ${entry}`)]
  });
  return candidates;
}
