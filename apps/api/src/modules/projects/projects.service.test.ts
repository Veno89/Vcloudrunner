import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDefaultProjectServices,
  type ProjectServiceDefinition
} from '@vcloudrunner/shared-types';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

const { ProjectDomainsRepository } = await import('./project-domains.repository.js');
const { ProjectsRepository } = await import('./projects.repository.js');
const { ProjectsService } = await import('./projects.service.js');
const {
  RuntimeUnavailableError,
  ProjectDomainNotFoundError,
  ProjectDomainRemovalNotAllowedError,
  ProjectDomainReservedError,
  ProjectDeletionNotAllowedError,
  ProjectNotFoundError
} = await import('../../server/domain-errors.js');

const baseInput = {
  userId: '00000000-0000-0000-0000-000000000010',
  name: 'Example Project',
  slug: 'example-project',
  gitRepositoryUrl: 'https://example.com/repo.git',
  defaultBranch: 'main'
};

test('createProject defaults to one public app service when services are omitted', async (t) => {
  let capturedInput: Record<string, unknown> | null = null;

  t.mock.method(ProjectsRepository.prototype, 'create', async (input: Record<string, unknown>) => {
    capturedInput = input as Record<string, unknown>;
    return {
      id: 'project-1',
      ...input
    } as any;
  });

  const service = new ProjectsService({} as never);
  const created = await service.createProject(baseInput);

  assert.deepEqual(capturedInput?.['services'], createDefaultProjectServices());
  assert.deepEqual((created as { services: unknown }).services, createDefaultProjectServices());
});

test('createProject preserves an explicit multi-service composition', async (t) => {
  let capturedInput: Record<string, unknown> | null = null;
  const services: ProjectServiceDefinition[] = [
    {
      name: 'frontend',
      kind: 'web',
      sourceRoot: 'apps/frontend',
      exposure: 'public',
      runtime: {
        containerPort: 3000
      }
    },
    {
      name: 'worker',
      kind: 'worker',
      sourceRoot: 'apps/worker',
      exposure: 'internal'
    }
  ];

  t.mock.method(ProjectsRepository.prototype, 'create', async (input: Record<string, unknown>) => {
    capturedInput = input as Record<string, unknown>;
    return {
      id: 'project-2',
      ...input
    } as any;
  });

  const service = new ProjectsService({} as never);
  const created = await service.createProject({
    ...baseInput,
    services
  });

  assert.deepEqual(capturedInput?.['services'], services);
  assert.deepEqual((created as { services: unknown }).services, services);
});

test('createProjectDomain stores the domain in a tidy form, with the port of the public service', async (t) => {
  let capturedInput: Record<string, unknown> | null = null;

  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId,
    slug: 'example-project',
    services: createDefaultProjectServices()
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'createDomain', async (input: Record<string, unknown>) => {
    capturedInput = input;
    return {
      id: 'domain-1',
      projectId: input.projectId,
      deploymentId: null,
      host: input.host,
      targetPort: input.targetPort,
      createdAt: new Date('2026-03-27T10:00:00.000Z'),
      updatedAt: new Date('2026-03-27T10:00:00.000Z')
    } as any;
  });

  const service = new ProjectsService({} as never);
  const domain = await service.createProjectDomain({
    projectId: 'project-1',
    host: 'API.Example.com.'
  });

  assert.ok(capturedInput);
  assert.equal(capturedInput['projectId'], 'project-1');
  assert.equal(capturedInput['host'], 'api.example.com');
  assert.equal(capturedInput['targetPort'], 3000);
  assert.equal(domain.host, 'api.example.com');
});

test('createProjectDomain rejects reserved platform hosts', async (t) => {
  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId,
    slug: 'example-project',
    services: createDefaultProjectServices()
  } as any));

  const service = new ProjectsService({} as never);

  await assert.rejects(
    () => service.createProjectDomain({
      projectId: 'project-1',
      host: 'example-project.localhost'
    }),
    ProjectDomainReservedError
  );
});

test('removeProjectDomain rejects attempts to remove the platform default host', async (t) => {
  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId,
    slug: 'example-project',
    services: createDefaultProjectServices()
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'findDomainById', async () => ({
    id: 'domain-default',
    projectId: 'project-1',
    deploymentId: 'dep-1',
    host: 'example-project.localhost',
    targetPort: 3000,
    createdAt: new Date('2026-03-27T10:00:00.000Z'),
    updatedAt: new Date('2026-03-27T10:00:00.000Z'),
    deploymentStatus: 'running'
  } as any));

  const service = new ProjectsService({} as never);

  await assert.rejects(
    () => service.removeProjectDomain({
      projectId: 'project-1',
      domainId: 'domain-default'
    }),
    ProjectDomainReservedError
  );
});

test('removeProjectDomain throws when the domain claim does not exist', async (t) => {
  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId,
    slug: 'example-project',
    services: createDefaultProjectServices()
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'findDomainById', async () => null);

  const service = new ProjectsService({} as never);

  await assert.rejects(
    () => service.removeProjectDomain({
      projectId: 'project-1',
      domainId: 'domain-missing'
    }),
    ProjectDomainNotFoundError
  );
});

