import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';

/** Compatible with the bot's existing gearupCrypto format; server use only. */
export class BotPinCipher {
  private readonly key: Buffer;
  constructor(raw: string) {
    if (raw.length < 16)
      throw new DomainError(ErrorCode.CONFLICT, 'Bot PIN key is not configured', 409);
    this.key = createHash('sha256').update(raw).digest();
  }
  hash(code: string): string {
    return createHmac('sha256', this.key).update(code.trim()).digest('hex');
  }
  encrypt(code: string): string {
    const plain = code.trim();
    if (!plain || plain.length > 512)
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid bot card', 400);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64')).join(':');
  }
  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 3) throw new Error('Invalid bot card ciphertext');
    const [iv, tag, data] = parts.map((part) => Buffer.from(part, 'base64'));
    const cipher = createDecipheriv('aes-256-gcm', this.key, iv!);
    cipher.setAuthTag(tag!);
    return Buffer.concat([cipher.update(data!), cipher.final()]).toString('utf8');
  }
}
