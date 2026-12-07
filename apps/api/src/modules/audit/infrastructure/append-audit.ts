import { randomUUID } from 'node:crypto';
import { sanitizeAuditMetadata, type AuditMetadata } from '../../../shared';
import type { Sql } from '../../../db/database';

export async function appendAudit(
  db: Sql,
  entry: {
    action: string;
    userId: string | null;
    ipAddress: string | null;
    metadata?: AuditMetadata;
    createdAt?: Date;
  },
): Promise<void> {
  const metadata = sanitizeAuditMetadata(entry.metadata);
  await db.exec(
    `INSERT INTO audit_logs (id, action, user_id, ip_address, metadata, created_at)
     VALUES (@id, @action, @userId, @ipAddress, @metadata, @createdAt)`,
    {
      id: randomUUID(),
      action: entry.action,
      userId: entry.userId,
      ipAddress: entry.ipAddress,
      metadata: metadata ? JSON.stringify(metadata) : null,
      createdAt: entry.createdAt ?? new Date(),
    },
  );
}
