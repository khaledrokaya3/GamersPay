import type { AuditMetadata } from '../../../shared';
import type { LockoutSnapshot } from './lockout.policy';

export interface OwnerRecord {
  id: string;
  passwordHash: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface AuditWrite {
  action: string;
  userId: string | null;
  ipAddress: string | null;
  metadata?: AuditMetadata;
}

export interface RequestMeta {
  ipAddress: string;
  userAgent: string | null;
}

export abstract class AuthRepository {
  abstract findOwner(): Promise<OwnerRecord | null>;
  abstract getLockout(scope: string): Promise<LockoutSnapshot>;
  abstract createOwnerAndSession(input: {
    passwordHash: string;
    sessionId: string;
    now: Date;
    expiresAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
    audit: AuditWrite;
  }): Promise<{ userId: string }>;
  abstract recordFailedLogin(input: {
    scopes: string[];
    now: Date;
    audit: AuditWrite;
  }): Promise<void>;
  abstract recordSuccessfulLogin(input: {
    userId: string;
    scopesToReset: string[];
    sessionId: string;
    now: Date;
    expiresAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
    audit: AuditWrite;
  }): Promise<void>;
  abstract findSession(sessionId: string): Promise<SessionRecord | null>;
  abstract revokeSession(input: { sessionId: string; now: Date; audit: AuditWrite }): Promise<void>;
  abstract changePassword(input: {
    userId: string;
    passwordHash: string;
    scopesToReset: string[];
    now: Date;
    audit: AuditWrite;
  }): Promise<void>;
}
