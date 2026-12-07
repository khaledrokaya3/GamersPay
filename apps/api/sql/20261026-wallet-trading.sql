/*
  MoneyTracker Migration: Wallet-funded Trading and Cash Profit Accounting
  Version: 20261026-wallet-trading
  Target Schema Version: 3
*/

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
SET XACT_ABORT ON;

BEGIN TRY
BEGIN TRANSACTION;

/* 1. Preflight sanity checks */

-- Ensure no duplicate active linked debts per order
IF EXISTS (
  SELECT order_id, COUNT(*)
  FROM dbo.debts
  WHERE order_id IS NOT NULL
    AND status IN (N'Open', N'PartiallyPaid')
    AND archived_at IS NULL
  GROUP BY order_id
  HAVING COUNT(*) > 1
)
BEGIN
  ;THROW 50001, N'Preflight check failed: duplicate active linked debts found for one or more orders.', 1;
END;

-- Validate ownership before releasing history or replacing uniqueness constraints.
-- Dynamic SQL also permits safe reapplication after released_at has been added.
DECLARE @activeLinkFilter nvarchar(100) = CASE WHEN COL_LENGTH(N'dbo.order_line_pins', N'released_at') IS NULL
  THEN N'' ELSE N' AND olp.released_at IS NULL' END;
DECLARE @pinPreflight nvarchar(max) = N'
IF EXISTS (
  SELECT olp.pin_id FROM dbo.order_line_pins olp
  JOIN dbo.order_lines ol ON ol.id = olp.order_line_id
  JOIN dbo.orders o ON o.id = ol.order_id
  WHERE olp.returned_at IS NULL AND o.status NOT IN (N''Cancelled'', N''Returned'')' + @activeLinkFilter + N'
  GROUP BY olp.pin_id HAVING COUNT(*) > 1
) THROW 50002, N''Preflight failed: conflicting active pin ownership.'', 1;
IF EXISTS (
  SELECT 1 FROM dbo.order_line_pins olp
  JOIN dbo.order_lines ol ON ol.id = olp.order_line_id
  JOIN dbo.orders o ON o.id = ol.order_id
  JOIN dbo.pins p ON p.id = olp.pin_id
  WHERE olp.returned_at IS NULL AND o.status NOT IN (N''Cancelled'', N''Returned'')' + @activeLinkFilter + N'
    AND (p.status <> N''Sold'' OR p.sold_order_id IS NULL OR p.sold_order_id <> o.id)
) THROW 50003, N''Preflight failed: pin status and active order ownership disagree.'', 1;';
EXEC sys.sp_executesql @pinPreflight;

/* 2. New table: bookkeeping_state */
IF OBJECT_ID(N'dbo.bookkeeping_state', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.bookkeeping_state (
    singleton_key nvarchar(40) NOT NULL CONSTRAINT PK_bookkeeping_state PRIMARY KEY DEFAULT N'singleton',
    schema_version int NOT NULL,
    cutover_at datetime2(7) NOT NULL,
    initialized_at datetime2(7) NULL,
    CONSTRAINT UQ_bookkeeping_state_singleton UNIQUE (singleton_key)
  );
END;

IF NOT EXISTS (SELECT 1 FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton')
BEGIN
  INSERT INTO dbo.bookkeeping_state (singleton_key, schema_version, cutover_at, initialized_at)
  VALUES (N'singleton', 3, SYSUTCDATETIME(), NULL);
END;

/* 3. New table: wallets */
IF OBJECT_ID(N'dbo.wallets', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.wallets (
    asset nvarchar(16) NOT NULL CONSTRAINT PK_wallets PRIMARY KEY,
    balance decimal(18,4) NOT NULL CONSTRAINT DF_wallets_balance DEFAULT 0,
    usd_per_unit decimal(28,12) NULL,
    version int NOT NULL CONSTRAINT DF_wallets_version DEFAULT 1,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT CK_wallets_asset CHECK (asset IN (N'HUAWEI', N'CNY', N'EGP')),
    CONSTRAINT CK_wallets_balance CHECK (balance >= 0),
    CONSTRAINT CK_wallets_usd_per_unit CHECK (usd_per_unit IS NULL OR usd_per_unit > 0)
  );
END;

IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'HUAWEI')
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'HUAWEI', 0, NULL, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'CNY')
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'CNY', 0, NULL, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'EGP')
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'EGP', 0, NULL, 1, SYSUTCDATETIME());

