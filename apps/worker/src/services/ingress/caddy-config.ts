import { createHash } from 'node:crypto';

import { ACCESS_PAGE_PATH, DOMAIN_CHECK_PATH, accessCookieName, type ProjectVisibility } from '@vcloudrunner/shared-types';

/** One project as the proxy sees it. `upstream` is null while the application is not running. */
export interface AppRoute {
  projectId: string;
  name: string;
  localHosts: string[];
  publicHosts: string[];
  visibility: ProjectVisibility;
  /** Serve the application with a certificate of this computer's own authority. */
  localHttps: boolean;
  networkPort: number | null;
  /** What visitors from other devices have to show, when a password is set. */
  accessToken: string | null;
  upstream: string | null;
}

/** Docker resolves the short id of a container on the network of its project. */
export function upstreamFor(containerId: string, port: number) {
  return `${containerId.slice(0, 12)}:${port}`;
}

export interface CaddyConfigInput {
  domainCheckToken: string;
  internalToken: string;
  apps: AppRoute[];
  adminSocket: string;
  dashboardUpstream: string;
  apiUpstream: string;
  platformDomain: string;
  /** The HTTPS port as browsers on this computer see it. */
  httpsPort: number;
}

type Json = Record<string, unknown>;

const DASHBOARD_PORT = 8000;
const LOCAL_APPS_PORT = 8080;
const PUBLIC_APPS_PORT = 8081;
const LOCAL_APPS_HTTPS_PORT = 8443;
const INTERNAL_APPS_PORT = 8082;
/** The networks of hosted applications. See AppNetworks. */
const PROJECT_NETWORKS = ['10.213.0.0/16'];
const INTERNAL_HEADER = 'X-Vcloudrunner-Internal';

/**
 * The proxy is connected to the network of every project. Without this, a hosted application could
 * open the dashboard or a private application of another project through it.
 */
const refuseHostedApplications: Json = {
  match: [{ remote_ip: { ranges: PROJECT_NETWORKS } }],
  handle: [{ handler: 'static_response', status_code: 403, close: true }],
  terminal: true
};

/**
 * Open WebSocket connections survive a configuration change for this long. Without it, deploying
 * one application would disconnect the players of every other one.
 */
const STREAM_CLOSE_DELAY = '12h';

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function messagePage(status: number, title: string, text: string): Json {
  return {
    handler: 'static_response',
    status_code: status,
    headers: { 'Content-Type': ['text/html; charset=utf-8'], 'Cache-Control': ['no-store'] },
    body: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;color:#e6edf3;font:16px/1.5 system-ui,sans-serif}main{max-width:26rem;padding:2rem}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0;color:#9fb0c0}</style><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main></html>`
  };
}

function appHandlers(app: AppRoute, options: { plainHttp: boolean }): Json[] {
  if (!app.upstream) {
    return [messagePage(503, `${app.name} is not running`, 'Start it from the Vcloudrunner dashboard, then reload this page.')];
  }

  return [{
    handler: 'reverse_proxy',
    upstreams: [{ dial: app.upstream }],
    stream_close_delay: STREAM_CLOSE_DELAY,
    ...(options.plainHttp
      ? {
          // This policy makes browsers load every file over HTTPS, which does not exist here.
          headers: {
            response: {
              replace: {
                'Content-Security-Policy': [{ search_regexp: ';?\\s*upgrade-insecure-requests', replace: '' }]
              }
            }
          }
        }
      : {})
  }];
}

/**
 * Puts a password in front of an application. The page for it comes from the API. Everything after that is
 * decided here by the cookie, so the application keeps working while the platform is updated.
 */
function guarded(app: AppRoute, handle: Json[], proxyTo: (upstream: string) => Json, apiUpstream: string): Json[] {
  if (!app.accessToken) {
    return handle;
  }
  const signInPage: Json[] = [
    { handler: 'headers', request: { set: { 'X-Vcloudrunner-Target': ['{http.request.uri}'] } } },
    { handler: 'rewrite', uri: `/access/v1/${app.projectId}` },
    proxyTo(apiUpstream)
  ];
  return [{
    handler: 'subroute',
    routes: [
      { match: [{ path: [ACCESS_PAGE_PATH] }], handle: signInPage, terminal: true },
      { match: [{ header_regexp: { Cookie: { pattern: `(?:^|;\\s*)${accessCookieName(app.projectId)}=${app.accessToken}(?:;|$)` } } }], handle, terminal: true },
      { match: [{ method: ['GET'], header: { Accept: ['*text/html*'] } }], handle: signInPage, terminal: true },
      { handle: [{ handler: 'static_response', status_code: 401, headers: { 'Cache-Control': ['no-store'] }, body: 'Enter the password on the start page first.' }] }
    ]
  }];
}

function hostRoute(hosts: string[], handle: Json[]): Json {
  return { match: [{ host: hosts }], handle, terminal: true };
}

function redirectToHttps(port: number): Json {
  return {
    handler: 'static_response',
    status_code: 307,
    headers: { Location: [`https://{http.request.host}${port === 443 ? '' : `:${port}`}{http.request.uri}`] }
  };
}

