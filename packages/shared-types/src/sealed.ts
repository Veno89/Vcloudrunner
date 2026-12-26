import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';

function deriveKey(secret: string) {
  return createHash('sha256').update(secret).digest();
}

/** Encrypts text with the platform key. Format: `iv:tag:data`, each base64. */
export function sealText(secret: string, plainText: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, deriveKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);

  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64')).join(':');
}

export function openText(secret: string, sealed: string): string {
  const parts = sealed.split(':');
  // The data part is empty when an empty value was sealed.
  if (parts.length !== 3 || !parts[0] || !parts[1]) {
    throw new Error('INVALID_CIPHERTEXT_FORMAT');
  }

  const [iv, tag, data] = parts.map((part) => Buffer.from(part, 'base64')) as [Buffer, Buffer, Buffer];
  const decipher = createDecipheriv(ALGORITHM, deriveKey(secret), iv);
  decipher.setAuthTag(tag);

  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function sealJson(secret: string, value: unknown): string {
  return sealText(secret, JSON.stringify(value));
}

export function openJson<T>(secret: string, sealed: string): T {
  return JSON.parse(openText(secret, sealed)) as T;
}

/** Token shared by the API and the worker, derived so that it never has to be configured. */
export function deriveInternalToken(secret: string, purpose: string): string {
  return createHmac('sha256', secret).update(`vcloudrunner:${purpose}`).digest('hex');
}

/** What the browser of a visitor keeps after the right password. Another password makes it worthless. */
export function deriveAccessToken(secret: string, projectId: string, passwordHash: string): string {
  return deriveInternalToken(secret, `access:${projectId}:${passwordHash}`);
}

export function tokensMatch(expected: string, actual: string | undefined): boolean {
  if (!actual) {
    return false;
  }

  const left = createHash('sha256').update(expected).digest();
  const right = createHash('sha256').update(actual).digest();
  return timingSafeEqual(left, right);
}

/** Turns a recovery password into a key. Slow on purpose, so guessing takes very long. */
export function deriveRecoveryKey(password: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key.toString('hex'));
    });
  });
}
