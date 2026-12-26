import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import { createDefaultProjectServices } from '@vcloudrunner/shared-types';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

const { createTokenDatabase } = await import('../../test/sign-in.js');
const { authContextPlugin } = await import('../../plugins/auth-context.js');
const { errorHandlerPlugin } = await import('../../plugins/error-handler.js');
const { createProjectsRoutes } = await import('./projects.routes.js');
const { ProjectsService } = await import('./projects.service.js');

const ownerUserId = '00000000-0000-0000-0000-000000000010';
const outsiderUserId = '00000000-0000-0000-0000-000000000030';
const adminUserId = '00000000-0000-0000-0000-000000000040';
const projectId = '10000000-0000-0000-0000-000000000001';

const project = {
  id: projectId,
  userId: ownerUserId,
  name: 'Example Project',
  slug: 'example-project',
  gitRepositoryUrl: 'https://example.com/repo.git',
  defaultBranch: 'main',
  services: createDefaultProjectServices()
};

async function withProjectsRoutesApp(
  t: TestContext,
  options: {
    token: string;
    actorUserId: string;
    role?: 'admin' | 'user';
    scopes?: string[];
    accessibleProjects?: typeof project[];
    onCreateProjectInput?: (input: Record<string, unknown>) => void;
    listProjectDomainsResult?: Array<Record<string, unknown>>;
    onCreateProjectDomain?: (input: Record<string, unknown>) => unknown;
    onRemoveProjectDomain?: (input: Record<string, unknown>) => unknown;
    onRemoveProject?: (input: Record<string, unknown>) => unknown;
  },
  run: (app: FastifyInstance) => Promise<void>
) {
  const mockDbClient = createTokenDatabase([{
    token: options.token,
    userId: options.actorUserId,
    role: options.role ?? 'user',
    scopes: options.scopes ?? ['projects:read']
  }]);

  t.mock.method(ProjectsService.prototype, 'createProject', async (input: Record<string, unknown>) => {
    options.onCreateProjectInput?.(input as Record<string, unknown>);
    return {
      ...project,
      ...(input && typeof input === 'object' && 'services' in input ? { services: (input as { services?: typeof project.services }).services ?? project.services } : {})
    };
  });
  t.mock.method(ProjectsService.prototype, 'getProjectById', async () => project);
  t.mock.method(ProjectsService.prototype, 'listProjectDomains', async () => options.listProjectDomainsResult ?? []);
  t.mock.method(ProjectsService.prototype, 'listProjectsByUser', async () => options.accessibleProjects ?? []);
  t.mock.method(ProjectsService.prototype, 'createProjectDomain', async (input: Record<string, unknown>) => {
    const result = options.onCreateProjectDomain?.(input);
    return result ?? {
      id: 'domain-1',
      projectId,
      deploymentId: null,
      host: input.host,
      targetPort: 3000,
      createdAt: '2026-03-27T10:00:00.000Z',
      updatedAt: '2026-03-27T10:00:00.000Z'
    };
  });
  t.mock.method(ProjectsService.prototype, 'removeProjectDomain', async (input: Record<string, unknown>) => {
    options.onRemoveProjectDomain?.(input);
  });
  t.mock.method(ProjectsService.prototype, 'removeProject', async (input: Record<string, unknown>) => {
    options.onRemoveProject?.(input);
  });
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
  });

  app.register(errorHandlerPlugin);
  app.register(authContextPlugin, { dbClient: mockDbClient });
  
  const projectsService = new ProjectsService(mockDbClient);
  app.register(createProjectsRoutes(projectsService), { prefix: '/v1' });

  await app.ready();
  await run(app);
}

test('create project allows admin access to another user without explicit token scopes', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'admin-create-project-token-123',
    actorUserId: adminUserId,
    role: 'admin',
    scopes: [],
  }, async (app) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        authorization: 'Bearer admin-create-project-token-123'
      },
      payload: {
        userId: ownerUserId,
        name: project.name,
        slug: project.slug,
        gitRepositoryUrl: project.gitRepositoryUrl,
        defaultBranch: project.defaultBranch
      }
    });

    assert.equal(res.statusCode, 201);
    assert.deepEqual(JSON.parse(res.body), { data: project });
  });
});