/* 4. New table: exchange_settings */
IF OBJECT_ID(N'dbo.exchange_settings', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.exchange_settings (
    singleton_key nvarchar(40) NOT NULL CONSTRAINT PK_exchange_settings PRIMARY KEY DEFAULT N'singleton',
    egp_per_usd decimal(28,12) NULL,
    version int NOT NULL CONSTRAINT DF_exchange_settings_version DEFAULT 1,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT UQ_exchange_settings_singleton UNIQUE (singleton_key),
    CONSTRAINT CK_exchange_settings_rate CHECK (egp_per_usd IS NULL OR egp_per_usd > 0)
  );
END;

IF NOT EXISTS (SELECT 1 FROM dbo.exchange_settings WHERE singleton_key = N'singleton')
BEGIN
  INSERT INTO dbo.exchange_settings (singleton_key, egp_per_usd, version, updated_at)
  VALUES (N'singleton', NULL, 1, SYSUTCDATETIME());
END;

/* 5. New table: financial_operations */
IF OBJECT_ID(N'dbo.financial_operations', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.financial_operations (
    id nvarchar(64) NOT NULL CONSTRAINT PK_financial_operations PRIMARY KEY,
    kind nvarchar(64) NOT NULL,
    request_hash nvarchar(64) NOT NULL,
    result_json nvarchar(max) NULL,
    created_at datetime2(7) NOT NULL
  );
END;

/* 6. Modify existing tables: subcategories, products */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.subcategories') AND name = N'fulfillment_kind')
BEGIN
  ALTER TABLE dbo.subcategories ADD fulfillment_kind nvarchar(20) NOT NULL CONSTRAINT DF_subcategories_fulfillment_kind DEFAULT N'Cards';
  EXEC sys.sp_executesql N'ALTER TABLE dbo.subcategories ADD CONSTRAINT CK_subcategories_fulfillment_kind CHECK (fulfillment_kind IN (N''Cards'', N''TopUp''));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.subcategories') AND name = N'purchase_asset')
BEGIN
  ALTER TABLE dbo.subcategories ADD purchase_asset nvarchar(16) NOT NULL CONSTRAINT DF_subcategories_purchase_asset DEFAULT N'USD';
  EXEC sys.sp_executesql N'ALTER TABLE dbo.subcategories ADD CONSTRAINT CK_subcategories_purchase_asset CHECK (purchase_asset IN (N''USD'', N''HUAWEI'', N''CNY''));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.products') AND name = N'purchase_price')
BEGIN
  ALTER TABLE dbo.products ADD purchase_price decimal(18,4) NULL;
  EXEC sys.sp_executesql N'ALTER TABLE dbo.products ADD CONSTRAINT CK_products_purchase_price CHECK (purchase_price IS NULL OR purchase_price >= 0);';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.products') AND name = N'pricing_version')
BEGIN
  ALTER TABLE dbo.products ADD pricing_version int NOT NULL CONSTRAINT DF_products_pricing_version DEFAULT 1;
END;

/* 7. Modify existing table: orders */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.orders') AND name = N'sale_currency')
BEGIN
  ALTER TABLE dbo.orders ADD sale_currency nvarchar(8) NOT NULL CONSTRAINT DF_orders_sale_currency DEFAULT N'USD';
  EXEC sys.sp_executesql N'ALTER TABLE dbo.orders ADD CONSTRAINT CK_orders_sale_currency CHECK (sale_currency IN (N''USD'', N''EGP''));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.orders') AND name = N'accounting_version')
BEGIN
  ALTER TABLE dbo.orders ADD accounting_version int NOT NULL CONSTRAINT DF_orders_accounting_version DEFAULT 1;
  EXEC sys.sp_executesql N'ALTER TABLE dbo.orders ADD CONSTRAINT CK_orders_accounting_version CHECK (accounting_version IN (1, 2));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.orders') AND name = N'selling_rate_snapshot')
BEGIN
  ALTER TABLE dbo.orders ADD selling_rate_snapshot decimal(28,12) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.orders') AND name = N'usd_list_total')