function server(listen: string, routes: Json[]): Json {
  return { listen: [listen], routes, automatic_https: { disable: true } };
}

/**
 * The complete proxy configuration. The dashboard, local applications, home-network applications
 * and public applications are separate listeners, so opening one up can never expose another.
 */
export function renderCaddyConfig(input: CaddyConfigInput): { config: Json; id: string } {
  const proxyTo = (upstream: string): Json => ({
    handler: 'reverse_proxy',
    upstreams: [{ dial: upstream }],
    flush_interval: -1
  });

  const publicHosts = input.apps.filter((app) => app.visibility === 'public').flatMap((app) => app.publicHosts);
  const servers: Record<string, Json> = {
    // Only names for this computer are accepted, which stops DNS-rebinding attacks from websites.
    dashboard: server(`:${DASHBOARD_PORT}`, [
      refuseHostedApplications,
      hostRoute([`api.${input.platformDomain}`], [proxyTo(input.apiUpstream)]),
      { match: [{ host: ['localhost', '127.0.0.1', '[::1]'], path: ['/agent/*'] }], handle: [proxyTo(input.apiUpstream)], terminal: true },
      hostRoute(['localhost', '127.0.0.1', '[::1]'], [proxyTo(input.dashboardUpstream)]),
      { handle: [messagePage(421, 'Unknown address', 'Open the dashboard on this computer through localhost.')] }
    ]),
    // Requests of the platform itself, such as scheduled ones. Not published on the computer.
    internal: server(`:${INTERNAL_APPS_PORT}`, [
      refuseHostedApplications,
      ...input.apps
        .filter((app) => app.localHosts.length > 0)
        .map((app) => ({
          match: [{ host: app.localHosts, header: { [INTERNAL_HEADER]: [input.internalToken] } }],
          handle: [
            { handler: 'headers', request: { delete: [INTERNAL_HEADER] } },
            ...appHandlers(app, { plainHttp: false }).map((handler) => (handler.handler === 'reverse_proxy' && app.localHttps ? { ...handler, headers: { request: { set: { 'X-Forwarded-Proto': ['https'] } } } } : handler))
          ],
          terminal: true
        })),
      { handle: [{ handler: 'static_response', status_code: 403 }] }
    ]),
    local: server(`:${LOCAL_APPS_PORT}`, [
      refuseHostedApplications,
      ...input.apps
        .filter((app) => app.localHosts.length > 0)
        .map((app) => hostRoute(app.localHosts, app.localHttps ? [redirectToHttps(input.httpsPort)] : appHandlers(app, { plainHttp: false }))),
      { handle: [messagePage(404, 'No application here', 'This address does not belong to an application on this computer.')] }
    ]),
    public: server(`:${PUBLIC_APPS_PORT}`, [
      ...(publicHosts.length > 0
        ? [{ match: [{ host: publicHosts, path: [DOMAIN_CHECK_PATH] }], handle: [{ handler: 'static_response', status_code: 200, body: input.domainCheckToken }], terminal: true }]
        : []),
      ...input.apps
        .filter((app) => app.visibility === 'public' && app.publicHosts.length > 0)
        .map((app) => hostRoute(app.publicHosts, guarded(app, appHandlers(app, { plainHttp: false }), proxyTo, input.apiUpstream))),
      { handle: [{ handler: 'static_response', status_code: 404 }] }
    ])
  };

  const secureApps = input.apps.filter((app) => app.localHttps && app.localHosts.length > 0);
  if (secureApps.length > 0) {
    servers['local-https'] = {
      listen: [`:${LOCAL_APPS_HTTPS_PORT}`],
      routes: [refuseHostedApplications, ...secureApps.map((app) => hostRoute(app.localHosts, appHandlers(app, { plainHttp: false })))],
      tls_connection_policies: [{}],
      // Certificates are issued by the proxy itself. Redirects are handled per application.
      automatic_https: { disable_redirects: true }
    };
  }

  for (const app of input.apps) {
    if (app.visibility === 'network' && app.networkPort !== null) {
      servers[`network-${app.networkPort}`] = server(`:${app.networkPort}`, [
        { handle: guarded(app, appHandlers(app, { plainHttp: true }), proxyTo, input.apiUpstream) }
      ]);
    }
  }

  const http = { servers };
  const id = `vcloudrunner-${createHash('sha256').update(JSON.stringify(http)).digest('hex').slice(0, 24)}`;

  return {
    id,
    config: {
      admin: { listen: `unix/${input.adminSocket}`, config: { persist: false } },
      logging: { logs: { default: { level: 'WARN' } } },
      // The id lets the platform ask the proxy whether it still runs this exact configuration.
      apps: {
        http: { '@id': id, ...http },
        tls: { automation: { policies: [{ issuers: [{ module: 'internal' }] }] } },
        pki: { certificate_authorities: { local: { name: 'Vcloudrunner on this computer', install_trust: false } } }
      }
    }
  };
}
