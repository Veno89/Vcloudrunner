/** A version that answers already, but is not recorded as the current one yet. */
export interface ActivatingVersion {
  projectId: string;
  containerId: string;
  port: number;
}

export interface IngressManager {
  /** Makes the proxy serve exactly the applications that should be reachable now. */
  syncRoutes(activating?: ActivatingVersion): Promise<void>;
}
