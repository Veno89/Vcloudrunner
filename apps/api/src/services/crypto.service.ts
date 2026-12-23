import { openText, sealText } from '@vcloudrunner/shared-types/sealed';

import { env } from '../config/env.js';

export class CryptoService {
  encrypt(plainText: string): string {
    return sealText(env.ENCRYPTION_KEY, plainText);
  }

  decrypt(cipherText: string): string {
    return openText(env.ENCRYPTION_KEY, cipherText);
  }
}