BEGIN
  ALTER TABLE dbo.orders ADD usd_list_total decimal(18,4) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.orders') AND name = N'cost_usd_snapshot')
BEGIN
  ALTER TABLE dbo.orders ADD cost_usd_snapshot decimal(18,4) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.orders') AND name = N'cancel_operation_id')
BEGIN
  ALTER TABLE dbo.orders ADD cancel_operation_id nvarchar(64) NULL;
END;

/* 8. Modify existing table: order_lines */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'purchase_asset_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD purchase_asset_snapshot nvarchar(16) NOT NULL CONSTRAINT DF_order_lines_purchase_asset DEFAULT N'USD';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'native_unit_cost_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD native_unit_cost_snapshot decimal(18,4) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'native_units_total')
BEGIN
  ALTER TABLE dbo.order_lines ADD native_units_total decimal(18,4) NOT NULL CONSTRAINT DF_order_lines_native_units_total DEFAULT 0;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'usd_per_unit_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD usd_per_unit_snapshot decimal(28,12) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'line_cost_usd_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD line_cost_usd_snapshot decimal(18,4) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'sell_unit_usd_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD sell_unit_usd_snapshot decimal(18,4) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'sell_total_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD sell_total_snapshot decimal(18,4) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'game_name_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD game_name_snapshot nvarchar(200) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'subcategory_name_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD subcategory_name_snapshot nvarchar(200) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'product_name_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD product_name_snapshot nvarchar(200) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_lines') AND name = N'fulfillment_kind_snapshot')
BEGIN
  ALTER TABLE dbo.order_lines ADD fulfillment_kind_snapshot nvarchar(20) NOT NULL CONSTRAINT DF_order_lines_fulfillment_kind DEFAULT N'Cards';
END;

-- Update source constraint to include TopUp
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_order_lines_source')
BEGIN
  ALTER TABLE dbo.order_lines DROP CONSTRAINT CK_order_lines_source;
  ALTER TABLE dbo.order_lines ADD CONSTRAINT CK_order_lines_source CHECK (source IN (N'Stock', N'External', N'TopUp'));
END;

/* 9. Modify order_line_pins: replace UQ_order_line_pins_pin with filtered index and add released_at */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_line_pins') AND name = N'released_at')
BEGIN
  ALTER TABLE dbo.order_line_pins ADD released_at datetime2(7) NULL;
END;

-- Release historical returned/cancelled links
EXEC sys.sp_executesql N'UPDATE olp
SET released_at = SYSUTCDATETIME()
FROM dbo.order_line_pins olp
INNER JOIN dbo.order_lines ol ON olp.order_line_id = ol.id
INNER JOIN dbo.orders o ON ol.order_id = o.id
WHERE olp.released_at IS NULL
  AND (olp.returned_at IS NOT NULL OR o.status IN (N''Cancelled'', N''Returned''));';

IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UQ_order_line_pins_pin' AND object_id = OBJECT_ID(N'dbo.order_line_pins'))
BEGIN
  ALTER TABLE dbo.order_line_pins DROP CONSTRAINT UQ_order_line_pins_pin;
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_order_line_pins_active' AND object_id = OBJECT_ID(N'dbo.order_line_pins'))
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_order_line_pins_active ON dbo.order_line_pins(pin_id) WHERE released_at IS NULL;';
END;

/* 10. Modify order_payments */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_payments') AND name = N'currency')
BEGIN
  ALTER TABLE dbo.order_payments ADD currency nvarchar(8) NOT NULL CONSTRAINT DF_order_payments_currency DEFAULT N'USD';
  EXEC sys.sp_executesql N'ALTER TABLE dbo.order_payments ADD CONSTRAINT CK_order_payments_currency CHECK (currency IN (N''USD'', N''EGP''));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.order_payments') AND name = N'operation_id')
BEGIN
  ALTER TABLE dbo.order_payments ADD operation_id nvarchar(64) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_order_payments_operation' AND object_id = OBJECT_ID(N'dbo.order_payments'))
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_order_payments_operation ON dbo.order_payments(operation_id) WHERE operation_id IS NOT NULL;';
END;

