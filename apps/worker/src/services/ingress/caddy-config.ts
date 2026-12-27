import { createHash } from 'node:crypto';

import { ACCESS_PAGE_PATH, DOMAIN_CHECK_PATH, accessCookieName, type ProjectVisibility } from '@vcloudrunner/shared-types';

import { PROJECT_SUBNETS } from '../app-networks.js';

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
  /** The ports as browsers on this computer see them. */
  httpPort: number;
  httpsPort: number;
}

type Json = Record<string, unknown>;

const DASHBOARD_PORT = 8000;
const LOCAL_APPS_PORT = 8080;
const PUBLIC_APPS_PORT = 8081;
const LOCAL_APPS_HTTPS_PORT = 8443;
const INTERNAL_APPS_PORT = 8082;
/** The networks of hosted applications. See AppNetworks. */
const PROJECT_NETWORKS = [PROJECT_SUBNETS];
/** The names under which the dashboard can be opened. */
const DASHBOARD_NAMES = ['localhost', '127.0.0.1', '[::1]'];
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

/** Where the tunnel can stand. The networks of hosted applications are refused before this counts. */
const TUNNEL_NETWORKS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];

/**
 * Who a visitor from the internet is, as Cloudflare says it. Visitors can send the usual headers themselves,
 * so the application gets one address and one name that cannot be made up.
 */
const VISITOR_FROM_INTERNET: Record<string, string[]> = { 'X-Forwarded-For': ['{http.vars.client_ip}'], 'X-Forwarded-Host': ['{http.request.hostport}'] };

/**
 * Browsers send cookies to every port of an address. So an application would see that somebody is signed in to the
 * dashboard or to another application, and could use it. These cookies are none of its business.
 */
const WITHOUT_OUR_COOKIES: Json = { Cookie: [{ search_regexp: 'vcloudrunner_(?:access_[0-9a-f]+|dashboard_session)=[^;]*(?:;\\s*|$)', replace: '' }] };

function appHandlers(app: AppRoute, options: { plainHttp?: boolean; fromInternet?: boolean; requestHeaders?: Record<string, string[]> } = {}): Json[] {
  if (!app.upstream) {
    return [messagePage(503, `${app.name} is not running`, 'Start it from the Vcloudrunner dashboard, then reload this page.')];
  }

  return [{
    handler: 'reverse_proxy',
    upstreams: [{ dial: app.upstream }],
    stream_close_delay: STREAM_CLOSE_DELAY,
    headers: {
      request: { replace: WITHOUT_OUR_COOKIES, ...(options.fromInternet || options.requestHeaders ? { set: { ...(options.fromInternet ? VISITOR_FROM_INTERNET : {}), ...options.requestHeaders } } : {}) },
      // This policy makes browsers load every file over HTTPS, which does not exist here.
      ...(options.plainHttp ? { response: { replace: { 'Content-Security-Policy': [{ search_regexp: ';?\\s*upgrade-insecure-requests', replace: '' }] } } } : {})
    }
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

function redirectTo(scheme: 'http' | 'https', host: string, port: number): Json {
  return {
    handler: 'static_response',
    status_code: 307,
    headers: { Location: [`${scheme}://${host}${port === (scheme === 'https' ? 443 : 80) ? '' : `:${port}`}{http.request.uri}`] }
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
      { match: [{ host: DASHBOARD_NAMES, path: ['/agent/*'] }], handle: [proxyTo(input.apiUpstream)], terminal: true },
      hostRoute(DASHBOARD_NAMES, [proxyTo(input.dashboardUpstream)]),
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
            ...appHandlers(app, app.localHttps ? { requestHeaders: { 'X-Forwarded-Proto': ['https'] } } : {})
          ],
          terminal: true
        })),
      { handle: [{ handler: 'static_response', status_code: 403 }] }
    ]),
    local: server(`:${LOCAL_APPS_PORT}`, [
      refuseHostedApplications,
      ...input.apps
        .filter((app) => app.localHosts.length > 0)
        .map((app) => hostRoute(app.localHosts, app.localHttps ? [redirectTo('https', '{http.request.host}', input.httpsPort)] : appHandlers(app))),
      { handle: [messagePage(404, 'No application here', 'This address does not belong to an application on this computer.')] }
    ]),
    public: { ...server(`:${PUBLIC_APPS_PORT}`, [
      refuseHostedApplications,
      ...(publicHosts.length > 0
        ? [{ match: [{ host: publicHosts, path: [DOMAIN_CHECK_PATH] }], handle: [{ handler: 'static_response', status_code: 200, body: input.domainCheckToken }], terminal: true }]
        : []),
      ...input.apps
        .filter((app) => app.visibility === 'public' && app.publicHosts.length > 0)
        .map((app) => hostRoute(app.publicHosts, guarded(app, appHandlers(app, { fromInternet: true }), (upstream) => ({ ...proxyTo(upstream), headers: { request: { set: VISITOR_FROM_INTERNET } } }), input.apiUpstream))),
      { handle: [{ handler: 'static_response', status_code: 404 }] }
    ]), trusted_proxies: { source: 'static', ranges: TUNNEL_NETWORKS }, client_ip_headers: ['Cf-Connecting-Ip'] }
  };

  const secureApps = input.apps.filter((app) => app.localHttps && app.localHosts.length > 0);
  if (secureApps.length > 0) {
    servers['local-https'] = {
      listen: [`:${LOCAL_APPS_HTTPS_PORT}`],
      routes: [refuseHostedApplications, ...secureApps.map((app) => hostRoute(app.localHosts, appHandlers(app)))],
      tls_connection_policies: [{}],
      // Certificates are issued by the proxy itself. Redirects are handled per application.
      automatic_https: { disable_redirects: true }
    };
  }

  for (const app of input.apps) {
    if (app.visibility === 'network' && app.networkPort !== null) {
      servers[`network-${app.networkPort}`] = server(`:${app.networkPort}`, [
        refuseHostedApplications,
        // Under the name of the dashboard, the browser would treat both as one website.
        { match: [{ host: DASHBOARD_NAMES }], handle: [redirectTo(app.localHttps ? 'https' : 'http', app.localHosts[0]!, app.localHttps ? input.httpsPort : input.httpPort)], terminal: true },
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
