/* Investment Money - 4 Types Redesign */
-- MoneyTracker only. Rebuilds/creates investment tables with direct_stocks, clouds, gold_funds, equity_funds.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.investments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investments (
    id uniqueidentifier NOT NULL CONSTRAINT PK_investments PRIMARY KEY,
    name nvarchar(200) NOT NULL,
    kind nvarchar(32) NOT NULL,
    type_mode nvarchar(16) NULL,
    karat smallint NULL,
    weight_grams decimal(28,8) NULL,
    making_charge decimal(18,4) NOT NULL DEFAULT 0,
    fund_kind nvarchar(32) NULL,
    unit_price decimal(18,4) NULL,
    units_count decimal(28,8) NULL,
    management_fee_percentage decimal(12,6) NULL,
    rate_mode nvarchar(16) NOT NULL DEFAULT N'fixed',
    cost_basis_egp decimal(18,4) NOT NULL,
    earning_cap decimal(18,4) NULL,
    lifetime_earned decimal(18,4) NOT NULL DEFAULT 0,
    extra_params_json nvarchar(max) NULL,
    currency nvarchar(8) NOT NULL,
    status nvarchar(16) NOT NULL DEFAULT N'Active',
    principal decimal(18,4) NOT NULL,
    balance decimal(18,4) NOT NULL,
    pending_profit decimal(18,4) NOT NULL DEFAULT 0,
    credited_profit decimal(18,4) NOT NULL DEFAULT 0,
    realized_profit decimal(18,4) NOT NULL DEFAULT 0,
    quantity decimal(18,4) NULL,
    schedule_json nvarchar(max) NULL,
    start_at datetime2(7) NOT NULL,
    next_due_at datetime2(7) NULL,
    version int NOT NULL DEFAULT 1,
    processing_error nvarchar(1000) NULL,
    created_at datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
    updated_at datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_investments_kind CHECK (kind IN (N'direct_stocks', N'clouds', N'gold_funds', N'equity_funds')),
    CONSTRAINT CK_investments_currency CHECK (currency = N'EGP'),
    CONSTRAINT CK_investments_status CHECK (status IN (N'Active', N'Completed', N'Closed')),
    CONSTRAINT CK_investments_money CHECK (principal > 0 AND balance >= 0 AND pending_profit >= 0 AND credited_profit >= 0 AND cost_basis_egp >= 0 AND lifetime_earned >= 0),
    CONSTRAINT CK_investments_quantity CHECK (quantity IS NULL OR quantity > 0),
    CONSTRAINT CK_investments_earning_cap CHECK (earning_cap IS NULL OR earning_cap > 0),
    CONSTRAINT CK_investments_schedule CHECK ((kind = N'clouds' AND schedule_json IS NOT NULL AND ISJSON(schedule_json) = 1) OR (kind IN (N'direct_stocks', N'gold_funds', N'equity_funds') AND schedule_json IS NULL AND next_due_at IS NULL)),
    CONSTRAINT CK_investments_gold CHECK ((kind = N'gold_funds' AND type_mode IN (N'digital', N'physical') AND karat IN (18, 21, 24) AND weight_grams > 0) OR (kind <> N'gold_funds' AND type_mode IS NULL AND karat IS NULL AND weight_grams IS NULL)),
    CONSTRAINT CK_investments_equity CHECK ((kind = N'equity_funds' AND fund_kind IN (N'growth', N'balanced', N'sector', N'index') AND unit_price > 0 AND units_count > 0) OR (kind <> N'equity_funds' AND fund_kind IS NULL AND unit_price IS NULL AND units_count IS NULL)),
    CONSTRAINT CK_investments_completed CHECK (status <> N'Completed' OR (pending_profit = 0 AND next_due_at IS NULL)),
    CONSTRAINT CK_investments_closed CHECK (status <> N'Closed' OR (balance = 0 AND pending_profit = 0 AND next_due_at IS NULL AND cost_basis_egp = 0))
  );
  CREATE INDEX IX_investments_due ON dbo.investments(status, next_due_at);
END;

