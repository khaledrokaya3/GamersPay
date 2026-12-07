import Decimal from 'decimal.js';
import type { Database } from '../../db/database.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';
import { botOperation, botOperationId, withBot, type OpenBot } from './bot-database.js';

export type PackageInput = {
  name: string;
  priceUsd: string;
  priceEgp: string;
  active?: boolean;
  operationId: string;
};
export type PackageUpdate = PackageInput & { expectedVersion: number; archived?: boolean };
export type BotPackage = {
  id: number;
  name: string;
  priceUsd: string;
  priceEgp: string;
  active: boolean;
  packageVersion: number;
  available: number;
  sold: number;
  removed: number;
  stockValueUsd: string | null;
};

export class BotCatalogService {
  constructor(
    private readonly db: Database,
    private readonly openBot: OpenBot,
    private readonly mirror: (
      bot: Database,
      packageId: number,
      archived?: boolean,
    ) => Promise<unknown>,
    private readonly syncAll?: (bot: Database) => Promise<unknown>,
  ) {}

  async packages() {
    return withBot(this.openBot, async (bot) => {
      if (this.syncAll) {
        try {
          await this.syncAll(bot);
        } catch {
          // Best effort sync
        }
      }
      const rows = await bot.query<BotPackage>(
        `SELECT p.id, p.name, CONVERT(varchar(40),CAST(p.price_usd AS decimal(18,4))) AS priceUsd,
                CONVERT(varchar(40),CAST(p.price_egp AS decimal(18,4))) AS priceEgp,
                CONVERT(bit,p.active) AS active, p.package_version AS packageVersion,
                COALESCE(SUM(CASE WHEN pins.status=N'available' AND (pins.import_status=N'active' OR pins.import_status IS NULL) THEN 1 ELSE 0 END),0) AS available,
                COALESCE(SUM(CASE WHEN pins.status=N'sold' THEN 1 ELSE 0 END),0) AS sold,
                COALESCE(SUM(CASE WHEN pins.status=N'removed' THEN 1 ELSE 0 END),0) AS removed,
                CASE WHEN SUM(CASE WHEN pins.status=N'available' AND (pins.import_status=N'active' OR pins.import_status IS NULL) AND pins.acquisition_cost_usd IS NULL THEN 1 ELSE 0 END)>0
                  THEN NULL ELSE CONVERT(varchar(40),COALESCE(SUM(CASE WHEN pins.status=N'available' AND (pins.import_status=N'active' OR pins.import_status IS NULL) THEN pins.acquisition_cost_usd ELSE 0 END),0)) END AS stockValueUsd
         FROM dbo.gearup_packages p LEFT JOIN dbo.gearup_pins pins ON pins.package_id=p.id
         GROUP BY p.id,p.name,p.price_usd,p.price_egp,p.active,p.package_version ORDER BY p.id`,
      );
      const links = await this.db.query<{
        packageId: number;
        productId: string;
        archivedAt: Date | null;
      }>(
        `SELECT l.bot_package_id AS packageId,l.product_id AS productId,p.archived_at AS archivedAt
         FROM dbo.bot_product_links l JOIN dbo.products p ON p.id=l.product_id`,
      );
      const map = new Map(links.map((link) => [String(link.packageId), link]));
      return rows.map((pkg) => ({
        ...pkg,
        productId: map.get(String(pkg.id))?.productId ?? null,
        archivedAt: pkg.active ? null : (map.get(String(pkg.id))?.archivedAt ?? null),
      }));
    });
  }

  create(input: PackageInput) {
    return this.save(null, input);
  }
  update(packageId: number, input: PackageUpdate) {
    return this.save(packageId, input);
  }

  private async save(packageId: number | null, input: PackageInput | PackageUpdate) {
    const name = input.name.trim();
    const usd = new Decimal(input.priceUsd),
      egp = new Decimal(input.priceEgp);
    if (
      !name ||
      name.length > 200 ||
      [usd, egp].some(
        (p) => !p.isFinite() || p.lte(0) || p.decimalPlaces() > 4 || p.gte('100000000000000'),
      )
    )
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid package name or prices', 400);
    const archived = 'archived' in input && Boolean(input.archived);
    const expectedVersion = 'expectedVersion' in input ? input.expectedVersion : null;
    if (
      packageId !== null &&
      (!Number.isSafeInteger(packageId) ||
        packageId < 1 ||
        !Number.isInteger(expectedVersion) ||
        Number(expectedVersion) < 1)
    )
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Package version is required', 400);
    const operationId = botOperationId('catalog', input.operationId);
    return withBot(this.openBot, async (bot) => {
      const result = await botOperation(
        bot,
        operationId,
        packageId === null ? 'package_create' : 'package_update',
        { packageId, ...input },
        async (tx) => {
          let id = packageId;
          let version = 1;
          let active = input.active ?? true;
          if (archived) active = false;
          if (id === null) {
            const row = await tx.one<{ id: number }>(
              `INSERT INTO dbo.gearup_packages (name,price_usd,price_egp,active,created_at,updated_at)
             OUTPUT inserted.id VALUES (@name,@priceUsd,@priceEgp,@active,SYSUTCDATETIME(),SYSUTCDATETIME())`,
              { name, priceUsd: usd.toFixed(4), priceEgp: egp.toFixed(4), active },
            );
            if (!row) throw new Error('Bot package was not created');
            id = row.id;
          } else {
            const current = await tx.one<{ packageVersion: number; active: boolean }>(
              `SELECT package_version AS packageVersion,active FROM dbo.gearup_packages WITH (UPDLOCK,HOLDLOCK) WHERE id=@packageId`,
              { packageId: id },
            );
            if (!current) throw new DomainError(ErrorCode.NOT_FOUND, 'Package not found', 404);
            if (current.packageVersion !== expectedVersion)
              throw new DomainError(
                ErrorCode.PRICE_CHANGED,
                'Package changed; reload before saving',
                409,
              );
            active = archived ? false : (input.active ?? Boolean(current.active));
            version = current.packageVersion + 1;
            await tx.exec(
              `UPDATE dbo.gearup_packages SET name=@name,price_usd=@priceUsd,price_egp=@priceEgp,
               active=@active,package_version=package_version+1,updated_at=SYSUTCDATETIME()
             WHERE id=@packageId AND package_version=@expectedVersion`,
              {
                packageId: id,
                name,
                priceUsd: usd.toFixed(4),
                priceEgp: egp.toFixed(4),
                active,
                expectedVersion: current.packageVersion,
              },
            );
          }
          await tx.exec(
            `INSERT INTO dbo.gearup_admin_events (operation_id,event_kind,source_id,package_id,package_name,price_usd,price_egp,created_at)
           VALUES (@operationId,@eventKind,@operationId,@packageId,@name,@priceUsd,@priceEgp,SYSUTCDATETIME())`,
            {
              operationId,
              eventKind: packageId === null ? 'PackageCreated' : 'PackageUpdated',
              packageId: id,
              name,
              priceUsd: usd.toFixed(4),
              priceEgp: egp.toFixed(4),
            },
          );
          return {
            packageId: id,
            name,
            priceUsd: usd.toFixed(4),
            priceEgp: egp.toFixed(4),
            active,
            archived,
            packageVersion: version,
          };
        },
      );
      let pendingSync = false;
      try {
        await this.mirror(bot, result.packageId, result.archived);
      } catch {
        pendingSync = true;
      }
      return { ...result, pendingSync };
    });
  }
}
