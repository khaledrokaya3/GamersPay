import { parseAuditMetadata } from '../../../shared';
import type { Database } from '../../../db/database';
import { AuditPage, AuditRepository } from '../domain/audit.repository';

export class PrismaAuditRepository extends AuditRepository {
  constructor(private readonly db: Database) {
    super();
  }

  override async list(
    limit: number,
    cursor: string | undefined,
    action?: string,
  ): Promise<AuditPage> {
    const decoded = cursor ? this.decode(cursor) : null;
    const rows = await this.db.query<{
      id: string;
      action: string;
      createdAt: Date;
      ipAddress: string | null;
      metadata: string | null;
    }>(
      `SELECT TOP (@take) id, action, created_at AS createdAt, ip_address AS ipAddress, metadata
       FROM audit_logs
       WHERE (@action IS NULL OR action LIKE @actionLike)
         AND (
           @cursorAt IS NULL
           OR created_at < @cursorAt
           OR (created_at = @cursorAt AND id < @cursorId)
         )
       ORDER BY created_at DESC, id DESC`,
      {
        take: limit + 1,
        action: action ?? null,
        actionLike: action ? `%${action}%` : null,
        cursorAt: decoded?.createdAt ?? null,
        cursorId: decoded?.id ?? null,
      },
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        id: row.id,
        action: row.action,
        createdAt: row.createdAt.toISOString(),
        ipAddress: row.ipAddress,
        metadata: parseAuditMetadata(row.metadata),
      })),
      nextCursor: rows.length > limit && last ? this.encode(last.createdAt, last.id) : null,
    };
  }

  private encode(createdAt: Date, id: string): string {
    return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url');
  }

  private decode(cursor: string): { createdAt: Date; id: string } {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const split = raw.lastIndexOf('|');
    return { createdAt: new Date(raw.slice(0, split)), id: raw.slice(split + 1) };
  }
}
