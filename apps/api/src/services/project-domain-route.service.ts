import { WorkerRuntimeClient, type WorkerRuntime } from './worker-runtime.client.js';

export interface ProjectDomainRouteManager {
  /** Applies the domains stored in the database to the proxy. */
  syncRoutes(): Promise<void>;
  removeProject(projectId: string, options: { deleteData: boolean }): Promise<void>;
}

export function createProjectDomainRouteService(
  runtime: Pick<WorkerRuntime, 'syncRoutes' | 'removeProject'> = new WorkerRuntimeClient()
): ProjectDomainRouteManager {
  return {
    async syncRoutes() {
      // The worker repeats this on its own, so a missed call only delays the change.
      await runtime.syncRoutes().catch(() => undefined);
    },
    removeProject: (projectId, options) => runtime.removeProject(projectId, options)
  };
}

export const defaultProjectDomainRouteService = createProjectDomainRouteService();
