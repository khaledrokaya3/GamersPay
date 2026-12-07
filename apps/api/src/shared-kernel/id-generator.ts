import { randomUUID } from 'node:crypto';

export abstract class IdGenerator {
  abstract uuid(): string;
}

export class CryptoIdGenerator extends IdGenerator {
  override uuid(): string {
    return randomUUID();
  }
}
