import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import sensible from '@fastify/sensible';
import { Queue } from 'bullmq';
import Fastify from 'fastify';
import { QUEUE_NAMES, type DeploymentJobPayload } from '@vcloudrunner/shared-types';

import { DeploymentQueue } from '../queue/deployment-queue.js';
import { env } from '../config/env.js';
import { createDbClient, type DbClient } from '../db/client.js';
import { createDeploymentsRoutes } from '../modules/deployments/deployments.routes.js';
import { DeploymentsService } from '../modules/deployments/deployments.service.js';
import { createApiTokensRoutes } from '../modules/api-tokens/api-tokens.routes.js';
import { ApiTokensService } from '../modules/api-tokens/api-tokens.service.js';
import { authContextPlugin } from '../plugins/auth-context.js';
import { createDataRoutes, createEdgeRoutes } from '../modules/data/data.routes.js';
import { DataService } from '../modules/data/data.service.js';
import { createEnvironmentRoutes } from '../modules/environment/environment.routes.js';
import { EnvironmentService } from '../modules/environment/environment.service.js';
import { createLogsRoutes } from '../modules/logs/logs.routes.js';
import { LogsService } from '../modules/logs/logs.service.js';
import { createProjectsRoutes } from '../modules/projects/projects.routes.js';
import { ProjectsService } from '../modules/projects/projects.service.js';
import { createAccessRoutes } from '../modules/access/access.routes.js';
import { createAuthRoutes } from '../modules/auth/auth.routes.js';
import { AuthService } from '../modules/auth/auth.service.js';
import { createProjectDatabasesRoutes } from '../modules/project-databases/project-databases.routes.js';
import { ProjectDatabasesService } from '../modules/project-databases/project-databases.service.js';
import { FolderImportsService } from '../modules/sources/folder-imports.service.js';
import { HostAgentService } from '../modules/sources/host-agent.service.js';
import { ProjectLaunchService } from '../modules/sources/project-launch.service.js';
import { createHostAgentRoutes, createSourcesRoutes } from '../modules/sources/sources.routes.js';
import { createBackupHelperRoutes, createBackupsRoutes } from '../modules/backups/backups.routes.js';
import { createAssistantHelperRoutes, createAssistantRoutes } from '../modules/assistant/assistant.routes.js';
import { AssistantService } from '../modules/assistant/assistant.service.js';
import { createAutomationRoutes } from '../modules/automation/automation.routes.js';
import { AnswerCheckService } from '../modules/automation/answer-check.service.js';
import { AutomationService } from '../modules/automation/automation.service.js';
import { NotificationsService } from '../modules/automation/notifications.service.js';
import { BackupsService } from '../modules/backups/backups.service.js';
import { createPlatformRoutes } from '../modules/platform/platform.routes.js';
import { UpdateCheckService } from '../modules/platform/update-check.service.js';
import { OverviewServiceReader } from '../modules/overview/overview.service.js';
import { WorkerRuntimeClient } from '../services/worker-runtime.client.js';
import { errorSerializers } from './log-errors.js';
import { errorHandlerPlugin } from '../plugins/error-handler.js';
import { redisConnection } from '../queue/redis.js';
import { GitHubAppService } from '../modules/github/github-app.service.js';
import { createGitHubRoutes } from '../modules/github/github.routes.js';

interface DeploymentQueueClient {
  close(): Promise<void>;
}

interface BuildServerDependencies {
  dbClient?: DbClient;
  deploymentQueue?: DeploymentQueueClient;
}

type StatusCodeError = Error & {
  statusCode?: number;
};

function createStatusCodeError(message: string, statusCode: number) {
  const error = new Error(message) as StatusCodeError;
  error.statusCode = statusCode;
  return error;
}

