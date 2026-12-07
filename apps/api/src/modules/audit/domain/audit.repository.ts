export interface AuditEntryDto {
  id: string;
  action: string;
  createdAt: string;
  ipAddress: string | null;
  metadata: Record<string, string | number | boolean | null> | null;
}

export interface AuditPage {
  items: AuditEntryDto[];
  nextCursor: string | null;
}

export abstract class AuditRepository {
  abstract list(limit: number, cursor: string | undefined, action?: string): Promise<AuditPage>;
}
