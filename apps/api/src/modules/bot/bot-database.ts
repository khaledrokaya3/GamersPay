import type { Database, Sql } from '../../db/database.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import { computeRequestHash } from '../finance/financial-postings.js';

export type OpenBot = (() => Promise<Database>) | null;

export async function withBot<T>(open: OpenBot, run: (bot: Database) => Promise<T>): Promise<T> {
  if (!open) throw new DomainError(ErrorCode.CONFLICT, 'Bot database is not configured', 409);
  const bot = await open();
  try {
    return await run(bot);
  } finally {
    await bot.close();
  }
}

export async function botLock(tx: Sql): Promise<void> {
  const row = await tx.one<{ result: number }>(
    `DECLARE @result int;
     EXEC @result = sp_getapplock @Resource = N'midasbuy:gearup-admin-events',
       @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000;
     SELECT @result AS result`,
  );
  if (!row || row.result < 0)
    throw new DomainError(ErrorCode.CONFLICT, 'Bot stock is busy; retry the same operation', 409);
}

export async function botOperation<T extends object>(
  bot: Database,
  operationId: string,
  kind: string,
  payload: object,
  run: (tx: Sql) => Promise<T>,
): Promise<T> {
  const requestHash = computeRequestHash(payload);
  return bot.transaction(async (tx) => {
    await botLock(tx);
    const saved = await tx.one<{ operationKind: string; resultJson: string }>(
      `SELECT operation_kind AS operationKind, result_json AS resultJson
       FROM dbo.gearup_operation_results WITH (UPDLOCK,HOLDLOCK) WHERE operation_id = @operationId`,
      { operationId },
    );
    if (saved) {
      const result = JSON.parse(saved.resultJson) as T & { requestHash?: string };
      if (saved.operationKind !== kind || result.requestHash !== requestHash)
        throw new DomainError(
          ErrorCode.IDEMPOTENCY_CONFLICT,
          'Operation already used with a different request',
          409,
        );
      return result;
    }
    const result = { ...(await run(tx)), requestHash };
    await tx.exec(
      `INSERT INTO dbo.gearup_operation_results (operation_id, operation_kind, result_json)
       VALUES (@operationId, @kind, @resultJson)`,
      { operationId, kind, resultJson: JSON.stringify(result) },
    );
    return result;
  });
}

export function botOperationId(kind: string, id: string): string {
  const value = `mt:${kind}:${id}`;
  if (!id || value.length > 128)
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid bot operation ID', 400);
  return value;
}