test('create project rejects tokens missing projects:write scope', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'member-create-project-no-write-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:read'],
  }, async (app) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        authorization: 'Bearer member-create-project-no-write-token-123'
      },
      payload: {
        userId: ownerUserId,
        name: project.name,
        slug: project.slug,
        gitRepositoryUrl: project.gitRepositoryUrl,
        defaultBranch: project.defaultBranch
      }
    });

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'FORBIDDEN_TOKEN_SCOPE');
  });
});

test('list project domains returns the stored domains', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'member-project-domains-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:read'],
    listProjectDomainsResult: [{
      id: 'domain-1',
      projectId,
      deploymentId: 'deployment-1',
      host: 'example-project.apps.platform.example.com',
      targetPort: 3100,
      createdAt: '2026-03-27T10:00:00.000Z',
      updatedAt: '2026-03-27T10:05:00.000Z'
    }]
  }, async (app) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/domains`,
      headers: {
        authorization: 'Bearer member-project-domains-token-123'
      }
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), {
      data: [{
        id: 'domain-1',
        projectId,
        deploymentId: 'deployment-1',
        host: 'example-project.apps.platform.example.com',
        targetPort: 3100,
        createdAt: '2026-03-27T10:00:00.000Z',
        updatedAt: '2026-03-27T10:05:00.000Z'
      }]
    });
  });
});

test('create project domain stores a pending custom domain claim', async (t) => {
  let capturedInput: Record<string, unknown> | null = null;

  await withProjectsRoutesApp(t, {
    token: 'member-project-domain-create-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:write'],
    onCreateProjectDomain: (input) => {
      capturedInput = input;
      return {
        id: 'domain-create-1',
        projectId,
        deploymentId: null,
        host: input.host,
        targetPort: 3000,
        createdAt: '2026-03-27T11:00:00.000Z',
        updatedAt: '2026-03-27T11:00:00.000Z'
      };
    }
  }, async (app) => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/domains`,
      headers: {
        authorization: 'Bearer member-project-domain-create-token-123'
      },
      payload: {
        host: 'api.example.com'
      }
    });

    assert.equal(res.statusCode, 201);
    assert.deepEqual(capturedInput, {
      projectId,
      host: 'api.example.com'
    });
    assert.equal(JSON.parse(res.body).data.host, 'api.example.com');
  });
});

test('remove project domain deletes a custom domain claim', async (t) => {
  const removedInputs: Array<Record<string, unknown>> = [];

  await withProjectsRoutesApp(t, {
    token: 'member-project-domain-remove-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:write'],
    onRemoveProjectDomain: (input) => {
      removedInputs.push(input);
    }
  }, async (app) => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}/domains/10000000-0000-0000-0000-000000000099`,
      headers: {
        authorization: 'Bearer member-project-domain-remove-token-123'
      }
    });

    assert.equal(res.statusCode, 204);
    assert.deepEqual(removedInputs, [{
      projectId,
      domainId: '10000000-0000-0000-0000-000000000099'
    }]);
  });
});

test('create project rejects non-admin access to another user resource', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'member-create-project-cross-user-token-123',
    actorUserId: outsiderUserId,
    scopes: ['projects:write'],
  }, async (app) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        authorization: 'Bearer member-create-project-cross-user-token-123'
      },
      payload: {
        userId: ownerUserId,
        name: project.name,
        slug: project.slug,
        gitRepositoryUrl: project.gitRepositoryUrl,
        defaultBranch: project.defaultBranch
      }
    });

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'FORBIDDEN_USER_ACCESS');
  });
});

test('create project accepts a valid multi-service composition', async (t) => {
  let capturedInput: Record<string, unknown> | null = null;

  await withProjectsRoutesApp(t, {
    token: 'owner-create-project-services-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:write'],
    onCreateProjectInput: (input) => {
      capturedInput = input;
    }
  }, async (app) => {
    const services = [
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
        name: 'api',
        kind: 'web',
        sourceRoot: 'apps/api',
        exposure: 'internal',
        runtime: {
          containerPort: 4000
        }
      }
    ];

    const res = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        authorization: 'Bearer owner-create-project-services-token-123'
      },
      payload: {
        userId: ownerUserId,
        name: project.name,
        slug: project.slug,
        gitRepositoryUrl: project.gitRepositoryUrl,
        defaultBranch: project.defaultBranch,
        services
      }
    });

    assert.equal(res.statusCode, 201);
    assert.deepEqual(capturedInput?.services, services);
    assert.deepEqual(JSON.parse(res.body), {
      data: {
        ...project,
        services
      }
    });
  });
});

test('create project rejects service compositions without exactly one public service', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'owner-create-project-invalid-services-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:write'],
  }, async (app) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        authorization: 'Bearer owner-create-project-invalid-services-token-123'
      },
      payload: {
        userId: ownerUserId,
        name: project.name,
        slug: project.slug,
        gitRepositoryUrl: project.gitRepositoryUrl,
        services: [
          {
            name: 'frontend',
            kind: 'web',
            sourceRoot: 'apps/frontend',
            exposure: 'public'
          },
          {
            name: 'marketing',
            kind: 'web',
            sourceRoot: 'apps/marketing',
            exposure: 'public'
          }
        ]
      }
    });

    assert.equal(res.statusCode, 400);
  });
});

test('list projects allows admin access to another user without explicit token scopes', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'admin-list-projects-token-123',
    actorUserId: adminUserId,
    role: 'admin',
    scopes: [],
    accessibleProjects: [project]
  }, async (app) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/users/${ownerUserId}/projects`,
      headers: {
        authorization: 'Bearer admin-list-projects-token-123'
      }
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { data: [project] });
  });
});

