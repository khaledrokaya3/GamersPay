import { argon2id, argon2Verify } from 'hash-wasm';
import { createHmac, randomBytes } from 'node:crypto';
import { EnvService } from '../../../config/env.service';
import { PasswordHasher } from '../domain/password-hasher';

export class Argon2PasswordHasher extends PasswordHasher {
  private dummyHash: string | null = null;

  constructor(private readonly env: EnvService) {
    super();
  }

  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.hash(randomBytes(32).toString('hex'));
  }

  override async hash(password: string): Promise<string> {
    return argon2id({
      password: this.pepper(password),
      salt: randomBytes(16),
      parallelism: this.env.config.argon2Parallelism,
      iterations: this.env.config.argon2TimeCost,
      memorySize: this.env.config.argon2MemoryCost,
      hashLength: 32,
      outputType: 'encoded',
    });
  }

  override async verify(hash: string | null, password: string): Promise<boolean> {
    const secret = this.pepper(password);
    if (!hash) {
      if (this.dummyHash) {
        await argon2Verify({ password: secret, hash: this.dummyHash }).catch(() => false);
      }
      return false;
    }
    try {
      return await argon2Verify({ password: secret, hash });
    } catch {
      return false;
    }
  }

  private pepper(password: string): string {
    return createHmac('sha256', this.env.config.authPepper).update(password).digest('hex');
  }
}