export const buildServer = (dependencies: BuildServerDependencies = {}) => {
  const app = Fastify({
    trustProxy: env.TRUST_PROXY,
    logger: {
      level: env.LOG_LEVEL,
      base: { service: 'api' },
      messageKey: 'message',
      serializers: errorSerializers,
      timestamp: () => `,"timestamp":"${new Date().toISOString()}"`
    }
  });

  const dbClient = dependencies.dbClient ?? createDbClient();
  const deploymentQueue = dependencies.deploymentQueue
    ?? new Queue<DeploymentJobPayload, unknown, 'deploy'>(QUEUE_NAMES.deployment, {
      connection: redisConnection
    });

  const deploymentQueueClient = new DeploymentQueue(deploymentQueue as Pick<Queue<DeploymentJobPayload, unknown, 'deploy'>, 'add' | 'getJobs' | 'getJob'> & Partial<Pick<Queue<DeploymentJobPayload, unknown, 'deploy'>, 'close'>>);

  const projectDatabasesService = new ProjectDatabasesService(dbClient);
  const projectsService = new ProjectsService(dbClient, undefined, projectDatabasesService);
  const apiTokensService = new ApiTokensService(dbClient);

  const githubAppService = new GitHubAppService(dbClient, {
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, '\n'),
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    appSlug: env.GITHUB_APP_SLUG,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET
  });

  const runtime = new WorkerRuntimeClient();
  const agent = new HostAgentService();
  const deploymentsService = new DeploymentsService(dbClient, deploymentQueueClient, {
    runtime,
    projectDatabasesService,
    githubTokenProvider: githubAppService,
    getFreeDiskBytes: () => agent.getHostMetrics()?.diskFreeBytes ?? null
  });
  const environmentService = new EnvironmentService(dbClient);
  const logsService = new LogsService(dbClient);
  const authService = new AuthService(dbClient);
  const folderImports = new FolderImportsService(dbClient, agent, {
    logger: app.log,
    runsAlready: (projectId, contentHash) => deploymentsService.runsAlready(projectId, contentHash),
    deploySnapshot: async ({ projectId, snapshotId, noCache }) => {
      await deploymentsService.deployAllServices({ projectId, sourceSnapshotId: snapshotId, noCache, correlationId: `folder-${snapshotId}` });
    }
  });
  const notifications = new NotificationsService(dbClient, agent, runtime, app.log);
  const answerCheck = new AnswerCheckService(dbClient, runtime, app.log, (answering) => notifications.tick(answering));
  const updateCheck = new UpdateCheckService(app.log);
  const overview = new OverviewServiceReader(dbClient, runtime, agent, (projectId) => deploymentsService.describeWaitingChanges(projectId),
    (projectId) => answerCheck.isAnswering(projectId), (host) => updateCheck.findNewer(host));
  const launchService = new ProjectLaunchService(
    dbClient,
    projectsService,
    environmentService,
    projectDatabasesService,
    deploymentsService,
    folderImports,
    runtime,
    (projectId, input) => automation.create(projectId, input),
    (installationId) => githubAppService.getInstallationForProject(installationId)
  );

  const backups = new BackupsService(dbClient, {
    runtime, agent, projectsService, environmentService, databasesService: projectDatabasesService, deploymentsService, launchService, logger: app.log
  });

  const data = new DataService(dbClient, { runtime, backups, databasesService: projectDatabasesService, projectsService, deploymentsService, logger: app.log });
  const automation = new AutomationService(dbClient, { deploymentsService, environmentService, runtime, githubTokens: githubAppService, logger: app.log });
  const assistant = new AssistantService({
    agent, overview, projectsService, environmentService, databasesService: projectDatabasesService, logsService, deploymentsService, automation, backups, logger: app.log
  });

  const corsAllowedOrigins = env.CORS_ALLOWED_ORIGINS
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const rateLimitAllowList = env.API_RATE_LIMIT_ALLOWLIST
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  app.register(cors, {
    credentials: env.CORS_ALLOW_CREDENTIALS,
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }

      if (corsAllowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      callback(createStatusCodeError('Origin not allowed by CORS', 403), false);
    }
  });

  app.register(rateLimit, {
    global: true,
    max: env.API_RATE_LIMIT_MAX,
    timeWindow: env.API_RATE_LIMIT_WINDOW_MS,
    allowList: rateLimitAllowList,
    skipOnError: true,
    addHeaders: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true
    }
  });

  app.register(sensible);
  app.register(errorHandlerPlugin);
  app.register(authContextPlugin, { dbClient });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });

  app.addHook('onReady', async () => {
    await folderImports.recoverInterrupted().catch((error: unknown) => {
      app.log.warn({ error }, 'interrupted folder imports could not be cleaned up');
    });
    await backups.recoverInterrupted().catch((error: unknown) => {
      app.log.warn({ error }, 'interrupted backups could not be closed');
    });
    await data.removeLeftovers();
    backups.start();
    automation.start();
    answerCheck.start();
    if (env.UPDATE_CHECK) updateCheck.start();
  });

  app.addHook('preClose', async () => agent.stop());

  app.addHook('onClose', async () => {
    backups.stop();
    automation.stop();
    answerCheck.stop();
    updateCheck.stop();
    await deploymentQueue.close().catch(() => undefined);
  });

  app.register(async (routeApp) => {
    routeApp.get('/health', async () => ({ status: 'ok' }));

    routeApp.register(createAuthRoutes(authService), { prefix: '/v1' });
    routeApp.register(createProjectsRoutes(projectsService), { prefix: '/v1' });
    routeApp.register(createProjectDatabasesRoutes(projectDatabasesService, projectsService), { prefix: '/v1' });
    routeApp.register(createApiTokensRoutes(apiTokensService), { prefix: '/v1' });
    routeApp.register(createDeploymentsRoutes(deploymentsService, projectsService), { prefix: '/v1' });
    routeApp.register(createEnvironmentRoutes(environmentService, projectsService), { prefix: '/v1' });
    routeApp.register(createLogsRoutes(logsService, projectsService), { prefix: '/v1' });
    routeApp.register(createGitHubRoutes(githubAppService), { prefix: '/v1' });
    routeApp.register(createSourcesRoutes({ folderImports, launchService, agent, projectsService, overview }), { prefix: '/v1' });
    routeApp.register(createPlatformRoutes({ db: dbClient, runtime, projectsService, notifications }), { prefix: '/v1' });
    routeApp.register(createAutomationRoutes({ automation, projectsService }), { prefix: '/v1' });
    routeApp.register(createBackupsRoutes({ db: dbClient, backups }), { prefix: '/v1' });
    routeApp.register(createAssistantRoutes({ db: dbClient, assistant }), { prefix: '/v1' });
    routeApp.register(createDataRoutes({ db: dbClient, data, projectsService }), { prefix: '/v1' });
    routeApp.register(createEdgeRoutes({ data }), { prefix: '/edge/v1' });
    routeApp.register(createAccessRoutes({ db: dbClient }), { prefix: '/access/v1' });
    routeApp.register(createHostAgentRoutes({ agent, folderImports }), { prefix: '/agent/v1' });
    routeApp.register(createBackupHelperRoutes({ agent, backups }), { prefix: '/agent/v1' });
    routeApp.register(createAssistantHelperRoutes({ agent, assistant }), { prefix: '/agent/v1' });
  });

  return app;
};
