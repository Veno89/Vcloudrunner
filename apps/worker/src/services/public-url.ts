import { env } from '../config/env.js';

/** Address of an application on this computer, for example `http://shop.localhost`. */
export function buildLocalAppUrl(host: string) {
  return `http://${host}${env.APPS_PUBLIC_PORT === 80 ? '' : `:${env.APPS_PUBLIC_PORT}`}`;
}