test('list projects rejects tokens missing projects:read scope', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'member-list-no-read-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:write'],
    accessibleProjects: [project]
  }, async (app) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/users/${ownerUserId}/projects`,
      headers: {
        authorization: 'Bearer member-list-no-read-token-123'
      }
    });

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'FORBIDDEN_TOKEN_SCOPE');
  });
});

test('get project by id allows the owner with projects:read scope', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'member-token-123',
    actorUserId: ownerUserId,
  }, async (app) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}`,
      headers: {
        authorization: 'Bearer member-token-123'
      }
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { data: project });
  });
});

test('get project by id rejects tokens missing projects:read scope', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'member-project-no-read-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:write'],
  }, async (app) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}`,
      headers: {
        authorization: 'Bearer member-project-no-read-token-123'
      }
    });

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'FORBIDDEN_TOKEN_SCOPE');
  });
});

test('list projects rejects non-admin access to another user resource', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'outsider-list-projects-token-123',
    actorUserId: outsiderUserId,
    scopes: ['projects:read'],
  }, async (app) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/users/${ownerUserId}/projects`,
      headers: {
        authorization: 'Bearer outsider-list-projects-token-123'
      }
    });

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'FORBIDDEN_USER_ACCESS');
  });
});

test('get project by id rejects everybody except the owner and administrators', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'outsider-token-123',
    actorUserId: outsiderUserId,
  }, async (app) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}`,
      headers: {
        authorization: 'Bearer outsider-token-123'
      }
    });

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'FORBIDDEN_PROJECT_ACCESS');
  });
});

test('delete project allows current owners with projects:write scope', async (t) => {
  let capturedInput: Record<string, unknown> | null = null;

  await withProjectsRoutesApp(t, {
    token: 'owner-delete-project-token-123',
    actorUserId: ownerUserId,
    scopes: ['projects:write'],
    onRemoveProject: (input) => {
      capturedInput = input;
    }
  }, async (app) => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}`,
      headers: {
        authorization: 'Bearer owner-delete-project-token-123'
      }
    });

    assert.equal(res.statusCode, 204);
    assert.deepEqual(capturedInput, {
      projectId,
      deleteData: false
    });
  });
});

test('delete project rejects everybody except the owner and administrators', async (t) => {
  await withProjectsRoutesApp(t, {
    token: 'project-admin-delete-project-token-123',
    actorUserId: outsiderUserId,
    scopes: ['projects:write'],
  }, async (app) => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}`,
      headers: {
        authorization: 'Bearer project-admin-delete-project-token-123'
      }
    });

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'FORBIDDEN_PROJECT_ACCESS');
  });
});