test('removeProjectDomain rejects removing a custom domain that is attached to a queued deployment snapshot', async (t) => {
  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId,
    slug: 'example-project',
    services: createDefaultProjectServices()
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'findDomainById', async () => ({
    id: 'domain-custom-active',
    projectId: 'project-1',
    deploymentId: 'dep-1',
    host: 'api.example.com',
    targetPort: 3000,
    createdAt: new Date('2026-03-27T10:00:00.000Z'),
    updatedAt: new Date('2026-03-27T10:00:00.000Z'),
    deploymentStatus: 'queued'
  } as any));

  const service = new ProjectsService({} as never);

  await assert.rejects(
    () => service.removeProjectDomain({
      projectId: 'project-1',
      domainId: 'domain-custom-active'
    }),
    ProjectDomainRemovalNotAllowedError
  );
});

test('removeProjectDomain deactivates the live route before deleting an attached custom domain', async (t) => {
  let removeCallCount = 0;
  const syncedAfterRemovals: number[] = [];

  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId,
    slug: 'example-project',
    services: createDefaultProjectServices()
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'findDomainById', async () => ({
    id: 'domain-custom-active',
    projectId: 'project-1',
    deploymentId: 'dep-1',
    host: 'api.example.com',
    targetPort: 3000,
    createdAt: new Date('2026-03-27T10:00:00.000Z'),
    updatedAt: new Date('2026-03-27T10:00:00.000Z'),
    deploymentStatus: 'running'
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'removeDomain', async () => {
    removeCallCount += 1;
    return { id: 'domain-custom-active' } as any;
  });

  const service = new ProjectsService(
    {} as never,
    {
      syncRoutes: async () => {
        // The claim has to be gone before the proxy is updated.
        syncedAfterRemovals.push(removeCallCount);
      },
      removeProject: async () => undefined
    }
  );

  await service.removeProjectDomain({
    projectId: 'project-1',
    domainId: 'domain-custom-active'
  });

  assert.deepEqual(syncedAfterRemovals, [1]);
  assert.equal(removeCallCount, 1);
});

test('removeProjectDomain deletes a custom domain claim', async (t) => {
  let removeCallCount = 0;

  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId,
    slug: 'example-project',
    services: createDefaultProjectServices()
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'findDomainById', async () => ({
    id: 'domain-custom',
    projectId: 'project-1',
    deploymentId: null,
    host: 'api.example.com',
    targetPort: 3000,
    createdAt: new Date('2026-03-27T10:00:00.000Z'),
    updatedAt: new Date('2026-03-27T10:00:00.000Z'),
    deploymentStatus: null
  } as any));
  t.mock.method(ProjectDomainsRepository.prototype, 'removeDomain', async () => {
    removeCallCount += 1;
    return { id: 'domain-custom' } as any;
  });

  const service = new ProjectsService({} as never);
  await service.removeProjectDomain({
    projectId: 'project-1',
    domainId: 'domain-custom'
  });

  assert.equal(removeCallCount, 1);
});

test('removeProject throws when the project does not exist', async (t) => {
  t.mock.method(ProjectsRepository.prototype, 'findById', async () => null);

  const service = new ProjectsService({} as never);

  await assert.rejects(
    () => service.removeProject({
      projectId: 'project-1'
    }),
    ProjectNotFoundError
  );
});

test('removeProject rejects deletion while active deployments still exist', async (t) => {
  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId
  } as any));
  t.mock.method(ProjectsRepository.prototype, 'listActiveDeployments', async () => ([
    {
      id: 'deployment-1',
      projectId: 'project-1',
      serviceName: 'frontend',
      status: 'running'
    }
  ] as any));

  const service = new ProjectsService({} as never);

  await assert.rejects(
    () => service.removeProject({
      projectId: 'project-1'
    }),
    (error: unknown) => error instanceof ProjectDeletionNotAllowedError
      && error.message.includes('frontend')
  );
});

test('removeProject deactivates live routes, removes managed databases, and deletes the project', async (t) => {
  const removedProjects: Array<[string, boolean]> = [];
  const removedDatabaseIds: string[] = [];
  let deleteProjectCallCount = 0;

  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId
  } as any));
  t.mock.method(ProjectsRepository.prototype, 'listActiveDeployments', async () => []);
  t.mock.method(ProjectsRepository.prototype, 'deleteProject', async () => {
    deleteProjectCallCount += 1;
    return { id: 'project-1' } as any;
  });

  const service = new ProjectsService(
    {} as never,
    {
      syncRoutes: async () => undefined,
      removeProject: async (projectId: string, options: { deleteData: boolean }) => {
        removedProjects.push([projectId, options.deleteData]);
      }
    },
    {
      listProjectDatabases: async () => ([
        { id: 'db-1' },
        { id: 'db-2' }
      ]),
      removeProjectDatabase: async (input: { databaseId: string }) => {
        removedDatabaseIds.push(input.databaseId);
      }
    } as never
  );

  await service.removeProject({
    projectId: 'project-1'
  });

  assert.deepEqual(removedProjects, [['project-1', false]]);
  assert.deepEqual(removedDatabaseIds, ['db-1', 'db-2']);
  assert.equal(deleteProjectCallCount, 1);
});

test('removeProject keeps all records when its containers cannot be removed', async (t) => {
  t.mock.method(ProjectsRepository.prototype, 'findById', async () => ({
    id: 'project-1',
    userId: baseInput.userId
  } as any));
  t.mock.method(ProjectsRepository.prototype, 'listActiveDeployments', async () => []);

  const service = new ProjectsService(
    {} as never,
    {
      syncRoutes: async () => undefined,
      removeProject: async () => {
        throw new RuntimeUnavailableError();
      }
    },
    {
      listProjectDatabases: async () => [],
      removeProjectDatabase: async () => undefined
    } as never
  );

  await assert.rejects(
    () => service.removeProject({
      projectId: 'project-1'
    }),
    RuntimeUnavailableError
  );
});
