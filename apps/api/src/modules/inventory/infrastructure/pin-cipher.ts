import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { EnvService } from '../../../config/env.service';

export class PinCipher {
  private readonly key: Buffer;
  private readonly hmacKey: Buffer;
  readonly keyVersion = 1;

  constructor(env: EnvService) {
    this.key = Buffer.from(env.config.pinEncryptionKey, 'hex');
    this.hmacKey = Buffer.from(env.config.pinHmacKey, 'hex');
  }

  hash(normalized: string): string {
    return createHmac('sha256', this.hmacKey).update(normalized).digest('hex');
  }

  encrypt(plain: string): { cipher: string; iv: string; keyVersion: number } {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const packed = Buffer.concat([encrypted, cipher.getAuthTag()]);
    return {
      cipher: packed.toString('base64'),
      iv: iv.toString('base64'),
      keyVersion: this.keyVersion,
    };
  }

  decrypt(cipherText: string, ivText: string): string {
    const packed = Buffer.from(cipherText, 'base64');
    const iv = Buffer.from(ivText, 'base64');
    const tag = packed.subarray(packed.length - 16);
    const encrypted = packed.subarray(0, packed.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
}
