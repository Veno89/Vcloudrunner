import { request } from 'node:http';

import { deriveInternalToken } from '@vcloudrunner/shared-types/sealed';

import { env } from '../../config/env.js';

export interface ApplicationRequest {
  host: string;
  path: string;
  method: string;
  bearer: string | null;
  /** Shown in the logs of the application. */
  sender?: string;
  timeoutMs?: number;
}

/** Sends a request to an application through a listener of the proxy that only this service may use. */
export function sendToApplication({ host, path, method, bearer, sender = 'vcloudrunner-schedule', timeoutMs = 5 * 60_000 }: ApplicationRequest): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(env.APPS_INTERNAL_URL, {
      method, path, timeout: timeoutMs,
      headers: {
        host, 'user-agent': sender, 'x-vcloudrunner-internal': deriveInternalToken(env.ENCRYPTION_KEY, 'application-request'),
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(method === 'POST' ? { 'content-length': '0' } : {})
      }
    }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { if (text.length < 500) text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text: text.slice(0, 500) }));
      response.on('error', reject);
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error(`No answer within ${timeoutMs >= 60_000 ? `${timeoutMs / 60_000} minutes` : `${timeoutMs / 1_000} seconds`}`)));
    outgoing.on('error', reject);
    outgoing.end();
  });
}
