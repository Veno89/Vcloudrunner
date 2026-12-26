import 'server-only';

import { revalidatePath } from 'next/cache';

import { HostingApiError } from './hosting-api';

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string };

/** Runs the work of a server action, and turns a problem into an answer that a person can read. */
export async function runAction<T>(work: () => Promise<T>, changedPath = '/'): Promise<ActionResult<T>> {
  try {
    const data = await work();
    revalidatePath(changedPath, 'layout');
    return { ok: true, data };
  } catch (error) {
    return error instanceof HostingApiError
      ? { ok: false, code: error.code, message: error.message }
      : { ok: false, code: 'UNEXPECTED', message: 'Something unexpected happened. Try again.' };
  }
}
