import 'server-only';

import { hostingFetch } from './hosting-api';

async function describe(answer: Response | null) {
  const body = await answer?.json().catch(() => null) as { message?: string } | null;
  return body?.message ?? 'Vcloudrunner does not answer. Try again in a moment.';
}

/** Passes a file from the API on to the browser, without collecting it here. */
export async function download(path: string, fileName?: string): Promise<Response> {
  const answer = await hostingFetch(path).catch(() => null);
  if (!answer?.ok || !answer.body) {
    return new Response(await describe(answer), { status: answer?.status ?? 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  const headers = new Headers({ 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  for (const name of ['content-length', 'content-disposition']) {
    const value = answer.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (fileName) {
    headers.set('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  }
  return new Response(answer.body, { headers });
}

/** Passes a file from the browser on to the API. Only the dashboard itself may send one. */
export async function upload(path: string, request: Request): Promise<Response> {
  if (request.headers.get('sec-fetch-site') !== 'same-origin' || !request.body) {
    return Response.json({ message: 'This request was not made by the dashboard.' }, { status: 403 });
  }
  const init: RequestInit & { duplex: 'half' } = { method: 'PUT', body: request.body, duplex: 'half', headers: { 'content-type': 'application/octet-stream' } };
  const answer = await hostingFetch(path, init).catch(() => null);
  return answer?.ok ? Response.json(await answer.json()) : Response.json({ message: await describe(answer) }, { status: answer?.status ?? 503 });
}

/** The address of the API for one project, with the parameters of the request that belong to it. */
export function projectPath(id: string, rest: string, request?: Request, names: string[] = []) {
  const given = request ? new URL(request.url).searchParams : new URLSearchParams();
  const query = new URLSearchParams(names.flatMap((name) => { const value = given.get(name); return value === null ? [] : [[name, value]]; }));
  return `/projects/${encodeURIComponent(id)}${rest}${query.size > 0 ? `?${query}` : ''}`;
}
