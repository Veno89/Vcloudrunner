import type { ServiceBuildConfig, ServiceVolume } from '@vcloudrunner/shared-types';

import { DEFAULT_NODE_VERSION, DEFAULT_PYTHON_VERSION } from './versions.js';

export const GENERATED_DOCKERFILE = 'Dockerfile.vcloudrunner';

const APP = '/app';
const SCRIPTS = '/vcloudrunner';
const HEREDOC = 'VCLOUDRUNNER_SCRIPT';

export interface GenerateDockerfileInput {
  build: ServiceBuildConfig;
  /** Folder of the service relative to the project, `.` for the project itself. */
  sourceRoot: string;
  port: number;
  volumes?: readonly ServiceVolume[];
  /** Files that decide which packages are installed, see `findInstallFiles`. They are copied first. */
  installFiles?: readonly string[] | null;
  /** Name of the place where a framework keeps results for the next build of the same service. */
  buildCache?: { id: string; startEmpty: boolean };
}

/** Writes a script without any quoting issues, whatever the command contains. */
function script(path: string, lines: string[], options = '--chmod=0755'): string {
  const body = lines.join('\n');
  if (body.split('\n').includes(HEREDOC)) {
    throw new Error('A command contains a reserved word');
  }
  return `COPY ${options} <<'${HEREDOC}' ${path}\n${body}\n${HEREDOC}`;
}

function commandScript(directory: string, command: string, loadsSecrets: boolean): string[] {
  return [
    '#!/bin/sh',
    'set -e',
    `cd "${directory}"`,
    ...(loadsSecrets ? ['if [ -f /run/secrets/vcloudrunner_env ]; then set -a; . /run/secrets/vcloudrunner_env; set +a; fi'] : []),
    command
  ];
}

function serviceDirectory(sourceRoot: string, useProjectRoot: boolean) {
  return useProjectRoot && sourceRoot !== '.' ? `${APP}/${sourceRoot}` : APP;
}

function packageManagerSetup(build: ServiceBuildConfig): string[] {
  const version = build.packageManagerVersion;

  switch (build.packageManager) {
    case 'pnpm':
      return [`RUN npm install -g pnpm@${version ?? 'latest-10'}`];
    case 'yarn':
      // The Node image ships Yarn 1. Later versions are started through Corepack.
      return version && !version.startsWith('1') ? ['RUN npm install -g corepack@latest && corepack enable'] : [];
    case 'bun':
      return [`RUN npm install -g bun@${version ?? 'latest'}`];
    default:
      return version ? [`RUN npm install -g npm@${version}`] : [];
  }
}

const CACHE_MOUNTS = [
  '--mount=type=cache,id=vcloudrunner-home,target=/home/node/.cache,uid=1000,gid=1000',
  '--mount=type=cache,id=vcloudrunner-npm,target=/home/node/.npm,uid=1000,gid=1000'
].join(' ');

/** One COPY for each folder, because Docker would otherwise put all files into the same one. */
function copyInstallFiles(paths: readonly string[], owner: string): string[] {
  const folders = new Map<string, string[]>();
  for (const path of paths) {
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.';
    folders.set(folder, [...(folders.get(folder) ?? []), path]);
  }
  return [...folders].map(([folder, names]) => `COPY --chown=${owner} ${JSON.stringify([...names, folder === '.' ? './' : `./${folder}/`])}`);
}

/** Copies the project and installs its packages, in the order that lets Docker reuse the most. */
function copyAndInstall(input: GenerateDockerfileInput, owner: string, mounts: string): string[] {
  const { build, installFiles } = input;
  const copyProject = `COPY --chown=${owner} . .`;
  if (!build.installCommand) {
    return [copyProject];
  }
  const install = [script(`${SCRIPTS}/install.sh`, commandScript(APP, build.installCommand, false)), `RUN ${mounts} ${SCRIPTS}/install.sh`];
  return installFiles?.length ? [...copyInstallFiles(installFiles, owner), ...install, copyProject] : [copyProject, ...install];
}

/**
 * Only the compiled parts. Next.js also keeps answers of other servers in this folder, and those must be
 * fresh in every build. What is mounted here does not become part of the stored version.
 */
function nextCacheMounts(input: GenerateDockerfileInput, directory: string) {
  if (input.build.framework !== 'Next.js' || !input.buildCache) {
    return null;
  }
  const { id, startEmpty } = input.buildCache;
  const folders = ['webpack', 'turbopack'].map((name) => ({ name, path: `${directory}/.next/cache/${name}` }));
  return {
    prepare: `RUN mkdir -p ${folders.map((folder) => `"${folder.path}"`).join(' ')}`,
    mounts: folders.map((folder) => `--mount=type=cache,id=${id}-${folder.name},target=${folder.path},uid=1000,gid=1000,sharing=locked`).join(' '),
    empty: startEmpty ? folders.map((folder) => `find "${folder.path}" -mindepth 1 -delete`) : []
  };
}

const SECRET_MOUNT = '--mount=type=secret,id=vcloudrunner_env,uid=1000,required=false';