/* 11. Modify debts and debt_payments */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.debts') AND name = N'currency')
BEGIN
  ALTER TABLE dbo.debts ADD currency nvarchar(8) NOT NULL CONSTRAINT DF_debts_currency DEFAULT N'USD';
  EXEC sys.sp_executesql N'ALTER TABLE dbo.debts ADD CONSTRAINT CK_debts_currency CHECK (currency IN (N''USD'', N''CNY'', N''EGP''));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.debts') AND name = N'cancelled_at')
BEGIN
  ALTER TABLE dbo.debts ADD cancelled_at datetime2(7) NULL;
END;

IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_debts_status')
BEGIN
  ALTER TABLE dbo.debts DROP CONSTRAINT CK_debts_status;
  ALTER TABLE dbo.debts ADD CONSTRAINT CK_debts_status CHECK (
    status IN (N'Open', N'PartiallyPaid', N'Settled', N'WrittenOff', N'Cancelled')
  );
END;

IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_debts_active_order' AND object_id = OBJECT_ID(N'dbo.debts'))
  DROP INDEX UX_debts_active_order ON dbo.debts;
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_debts_active_order ON dbo.debts(order_id)
    WHERE order_id IS NOT NULL AND status IN (N''Open'', N''PartiallyPaid'') AND cancelled_at IS NULL AND archived_at IS NULL;';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.debt_payments') AND name = N'order_payment_id')
BEGIN
  ALTER TABLE dbo.debt_payments ADD order_payment_id uniqueidentifier NULL;
  EXEC sys.sp_executesql N'ALTER TABLE dbo.debt_payments ADD CONSTRAINT FK_debt_payments_order_payments
    FOREIGN KEY (order_payment_id) REFERENCES dbo.order_payments(id);';
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_debt_payments_order_payment' AND object_id = OBJECT_ID(N'dbo.debt_payments'))
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_debt_payments_order_payment ON dbo.debt_payments(order_payment_id)
    WHERE order_payment_id IS NOT NULL;';
END;

/* 12. Modify transactions */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'currency')
BEGIN
  ALTER TABLE dbo.transactions ADD currency nvarchar(8) NOT NULL CONSTRAINT DF_transactions_currency DEFAULT N'USD';
  EXEC sys.sp_executesql N'ALTER TABLE dbo.transactions ADD CONSTRAINT CK_transactions_currency CHECK (currency IN (N''USD'', N''CNY'', N''EGP''));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'source_kind')
BEGIN
  ALTER TABLE dbo.transactions ADD source_kind nvarchar(40) NOT NULL CONSTRAINT DF_transactions_source_kind DEFAULT N'Manual';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'source_id')
BEGIN
  ALTER TABLE dbo.transactions ADD source_id uniqueidentifier NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'operation_id')
BEGIN
  ALTER TABLE dbo.transactions ADD operation_id nvarchar(64) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'effect_key')
BEGIN
  ALTER TABLE dbo.transactions ADD effect_key nvarchar(64) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'reversal_of')
BEGIN
  ALTER TABLE dbo.transactions ADD reversal_of uniqueidentifier NULL;
  EXEC sys.sp_executesql N'ALTER TABLE dbo.transactions ADD CONSTRAINT FK_transactions_reversal
    FOREIGN KEY (reversal_of) REFERENCES dbo.transactions(id);';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'accounting_version')
BEGIN
  ALTER TABLE dbo.transactions ADD accounting_version int NOT NULL CONSTRAINT DF_transactions_accounting_version DEFAULT 1;
  EXEC sys.sp_executesql N'ALTER TABLE dbo.transactions ADD CONSTRAINT CK_transactions_accounting_version CHECK (accounting_version IN (1, 2));';
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'profit_eligible')
BEGIN
  ALTER TABLE dbo.transactions ADD profit_eligible bit NOT NULL CONSTRAINT DF_transactions_profit_eligible DEFAULT 1;
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_transactions_op_effect' AND object_id = OBJECT_ID(N'dbo.transactions'))
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_transactions_op_effect ON dbo.transactions(operation_id, effect_key)
    WHERE operation_id IS NOT NULL AND effect_key IS NOT NULL;';
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_transactions_reversal_of' AND object_id = OBJECT_ID(N'dbo.transactions'))
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_transactions_reversal_of ON dbo.transactions(reversal_of)
    WHERE reversal_of IS NOT NULL;';
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_transactions_source' AND object_id = OBJECT_ID(N'dbo.transactions'))
BEGIN
  EXEC sys.sp_executesql N'CREATE INDEX IX_transactions_source ON dbo.transactions(source_kind, source_id);';
