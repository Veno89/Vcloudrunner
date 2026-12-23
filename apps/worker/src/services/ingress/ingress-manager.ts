export interface IngressManager {
  /** Makes the proxy serve exactly the applications that should be reachable now. */
  syncRoutes(): Promise<void>;
}
