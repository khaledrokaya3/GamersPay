import { ErrorCode } from '../../../shared';
import { DomainError } from '../../../shared-kernel/domain-error';
import { AuditPage, AuditRepository } from '../domain/audit.repository';

export class ListAuditUseCase {
  constructor(private readonly audit: AuditRepository) {}

  execute(limit: number, cursor: string | undefined, action?: string): Promise<AuditPage> {
    if (cursor !== undefined && !this.cursorShape(cursor)) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
        { path: 'cursor', code: 'invalid' },
      ]);
    }
    return this.audit.list(limit, cursor, action);
  }

  private cursorShape(cursor: string): boolean {
    try {
      const raw = Buffer.from(cursor, 'base64url').toString('utf8');
      const split = raw.lastIndexOf('|');
      if (split <= 0) return false;
      const createdAt = new Date(raw.slice(0, split));
      return !Number.isNaN(createdAt.getTime()) && raw.slice(split + 1).length > 0;
    } catch {
      return false;
    }
  }
}
