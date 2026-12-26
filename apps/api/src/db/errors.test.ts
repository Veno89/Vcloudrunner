import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { AuthService } from '../modules/auth/auth.service.js';
import { DeploymentsService } from '../modules/deployments/deployments.service.js';
import { ProjectDatabasesService } from '../modules/project-databases/project-databases.service.js';
import { ProjectsService } from '../modules/projects/projects.service.js';
import {
  ProjectDatabaseAlreadyExistsError,
  ProjectDomainAlreadyExistsError,
  ProjectNotFoundError,
  ProjectSlugTakenError,
  UserEmailTakenError
} from '../server/domain-errors.js';
import { createTestDatabase } from '../test/database.js';
import { UNIQUE_VIOLATION, violatesConstraint } from './errors.js';
import { deployments } from './schema.js';

// A real database, because the errors are what matters here: made-up ones once hid that none of these
// messages ever reached the person.
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let owner: Awaited<ReturnType<typeof database.addUser>>;
let shop: Awaited<ReturnType<typeof database.addProject>>;

before(async () => {
  database = await createTestDatabase();
  owner = await database.addUser();
  shop = await database.addProject(owner.id);
});
after(() => database.close());

test('a second project with the same address is refused with a reason', async () => {
  await assert.rejects(
    new ProjectsService(database.db).createProject({ userId: owner.id, name: 'Shop', slug: 'shop', gitRepositoryUrl: 'https://example.com/shop.git', defaultBranch: 'main' }),
    ProjectSlugTakenError
  );
});

test('a domain that a project has already is refused with a reason', async () => {
  const projects = new ProjectsService(database.db);
  await projects.createProjectDomain({ projectId: shop.id, host: 'shop.example.com' });
  await assert.rejects(projects.createProjectDomain({ projectId: shop.id, host: 'Shop.example.com' }), ProjectDomainAlreadyExistsError);
});

test('a second database with the same name is refused with a reason', async () => {
  const databases = new ProjectDatabasesService(database.db);
  await databases.createProjectDatabase({ projectId: shop.id, name: 'main', serviceNames: ['app'] });
  await assert.rejects(databases.createProjectDatabase({ projectId: shop.id, name: 'main', serviceNames: ['app'] }), ProjectDatabaseAlreadyExistsError);
});

test('an email address of another account is refused with a reason', async () => {
  const other = await database.addUser('other@example.com');
  await assert.rejects(
    new AuthService(database.db).upsertViewerProfile({ userId: other.id, role: 'user', scopes: [] }, { name: 'Other', email: owner.email }),
    UserEmailTakenError
  );
});

test('a deployment of a project that was deleted meanwhile says so', async () => {
  const gone = { ...shop, id: '00000000-0000-4000-8000-000000000009' };
  const service = new DeploymentsService(database.db, {} as never, { projectsRepository: { findById: async () => gone } as never });
  await assert.rejects(service.createDeployment({ projectId: gone.id, correlationId: 'test' }), ProjectNotFoundError);
});

test('the database allows one waiting or building deployment of a service', async () => {
  const waiting = { projectId: shop.id, serviceName: 'app', status: 'queued' as const };
  await database.db.insert(deployments).values(waiting);
  await assert.rejects(
    async () => database.db.insert(deployments).values({ ...waiting, status: 'building' }),
    (error) => violatesConstraint(error, UNIQUE_VIOLATION, 'deployments_project_service_single_active_idx') && !violatesConstraint(error, UNIQUE_VIOLATION, 'another_constraint')
  );
});
