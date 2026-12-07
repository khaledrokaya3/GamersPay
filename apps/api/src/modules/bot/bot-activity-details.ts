import type { Database } from '../../db/database.js';

export type BotActivityDetails = {
  telegramId: string | null;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  language: string | null;
  botUserId: string | null;
  packageName: string | null;
  unitPrice: string | null;
  depositMethod: string | null;
  sourceStatus: string | null;
  sourceCreatedAt: string | null;
};

function text(value: unknown, limit: number): string | null {
  return typeof value === 'string' && value.trim() && value.length <= limit
    ? value.trim().replace(/\p{Cc}/gu, '') || null
    : null;
}

function identifier(value: unknown): string | null {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && /^\d{1,40}$/.test(id) ? id : null;
}

/** Deliberately projects known display fields; private payloads are never returned or saved. */
export function botActivityDetails(value: unknown): BotActivityDetails {
  let parsed: unknown = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = null;
    }
  }
  const row =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const username = text(row.username, 33)?.replace(/^@/, '') ?? null;
  const rawPrice =
    typeof row.unitPrice === 'number' && Number.isFinite(row.unitPrice)
      ? String(row.unitPrice)
      : row.unitPrice;
  const rawDate = row.sourceCreatedAt;
  const date =
    rawDate instanceof Date
      ? rawDate
      : typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(rawDate)
        ? new Date(rawDate)
        : null;
  return {
    telegramId: identifier(row.telegramId),
    username: username && /^[a-zA-Z0-9_]{1,32}$/.test(username) ? username : null,
    firstName: text(row.firstName, 100),
    lastName: text(row.lastName, 100),
    language: text(row.language, 20),
    botUserId: identifier(row.botUserId),
    packageName: text(row.packageName, 200),
    unitPrice:
      typeof rawPrice === 'string' && /^\d{1,14}(?:\.\d{1,4})?$/.test(rawPrice) ? rawPrice : null,
    depositMethod: text(row.depositMethod, 64),
    sourceStatus: text(row.sourceStatus, 32),
    sourceCreatedAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null,
  };
}

type Column = { tableName: string; columnName: string };
const capabilities = new WeakMap<Database, Promise<Set<string>>>();

function sourceColumns(bot: Database): Promise<Set<string>> {
  let pending = capabilities.get(bot);
  if (!pending) {
    pending = bot
      .query<Column>(
        `SELECT OBJECT_NAME(object_id) AS tableName, name AS columnName FROM sys.columns
       WHERE object_id IN (OBJECT_ID(N'dbo.users'), OBJECT_ID(N'dbo.deposits'),
                           OBJECT_ID(N'dbo.gearup_purchases'), OBJECT_ID(N'dbo.gearup_packages'),
                           OBJECT_ID(N'dbo.purchase_records'), OBJECT_ID(N'dbo.packages'))`,
      )
      .then((rows) => new Set(rows.map((row) => `${row.tableName}.${row.columnName}`)));
    capabilities.set(bot, pending);
  }
  return pending;
}

/** Optional enrichment against the verified source.user_id -> users.id relationship. */
export async function readBotActivityDetails(
  bot: Database,
  kind: string,
  sourceId: string,
): Promise<BotActivityDetails> {
  if (!['DepositCredited', 'GearUpPurchased', 'LinkPurchased'].includes(kind) || !/^\d+$/.test(sourceId))
    return botActivityDetails(null);
  try {
    const columns = await sourceColumns(bot);
    const table =
      kind === 'DepositCredited'
        ? 'deposits'
        : kind === 'LinkPurchased'
          ? 'purchase_records'
          : 'gearup_purchases';
    // Links package ids live in the bot's own `packages` table — a different id
    // space from `gearup_packages`; the event kind discriminates (plan §5.3).
    const packageTable = kind === 'LinkPurchased' ? 'packages' : 'gearup_packages';
    if (!columns.has(`${table}.id`)) return botActivityDetails(null);
    const fields: string[] = [];
    const select = (owner: string, column: string, alias: string, numeric = false) => {
      const name = owner === 'customer' ? 'users' : owner === 'package' ? packageTable : table;
      if (columns.has(`${name}.${column}`))
        fields.push(
          `${numeric ? `CONVERT(varchar(40), ${owner}.${column})` : `${owner}.${column}`} AS ${alias}`,
        );
    };
    select('source', 'user_id', 'botUserId', true);
    select('source', 'created_at', 'sourceCreatedAt');
    select('source', 'status', 'sourceStatus');
    if (kind === 'DepositCredited') select('source', 'method', 'depositMethod');
    else if (columns.has(`${table}.unit_price`))
      fields.push('CONVERT(varchar(40), CAST(source.unit_price AS decimal(18,4))) AS unitPrice');
    const userJoin = columns.has(`${table}.user_id`) && columns.has('users.id');
    if (userJoin) {
      select('customer', 'telegram_id', 'telegramId', true);
      select('customer', 'username', 'username');
      select('customer', 'first_name', 'firstName');
      select('customer', 'last_name', 'lastName');
      select('customer', 'language', 'language');
    }
    const packageJoin =
      kind !== 'DepositCredited' &&
      columns.has(`${table}.package_id`) &&
      columns.has(`${packageTable}.id`);
    if (packageJoin) select('package', 'name', 'packageName');
    if (!fields.length) return botActivityDetails(null);
    const row = await bot.one<Record<string, unknown>>(
      `SELECT ${fields.join(', ')} FROM dbo.${table} source
       ${userJoin ? 'LEFT JOIN dbo.users customer ON customer.id = source.user_id' : ''}
       ${packageJoin ? `LEFT JOIN dbo.${packageTable} package ON package.id = source.package_id` : ''}
       WHERE source.id = TRY_CONVERT(bigint, @sourceId)`,
      { sourceId },
    );
    return botActivityDetails(row);
  } catch {
    // Optional details never prevent a valid ledger event or access to saved history.
    return botActivityDetails(null);
  }
}