IF OBJECT_ID(N'dbo.investment_gold_prices', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investment_gold_prices (
    id uniqueidentifier NOT NULL CONSTRAINT PK_investment_gold_prices PRIMARY KEY,
    karat smallint NOT NULL,
    price_per_gram decimal(18,4) NOT NULL,
    effective_at datetime2(7) NOT NULL,
    created_at datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_gold_karat CHECK (karat IN (18, 21, 24)),
    CONSTRAINT CK_gold_price CHECK (price_per_gram > 0)
  );
  CREATE INDEX IX_investment_gold_prices_karat ON dbo.investment_gold_prices(karat, effective_at DESC, created_at DESC);
END;

IF OBJECT_ID(N'dbo.investment_price_history', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investment_price_history (
    id uniqueidentifier NOT NULL CONSTRAINT PK_investment_price_history PRIMARY KEY,
    investment_id uniqueidentifier NOT NULL,
    unit_price decimal(18,4) NOT NULL,
    effective_at datetime2(7) NOT NULL,
    note nvarchar(200) NULL,
    created_at datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_price_history_inv FOREIGN KEY (investment_id) REFERENCES dbo.investments(id),
    CONSTRAINT CK_price_history_unit_price CHECK (unit_price > 0)
  );
  CREATE INDEX IX_investment_price_history_inv ON dbo.investment_price_history(investment_id, effective_at DESC);
END;

IF OBJECT_ID(N'dbo.investment_rate_history', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investment_rate_history (
    id uniqueidentifier NOT NULL CONSTRAINT PK_investment_rate_history PRIMARY KEY,
    investment_id uniqueidentifier NOT NULL,
    percentage decimal(12,6) NOT NULL,
    effective_at datetime2(7) NOT NULL,
    created_at datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_rate_history_inv FOREIGN KEY (investment_id) REFERENCES dbo.investments(id),
    CONSTRAINT CK_rate_history_percentage CHECK (percentage >= 0 AND percentage <= 100)
  );
  CREATE INDEX IX_investment_rate_history_inv ON dbo.investment_rate_history(investment_id, effective_at DESC);
END;

IF OBJECT_ID(N'dbo.investment_events', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investment_events (
    id uniqueidentifier NOT NULL CONSTRAINT PK_investment_events PRIMARY KEY,
    investment_id uniqueidentifier NOT NULL,
    operation_id nvarchar(64) NOT NULL,
    kind nvarchar(32) NOT NULL,
    amount decimal(18,4) NOT NULL,
    cash_units decimal(18,4) NOT NULL DEFAULT 0,
    base_amount decimal(18,4) NULL,
    percentage decimal(12,6) NULL,
    balance_after decimal(18,4) NOT NULL,
    pending_after decimal(18,4) NOT NULL,
    scheduled_at datetime2(7) NULL,
    created_at datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_investment_events_account FOREIGN KEY(investment_id) REFERENCES dbo.investments(id),
    CONSTRAINT UQ_investment_events_op UNIQUE(operation_id),
    CONSTRAINT CK_investment_events_kind CHECK (kind IN (N'Funded', N'ProfitHeld', N'ProfitCredited', N'Closed', N'Sold', N'SettingsChanged', N'PriceUpdated', N'UnitsSold', N'GoldSold', N'RateUpdated', N'CapReached', N'PartialSale'))
  );
  CREATE UNIQUE INDEX UQ_investment_events_due ON dbo.investment_events(investment_id, scheduled_at) WHERE scheduled_at IS NOT NULL;
  CREATE INDEX IX_investment_events_account ON dbo.investment_events(investment_id, created_at DESC);
END;

IF OBJECT_ID(N'dbo.investment_egp_reservations', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investment_egp_reservations (
    investment_id uniqueidentifier NOT NULL,
    receipt_entry_id uniqueidentifier NOT NULL,
    reserved_egp decimal(18,4) NOT NULL,
    CONSTRAINT PK_investment_egp_reservations PRIMARY KEY(investment_id, receipt_entry_id),
    CONSTRAINT FK_investment_reservation_account FOREIGN KEY(investment_id) REFERENCES dbo.investments(id),
    CONSTRAINT FK_investment_reservation_receipt FOREIGN KEY(receipt_entry_id) REFERENCES dbo.wallet_entries(id),
    CONSTRAINT CK_investment_reservation_amount CHECK(reserved_egp >= 0)
  );
  CREATE INDEX IX_investment_reservation_receipt ON dbo.investment_egp_reservations(receipt_entry_id) INCLUDE(reserved_egp);
END;

COMMIT TRANSACTION;