END;

/* 13. Modify purchase_batches */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.purchase_batches') AND name = N'operation_id')
BEGIN
  ALTER TABLE dbo.purchase_batches ADD operation_id nvarchar(64) NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.purchase_batches') AND name = N'transaction_id')
BEGIN
  ALTER TABLE dbo.purchase_batches ADD transaction_id uniqueidentifier NULL;
  EXEC sys.sp_executesql N'ALTER TABLE dbo.purchase_batches ADD CONSTRAINT FK_purchase_batches_transactions
    FOREIGN KEY (transaction_id) REFERENCES dbo.transactions(id);';
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_purchase_batches_operation' AND object_id = OBJECT_ID(N'dbo.purchase_batches'))
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_purchase_batches_operation ON dbo.purchase_batches(operation_id)
    WHERE operation_id IS NOT NULL;';
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_purchase_batches_transaction' AND object_id = OBJECT_ID(N'dbo.purchase_batches'))
BEGIN
  EXEC sys.sp_executesql N'CREATE UNIQUE INDEX UX_purchase_batches_transaction ON dbo.purchase_batches(transaction_id)
    WHERE transaction_id IS NOT NULL;';
END;

/* 14. New table: wallet_entries */
IF OBJECT_ID(N'dbo.wallet_entries', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.wallet_entries (
    id uniqueidentifier NOT NULL CONSTRAINT PK_wallet_entries PRIMARY KEY,
    operation_id nvarchar(64) NOT NULL,
    effect_key nvarchar(64) NOT NULL,
    asset nvarchar(16) NOT NULL,
    units decimal(18,4) NOT NULL,
    kind nvarchar(40) NOT NULL,
    order_id uniqueidentifier NULL,
    order_line_id uniqueidentifier NULL,
    payment_id uniqueidentifier NULL,
    allocation_id uniqueidentifier NULL,
    reversal_of uniqueidentifier NULL,
    rate_snapshot decimal(28,12) NULL,
    income_eligible bit NOT NULL CONSTRAINT DF_wallet_entries_income_eligible DEFAULT 0,
    created_at datetime2(7) NOT NULL,
    CONSTRAINT FK_wallet_entries_orders FOREIGN KEY (order_id) REFERENCES dbo.orders(id),
    CONSTRAINT FK_wallet_entries_lines FOREIGN KEY (order_line_id) REFERENCES dbo.order_lines(id),
    CONSTRAINT FK_wallet_entries_payments FOREIGN KEY (payment_id) REFERENCES dbo.order_payments(id),
    CONSTRAINT FK_wallet_entries_reversal FOREIGN KEY (reversal_of) REFERENCES dbo.wallet_entries(id),
    CONSTRAINT UQ_wallet_entries_op_effect UNIQUE (operation_id, effect_key),
    CONSTRAINT CK_wallet_entries_asset CHECK (asset IN (N'HUAWEI', N'CNY', N'EGP'))
  );
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_wallet_entries_reversal_of' AND object_id = OBJECT_ID(N'dbo.wallet_entries'))
BEGIN
  CREATE UNIQUE INDEX UX_wallet_entries_reversal_of ON dbo.wallet_entries(reversal_of)
    WHERE reversal_of IS NOT NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_wallet_entries_asset_created' AND object_id = OBJECT_ID(N'dbo.wallet_entries'))
BEGIN
  CREATE INDEX IX_wallet_entries_asset_created ON dbo.wallet_entries(asset, created_at DESC, id DESC);
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_wallet_entries_order' AND object_id = OBJECT_ID(N'dbo.wallet_entries'))
BEGIN
  CREATE INDEX IX_wallet_entries_order ON dbo.wallet_entries(order_id);
END;

/* 15. New table: egp_allocations */
IF OBJECT_ID(N'dbo.egp_allocations', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.egp_allocations (
    id uniqueidentifier NOT NULL CONSTRAINT PK_egp_allocations PRIMARY KEY,
    debit_entry_id uniqueidentifier NOT NULL,
    receipt_entry_id uniqueidentifier NOT NULL,
    egp_amount decimal(18,4) NOT NULL,
    usd_amount decimal(18,4) NOT NULL,
    reversal_of uniqueidentifier NULL,
    operation_id nvarchar(64) NOT NULL,
    created_at datetime2(7) NOT NULL,
    CONSTRAINT FK_egp_allocations_debit FOREIGN KEY (debit_entry_id) REFERENCES dbo.wallet_entries(id),
    CONSTRAINT FK_egp_allocations_receipt FOREIGN KEY (receipt_entry_id) REFERENCES dbo.wallet_entries(id),
    CONSTRAINT FK_egp_allocations_reversal FOREIGN KEY (reversal_of) REFERENCES dbo.egp_allocations(id),
    CONSTRAINT CK_egp_allocations_egp CHECK (egp_amount > 0),
    CONSTRAINT CK_egp_allocations_usd CHECK (usd_amount >= 0)
  );
END;

-- Zero-dollar portions are valid when a tiny conversion is split over receipts.
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_egp_allocations_usd' AND parent_object_id = OBJECT_ID(N'dbo.egp_allocations'))
  ALTER TABLE dbo.egp_allocations DROP CONSTRAINT CK_egp_allocations_usd;
ALTER TABLE dbo.egp_allocations ADD CONSTRAINT CK_egp_allocations_usd CHECK (usd_amount >= 0);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_egp_allocations_reversal_of' AND object_id = OBJECT_ID(N'dbo.egp_allocations'))
BEGIN
  CREATE UNIQUE INDEX UX_egp_allocations_reversal_of ON dbo.egp_allocations(reversal_of)
    WHERE reversal_of IS NOT NULL;
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_egp_allocations_receipt' AND object_id = OBJECT_ID(N'dbo.egp_allocations'))
BEGIN
  CREATE INDEX IX_egp_allocations_receipt ON dbo.egp_allocations(receipt_entry_id);
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_egp_allocations_debit' AND object_id = OBJECT_ID(N'dbo.egp_allocations'))
BEGIN
  CREATE INDEX IX_egp_allocations_debit ON dbo.egp_allocations(debit_entry_id);
END;

/* 16. New table: game_images */
IF OBJECT_ID(N'dbo.game_images', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.game_images (
    game_id uniqueidentifier NOT NULL CONSTRAINT PK_game_images PRIMARY KEY,
    mime_type nvarchar(32) NOT NULL,
    data_base64 nvarchar(max) NOT NULL,
    size_bytes int NOT NULL,
    version int NOT NULL CONSTRAINT DF_game_images_version DEFAULT 1,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT FK_game_images_games FOREIGN KEY (game_id) REFERENCES dbo.games(id),
    CONSTRAINT CK_game_images_mime CHECK (mime_type IN (N'image/jpeg', N'image/png', N'image/webp')),
    CONSTRAINT CK_game_images_size CHECK (size_bytes > 0 AND size_bytes <= 2000000)
  );
END;

/* 17. Seed default financial categories for wallet trading */
IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.wallet.huawei')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.wallet.huawei', N'expense', N'smartphone', N'#c4382a', N'Huawei Points Procurement', N'شراء نقاط هواوي', 101);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.wallet.cny')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.wallet.cny', N'expense', N'coins', N'#d49017', N'Chinese Yuan Procurement', N'شراء يوان صيني', 102);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.stock')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.stock', N'expense', N'credit-card', N'#2f80ed', N'Cards Stock Procurement', N'شراء بطاقات للمخزن', 103);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.order.purchase')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.order.purchase', N'expense', N'shopping-bag', N'#9b51e0', N'Direct Order Purchase', N'شراء طلب مباشر', 104);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'income.order')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'income.order', N'income', N'banknote', N'#0f7a5a', N'Trading Sales Receipts', N'مقبوضات مبيعات التجارة', 101);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'income.exchange')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'income.exchange', N'income', N'arrow-left-right', N'#219653', N'EGP Exchange Conversion', N'تحويل عملة مصري', 102);

COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;

