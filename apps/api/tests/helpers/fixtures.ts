import { randomUUID } from 'node:crypto';
import type { Database } from '../../src/db/database.js';
import { cleanDatabase } from './database.js';
import { PinCipher } from '../../src/modules/inventory/infrastructure/pin-cipher.js';
import { EnvService } from '../../src/config/env.service.js';

export interface CommerceFixture {
  gameId: string;
  cardSubcategoryId: string;
  huaweiSubcategoryId: string;
  cardProductId: string;
  huaweiProductId: string;
  customerId: string;
  vendorId: string;
  pinCipher: PinCipher;
  clean: () => Promise<void>;
}

export function createTestPinCipher(): PinCipher {
  const dummyEnv = {
    config: {
      pinEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      pinHmacKey: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    },
  } as unknown as EnvService;
  return new PinCipher(dummyEnv);
}

export async function seedCommerceFixture(db: Database): Promise<CommerceFixture> {
  const now = new Date();
  const gameId = randomUUID();
  const cardSubcategoryId = randomUUID();
  const huaweiSubcategoryId = randomUUID();
  const cardProductId = randomUUID();
  const huaweiProductId = randomUUID();
  const customerId = randomUUID();
  const vendorId = randomUUID();

  await db.exec(
    `INSERT INTO dbo.games (id, name_ar, name_en, sort_order, active, updated_at)
     VALUES (@id, @nameAr, @nameEn, 1, 1, @now)`,
    { id: gameId, nameAr: 'لعبة تجريبية', nameEn: 'Test Game', now },
  );

  await db.exec(
    `INSERT INTO dbo.subcategories (id, game_id, name_ar, name_en, fulfillment_kind, purchase_asset, sort_order, active, updated_at)
     VALUES (@id, @gameId, @nameAr, @nameEn, @kind, @asset, 1, 1, @now)`,
    {
      id: cardSubcategoryId,
      gameId,
      nameAr: 'بطاقات دولار',
      nameEn: 'Cards USD',
      kind: 'Cards',
      asset: 'USD',
      now,
    },
  );

  await db.exec(
    `INSERT INTO dbo.subcategories (id, game_id, name_ar, name_en, fulfillment_kind, purchase_asset, sort_order, active, updated_at)
     VALUES (@id, @gameId, @nameAr, @nameEn, @kind, @asset, 2, 1, @now)`,
    {
      id: huaweiSubcategoryId,
      gameId,
      nameAr: 'شحن هواوي',
      nameEn: 'TopUp Huawei',
      kind: 'TopUp',
      asset: 'HUAWEI',
      now,
    },
  );

  await db.exec(
    `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, purchase_price, default_sell_price, pricing_version, sort_order, active, updated_at)
     VALUES (@id, @subId, @nameAr, @nameEn, @cost, @sell, 1, 1, 1, @now)`,
    {
      id: cardProductId,
      subId: cardSubcategoryId,
      nameAr: 'بطاقة 5 دولار',
      nameEn: 'Card 5 USD',
      cost: '4.0000',
      sell: '5.0000',
      now,
    },
  );

  await db.exec(
    `INSERT INTO dbo.products (id, subcategory_id, name_ar, name_en, purchase_price, default_sell_price, pricing_version, sort_order, active, updated_at)
     VALUES (@id, @subId, @nameAr, @nameEn, @cost, @sell, 1, 2, 1, @now)`,
    {
      id: huaweiProductId,
      subId: huaweiSubcategoryId,
      nameAr: 'شحن 200 نقطة',
      nameEn: 'TopUp 200 Points',
      cost: '200.0000',
      sell: '5.0000',
      now,
    },
  );

  await db.exec(
    `INSERT INTO dbo.contacts (id, type, name, phone, notes, updated_at)
     VALUES (@id, 'Customer', @name, '01000000000', NULL, @now)`,
    { id: customerId, name: 'Test Customer', now },
  );

  await db.exec(
    `INSERT INTO dbo.contacts (id, type, name, phone, notes, updated_at)
     VALUES (@id, 'Vendor', @name, '01111111111', NULL, @now)`,
    { id: vendorId, name: 'Test Vendor', now },
  );

  const pinCipher = createTestPinCipher();

  return {
    gameId,
    cardSubcategoryId,
    huaweiSubcategoryId,
    cardProductId,
    huaweiProductId,
    customerId,
    vendorId,
    pinCipher,
    clean: async () => {
      await cleanDatabase(db);
    },
  };
}
