import type { ServiceBuildConfig } from '@vcloudrunner/shared-types';

import type { PackageJson } from './node-service.js';
import type { ProjectFiles } from './types.js';

const MAX_FILES = 300;
/** Only a plain install. A command of the person's own may need any file. */
const PLAIN_INSTALL = /^(npm (ci|install|i)|pnpm (install|i)|yarn( install)?|bun (install|i))( --[a-z][\w-]*(=[\w.-]+)?)*$/;
const PLAIN_PIP = /^pip install( --[a-z][\w-]*)* -r (requirements[\w.-]*\.txt)( [a-z][\w.-]*(\[[\w,]+\])?)*$/;
const ROOT_FILES = [
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
  '.npmrc', '.yarnrc', '.yarnrc.yml', 'pnpm-workspace.yaml', '.pnpmfile.cjs', 'bunfig.toml', '.nvmrc', '.node-version'
];
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
/** Sets up Git hooks, and does nothing without a Git folder. */
const HARMLESS_HOOK = /^husky( install)?( \|\| (true|exit 0))?$/;
/** They read files of the project while they are installed. */
const CURIOUS_PACKAGES = ['prisma', '@prisma/client', 'patch-package'];
/** Points to other files of the project, wherever that may be. */
const LOCAL_REFERENCE = /"(file|link|portal|exec):|"patch:(?![^"]*\.yarn\/)|"patchedDependencies"/;
/** Characters that mean something else in a Dockerfile. */
const UNSAFE_PATH = /[*?[\]\\$"\r\n]/;

/**
 * The files that decide which packages an application gets. If they are copied first, Docker reuses the
 * installed packages as long as they are the same, which makes most updates much faster and lets all
 * stored versions share them. Null when the installation may need more than these files.
 */
export async function findInstallFiles(files: ProjectFiles, build: ServiceBuildConfig): Promise<string[] | null> {
  const found = build.kind === 'python' ? await findPythonFiles(files, build.installCommand ?? '')
    : build.kind === 'node' || build.kind === 'static' ? await findNodeFiles(files, build.installCommand ?? '')
      : null;
  return found && found.length > 0 && found.length <= MAX_FILES && !found.some((path) => UNSAFE_PATH.test(path)) ? found : null;
}

async function findNodeFiles(files: ProjectFiles, installCommand: string): Promise<string[] | null> {
  if (!PLAIN_INSTALL.test(installCommand) || files.paths.includes('binding.gyp') || /patchedDependencies/.test(await files.read('pnpm-workspace.yaml') ?? '')) {
    return null;
  }
  const root = await readPackage(files, 'package.json');
  if (!root) {
    return null;
  }

  const hasWorkspaces = root.workspaces !== undefined || files.paths.includes('pnpm-workspace.yaml');
  const members = hasWorkspaces ? files.paths.filter((path) => path.endsWith('/package.json')) : [];
  for (const path of members) {
    const member = await readPackage(files, path);
    // The programs of a member are linked during the installation, so they have to be there.
    if (!member || member.bin !== undefined || !isSelfContained(member)) {
      return null;
    }
  }
  return isSelfContained(root)
    ? ['package.json', ...members, ...files.paths.filter((path) => ROOT_FILES.includes(path) || /^(\.yarn|patches)\//.test(path))]
    : null;
}

async function readPackage(files: ProjectFiles, path: string): Promise<(PackageJson & { bin?: unknown; optionalDependencies?: Record<string, string> }) | null> {
  const text = await files.read(path) ?? '';
  if (LOCAL_REFERENCE.test(text)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function isSelfContained(pkg: PackageJson & { optionalDependencies?: Record<string, string> }): boolean {
  const dependencies = { ...pkg.devDependencies, ...pkg.dependencies, ...pkg.optionalDependencies };
  return INSTALL_HOOKS.every((hook) => pkg.scripts?.[hook] === undefined || HARMLESS_HOOK.test(pkg.scripts[hook].trim()))
    && !CURIOUS_PACKAGES.some((name) => name in dependencies)
    && !Object.values(dependencies).some((version) => /^[./]|^~[^\d]/.test(String(version)));
}

async function findPythonFiles(files: ProjectFiles, installCommand: string): Promise<string[] | null> {
  if (!PLAIN_PIP.test(installCommand)) {
    return null;
  }
  const lists = files.paths.filter((path) => /^(requirements|constraints)[\w.-]*\.txt$/.test(path));
  for (const path of lists) {
    for (const line of (await files.read(path) ?? '').split(/\r?\n/).map((item) => item.trim())) {
      const included = /^(?:-r|-c|--requirement|--constraint)[ =]?(.+)$/.exec(line)?.[1]?.trim();
      if (included ? !lists.includes(included.replace(/^\.\//, '')) : /^(-e|--editable|\.|\/|file:)|@ *file:/.test(line)) {
        return null;
      }
    }
  }
  return lists;
}
