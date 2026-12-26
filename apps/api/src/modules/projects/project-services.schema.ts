import { z } from 'zod';

function isValidServiceSourceRoot(value: string) {
  return (
    value.length > 0
    && !value.startsWith('/')
    && !value.includes('\\')
    && !value.split('/').some((segment) => segment === '..')
  );
}

export const imageNameSchema = z.string().trim().min(1).max(512).regex(/^[a-z0-9][\w./:@-]*$/i, 'This is not a valid image name');
export const imageSourceSchema = z.object({ image: imageNameSchema });
export const gitSourceSchema = z.object({
  repositoryUrl: z.string().trim().max(2048).regex(/^https?:\/\/[^\s]+$/i, 'Enter an address that starts with https://'),
  branch: z.string().trim().min(1).max(255).regex(/^[^-\s][^\s]*$/, 'This is not a valid branch name').default('main')
});

const projectServiceRuntimeSchema = z.object({
  containerPort: z.number().int().min(1).max(65535).optional(),
  memoryMb: z.number().int().min(64).max(262144).optional(),
  cpuMillicores: z.number().int().min(100).max(256000).optional(),
  healthCheck: z.object({
    command: z.string().min(1).max(500),
    intervalSeconds: z.number().int().min(1).max(300),
    timeoutSeconds: z.number().int().min(1).max(60),
    retries: z.number().int().min(1).max(10),
    startPeriodSeconds: z.number().int().min(0).max(300)
  }).optional(),
  restartPolicy: z.enum(['no', 'always', 'unless-stopped', 'on-failure']).optional()
}).optional();

const commandSchema = z.string().trim().min(1).max(1000).regex(/^[^\r\n]+$/, 'A command has to fit on one line');
const relativePathSchema = z.string().trim().min(1).max(255)
  .regex(/^[^\r\n"'`$]+$/, 'This path contains characters that are not supported')
  .refine(isValidServiceSourceRoot, 'This has to be a path inside the project folder');

const serviceBuildSchema = z.object({
  kind: z.enum(['static', 'node', 'python', 'dockerfile']),
  framework: z.string().max(64).optional(),
  runtimeVersion: z.string().max(32).regex(/^\d+(\.\d+){0,2}$/, 'Use a version number such as 22 or 22.15').optional(),
  packageManager: z.enum(['npm', 'pnpm', 'yarn', 'bun']).optional(),
  packageManagerVersion: z.string().max(32).regex(/^\d+(\.\d+){0,2}[\w.-]*$/).optional(),
  installCommand: commandSchema.optional(),
  buildCommand: commandSchema.optional(),
  startCommand: commandSchema.optional(),
  releaseCommand: commandSchema.optional(),
  outputDirectory: relativePathSchema.optional(),
  spaFallback: z.boolean().optional(),
  dockerfilePath: relativePathSchema.optional(),
  dockerfileTarget: z.string().max(64).regex(/^[\w.-]+$/).optional(),
  useProjectRoot: z.boolean().optional(),
  healthCheckPath: z.string().max(255).regex(/^\/[^\s"$`\\]*$/, 'Start the path with a slash, such as /health').optional(),
  systemPackages: z.array(z.string().regex(/^[a-z0-9][a-z0-9+.-]+$/)).max(30).optional()
}).optional();

const SYSTEM_FOLDERS = /^\/(proc|sys|dev|etc|bin|sbin|usr|lib|lib64|run|vcloudrunner)(\/|$)/;

const serviceVolumesSchema = z.array(z.object({
  name: z.string().min(1).max(40).regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits and dashes'),
  mountPath: z.string().min(2).max(255)
    .regex(/^(\/[\w.@ -]+)+$/, 'Use the full path inside the application, such as /app/uploads')
    .refine(
      (path) => !path.split('/').includes('..') && !SYSTEM_FOLDERS.test(path) && path !== '/app',
      'This folder is needed by the application or the system. Choose a folder inside it, such as /app/data'
    )
})).max(10).optional();

export const projectServicesSchema = z.array(z.object({
  name: z.string().min(1).max(32).regex(/^[a-z][a-z0-9-]*$/),
  kind: z.enum(['web', 'worker']),
  sourceRoot: z.string().min(1).max(255).regex(/^[^\r\n"'`$]+$/).refine(
    isValidServiceSourceRoot,
    'sourceRoot must be a repo-relative POSIX path and cannot escape the repository root'
  ),
  exposure: z.enum(['public', 'internal']),
  runtime: projectServiceRuntimeSchema,
  build: serviceBuildSchema,
  volumes: serviceVolumesSchema,
  image: imageNameSchema.optional()
})).min(1).max(12).superRefine((services, ctx) => {
  const seenNames = new Set<string>();
  let publicServiceCount = 0;

  for (const [index, service] of services.entries()) {
    if (seenNames.has(service.name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [index, 'name'],
        message: 'service names must be unique within a project'
      });
    }

    seenNames.add(service.name);

    if (service.exposure === 'public') {
      publicServiceCount += 1;

      if (service.kind !== 'web') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'kind'],
          message: 'public services must currently use the web kind'
        });
      }
    }
  }

  // A project may also consist of background workers only.
  if (publicServiceCount > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'projects can have only one public service'
    });
  }
});