function nodeSteps(input: GenerateDockerfileInput): string[] {
  const { build, sourceRoot } = input;
  const directory = serviceDirectory(sourceRoot, build.useProjectRoot === true);
  const setup = packageManagerSetup(build);
  const next = nextCacheMounts(input, directory);

  return [
    `FROM node:${build.runtimeVersion ?? DEFAULT_NODE_VERSION}-slim AS app`,
    ...(build.systemPackages?.length
      ? [`RUN apt-get update && apt-get install -y --no-install-recommends ${build.systemPackages.join(' ')} && rm -rf /var/lib/apt/lists/*`]
      : []),
    ...setup,
    `RUN mkdir -p ${APP} ${SCRIPTS} && chown node:node ${APP} ${SCRIPTS}`,
    'ENV NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false',
    'USER node',
    `WORKDIR ${APP}`,
    ...copyAndInstall(input, 'node:node', CACHE_MOUNTS),
    ...(build.buildCommand
      ? [
          ...(next ? [next.prepare] : []),
          script(`${SCRIPTS}/build.sh`, commandScript(directory, [...(next?.empty ?? []), build.buildCommand].join('\n'), true)),
          // Changing a setting must rebuild the app, but secrets are not part of the layer cache key.
          'ARG VCLOUDRUNNER_ENV_REVISION=none',
          `RUN ${CACHE_MOUNTS}${next ? ` ${next.mounts}` : ''} ${SECRET_MOUNT} VCLOUDRUNNER_ENV_REVISION=$VCLOUDRUNNER_ENV_REVISION ${SCRIPTS}/build.sh`
        ]
      : [])
  ];
}

function startSteps(input: GenerateDockerfileInput, owner: string): string[] {
  const { build, sourceRoot, port } = input;
  const directory = serviceDirectory(sourceRoot, build.useProjectRoot === true);
  const volumes = (input.volumes ?? []).map((volume) => volume.mountPath);

  if (!build.startCommand) {
    throw new Error('A start command is required');
  }

  return [
    // A new Docker volume copies the owner of the folder it is mounted on.
    ...(volumes.length > 0
      ? ['USER root', `RUN mkdir -p ${volumes.map((path) => `"${path}"`).join(' ')} && chown ${owner} ${volumes.map((path) => `"${path}"`).join(' ')}`, `USER ${owner.split(':')[0]}`]
      : []),
    script(`${SCRIPTS}/start.sh`, [
      '#!/bin/sh',
      'if [ "$VCLOUDRUNNER_WAIT_FOR_RELEASE" = "1" ]; then',
      '  while [ ! -f /tmp/vcloudrunner-released ]; do sleep 0.2; done',
      'fi',
      `cd "${directory}"`,
      // Programs of installed packages can be started by name, as in package.json scripts.
      `export PATH="${directory}/node_modules/.bin:${APP}/node_modules/.bin:$PATH"`,
      // "exec" lets the app receive the stop signal, so it can finish cleanly.
      /[;&|]/.test(build.startCommand) ? build.startCommand : `exec ${build.startCommand}`
    ]),
    `ENV NODE_ENV=production HOST=0.0.0.0 HOSTNAME=0.0.0.0 PORT=${port}`,
    `EXPOSE ${port}`,
    `CMD ["${SCRIPTS}/start.sh"]`
  ];
}

function staticSteps(input: GenerateDockerfileInput): string[] {
  const { build, sourceRoot, port } = input;
  const output = (build.outputDirectory ?? '.').replace(/^\.\/|\/+$/g, '') || '.';
  const directory = serviceDirectory(sourceRoot, build.useProjectRoot === true);
  const caddyfile = [
    '{',
    '  admin off',
    '  auto_https off',
    '  persist_config off',
    '  log {',
    '    level ERROR',
    '  }',
    '}',
    `:${port} {`,
    '  root * /srv',
    '  encode zstd gzip',
    ...(build.spaFallback ? ['  try_files {path} {path}/ /index.html'] : ['  try_files {path} {path}/ {path}.html']),
    '  file_server {',
    '    hide .*',
    '  }',
    ...(build.spaFallback
      ? []
      : ['  handle_errors {', '    @custom404 {', '      expression {err.status_code} == 404', '      file /404.html', '    }', '    rewrite @custom404 /404.html', '    file_server', '  }']),
    '}'
  ];

  return [
    ...(build.buildCommand ? nodeSteps(input) : []),
    'FROM caddy:2.8 AS server',
    // The original binary asks for a privilege that hosted apps do not get. A plain copy does not.
    'RUN cp /usr/bin/caddy /usr/local/bin/caddy-static',
    script('/etc/caddy/Caddyfile', caddyfile, '--chmod=0644'),
    build.buildCommand
      ? `COPY --from=app --chown=1000:1000 ${output === '.' ? directory : `${directory}/${output}`} /srv`
      : `COPY --chown=1000:1000 ${output === '.' ? '.' : output} /srv`,
    'ENV XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp',
    'USER 1000:1000',
    `EXPOSE ${port}`,
    'CMD ["caddy-static", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]'
  ];
}

function pythonSteps(input: GenerateDockerfileInput): string[] {
  const { build } = input;

  return [
    `FROM python:${build.runtimeVersion ?? DEFAULT_PYTHON_VERSION}-slim AS app`,
    `RUN useradd --create-home --uid 1000 app && mkdir -p ${APP} ${SCRIPTS} && chown app:app ${APP} ${SCRIPTS}`,
    'ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PATH="/home/app/.local/bin:$PATH"',
    'USER app',
    `WORKDIR ${APP}`,
    ...copyAndInstall(input, 'app:app', '--mount=type=cache,id=vcloudrunner-pip,target=/home/app/.cache/pip,uid=1000,gid=1000'),
    ...startSteps(input, 'app:app')
  ];
}

/** Production Dockerfile for a detected project. Not used when the project brings its own. */
export function generateDockerfile(input: GenerateDockerfileInput): string {
  const steps = ((): string[] => {
    switch (input.build.kind) {
      case 'static':
        return staticSteps(input);
      case 'node':
        return [...nodeSteps(input), ...startSteps(input, 'node:node')];
      case 'python':
        return pythonSteps(input);
      case 'dockerfile':
        throw new Error('The project has its own Dockerfile');
    }
  })();

  return `# Generated by Vcloudrunner for this deployment only.\n${steps.join('\n')}\n`;
}
