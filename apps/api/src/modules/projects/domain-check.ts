import { lookup } from 'node:dns/promises';
import { request } from 'node:https';

import { deriveInternalToken } from '@vcloudrunner/shared-types/sealed';
import { DOMAIN_CHECK_PATH, type DomainCheckResult } from '@vcloudrunner/shared-types';

import { env } from '../../config/env.js';

const TIMEOUT_MS = 10_000;

interface Answer {
  status: number;
  body: string;
}

function get(host: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    // Redirects are not followed: only this address itself is of interest.
    const outgoing = request({ host, path: DOMAIN_CHECK_PATH, method: 'GET', timeout: TIMEOUT_MS, headers: { 'user-agent': 'vcloudrunner-domain-check' } }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { if (body.length < 4_096) body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      response.on('error', reject);
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error('timeout')));
    outgoing.on('error', reject);
    outgoing.end();
  });
}

/**
 * Opens a domain from the outside, as a visitor would, and tells where it leads. The proxy answers
 * with a value that only this installation knows.
 */
export async function checkDomain(host: string, dependencies: { resolve?: (host: string) => Promise<unknown>; get?: (host: string) => Promise<Answer> } = {}): Promise<DomainCheckResult> {
  try {
    await (dependencies.resolve ?? lookup)(host);
  } catch {
    return 'no-address';
  }

  try {
    const answer = await (dependencies.get ?? get)(host);
    if (answer.body.trim() === deriveInternalToken(env.ENCRYPTION_KEY, 'domain-check').slice(0, 32)) {
      return 'works';
    }
    // Cloudflare's own answers when a tunnel has no connection to this computer.
    return answer.status === 530 || (answer.status >= 502 && answer.status <= 504) ? 'tunnel-down' : 'elsewhere';
  } catch (error) {
    const code = String((error as { code?: unknown }).code ?? '');
    return /CERT|SSL|TLS|ALTNAME|SELF_SIGNED/.test(code) ? 'no-certificate' : 'no-answer';
  }
}
