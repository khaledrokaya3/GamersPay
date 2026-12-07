import { randomUUID } from 'node:crypto';
import { ErrorCode, parseMoney, subtractMoney, toStorageString } from '../../shared';
import type { Database } from '../../db/database';
import { DomainError } from '../../shared-kernel/domain-error';
import { orderPaymentRefundsSql } from '../orders/order-payment-balances';

const TYPES = ['Vendor', 'Customer', 'Both', 'Person'] as const;

type ContactRow = {
  id: string;
  type: string;
  name: string;
  phone: string | null;
  notes: string | null;
};

export class ContactsService {
  constructor(private readonly db: Database) {}

  async list(search?: string) {
    return this.db.query<ContactRow>(
      `SELECT id, type, name, phone, notes
       FROM contacts
       WHERE archived_at IS NULL
         AND (@search IS NULL OR name LIKE @like OR phone LIKE @like)
       ORDER BY name`,
      { search: search ?? null, like: search ? `%${search}%` : null },
    );
  }

  async create(input: {
    type: string;
    name: string;
    phone?: string | null;
    notes?: string | null;
  }) {
    this.assertType(input.type);
    const id = randomUUID();
    await this.db.exec(
      `INSERT INTO contacts (id, type, name, phone, notes, updated_at)
       VALUES (@id, @type, @name, @phone, @notes, SYSUTCDATETIME())`,
      {
        id,
        type: input.type,
        name: input.name.trim(),
        phone: input.phone?.trim() || null,
        notes: input.notes?.trim() || null,
      },
    );
    return this.must(id);
  }

  async update(
    id: string,
    input: { type?: string; name?: string; phone?: string | null; notes?: string | null },
  ) {
    const current = await this.must(id);
    if (input.type) this.assertType(input.type);
    await this.db.exec(
      `UPDATE contacts
       SET type = @type, name = @name, phone = @phone, notes = @notes, updated_at = SYSUTCDATETIME()
       WHERE id = @id`,
      {
        id,
        type: input.type ?? current.type,
        name: input.name?.trim() || current.name,
        phone: input.phone === undefined ? current.phone : input.phone?.trim() || null,
        notes: input.notes === undefined ? current.notes : input.notes?.trim() || null,
      },
    );
    return this.must(id);
  }

  async archive(id: string) {
    await this.must(id);
    await this.db.exec(
      `UPDATE contacts SET archived_at = SYSUTCDATETIME(), updated_at = SYSUTCDATETIME() WHERE id = @id`,
      { id },
    );
  }

  async detail(id: string) {
    const contact = await this.must(id);
    const bought = await this.db.one<{ count: number; total: string | null }>(
      `SELECT COUNT(*) AS count, CONVERT(varchar(40), SUM(cost_price)) AS total
       FROM pins WHERE vendor_id = @id AND removed_at IS NULL`,
      { id },
    );
    const orders = await this.db.query<{
      id: string;
      number: number;
      date: Date;
      totalSellPrice: string;
      paidAmount: string;
      status: string;
      currency: string;
    }>(
      `SELECT TOP 30 id, number, date, CONVERT(varchar(40), total_sell_price) AS totalSellPrice,
              CONVERT(varchar(40), paid_amount) AS paidAmount, status, sale_currency AS currency
       FROM orders WHERE contact_id = @id ORDER BY date DESC`,
      { id },
    );
    const debts = await this.db.query<{
      direction: string;
      principal: string;
      status: string;
      paid: string | null;
      currency: string;
    }>(
      `SELECT d.direction, CONVERT(varchar(40), d.principal) AS principal, d.status, d.currency,
              CONVERT(varchar(40), SUM(p.amount-COALESCE(r.refundAmount,0))) AS paid
       FROM debts d
       LEFT JOIN debt_payments p ON p.debt_id = d.id
       LEFT JOIN ${orderPaymentRefundsSql} r ON r.payment_id=p.order_payment_id
       WHERE d.contact_id = @id AND d.archived_at IS NULL AND d.cancelled_at IS NULL
       GROUP BY d.id, d.direction, d.principal, d.status, d.currency`,
      { id },
    );
    const soldRows = await this.db.query<{ currency: string; total: string }>(
      `SELECT sale_currency AS currency, CONVERT(varchar(40), SUM(total_sell_price - refunded_amount)) AS total
       FROM orders WHERE contact_id = @id AND status <> N'Cancelled' GROUP BY sale_currency`,
      { id },
    );
    const soldTotalsByCurrency: Record<string, string> = {
      USD: '0.0000',
      CNY: '0.0000',
      EGP: '0.0000',
    };
    const outstandingByCurrency: Record<string, string> = {
      USD: '0.0000',
      CNY: '0.0000',
      EGP: '0.0000',
    };
    for (const row of soldRows)
      soldTotalsByCurrency[row.currency] = toStorageString(parseMoney(row.total));
    for (const debt of debts) {
      if (debt.status === 'WrittenOff' || debt.status === 'Settled' || debt.status === 'Cancelled')
        continue;
      const remaining = subtractMoney(parseMoney(debt.principal), parseMoney(debt.paid ?? '0'));
      if (remaining.lte(0)) continue;
      const current = parseMoney(outstandingByCurrency[debt.currency] ?? '0');
      outstandingByCurrency[debt.currency] = toStorageString(
        debt.direction === 'Borrowed' ? current.minus(remaining) : current.plus(remaining),
      );
    }
    return {
      ...contact,
      boughtCount: bought?.count ?? 0,
      boughtTotal: bought?.total ?? '0.0000',
      boughtTotalUsd: bought?.total ?? '0.0000',
      soldTotal: soldTotalsByCurrency.USD,
      outstanding: outstandingByCurrency.USD,
      soldTotalsByCurrency,
      outstandingByCurrency,
      orders: orders.map((order) => ({ ...order, date: order.date.toISOString() })),
    };
  }

  private async must(id: string) {
    const contact = await this.db.one<ContactRow>(
      `SELECT id, type, name, phone, notes FROM contacts WHERE id = @id`,
      { id },
    );
    if (!contact) throw new DomainError(ErrorCode.NOT_FOUND, 'Not found', 404);
    return contact;
  }

  private assertType(type: string): void {
    if (!TYPES.includes(type as (typeof TYPES)[number])) {
      throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Validation failed', 400, [
        { path: 'type', code: 'invalid' },
      ]);
    }
  }
}
