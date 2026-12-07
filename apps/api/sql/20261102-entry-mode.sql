/*
  MoneyTracker - Entry Mode & Go Live Schema Upgrade
  Additive migration creating draft tables for first-run Entry Mode,
  audit snapshot retention, and bot opening deposit equity tracking.
  Apply with API workers stopped before enabling Entry Mode.
*/

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
SET XACT_ABORT ON;
GO

BEGIN TRANSACTION;
GO

/* 1. Entry Mode Status Tracking */
IF OBJECT_ID(N'dbo.entry_mode_status', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_status (
    singleton_key nvarchar(40) NOT NULL CONSTRAINT PK_entry_mode_status PRIMARY KEY DEFAULT N'singleton',
    balances_confirmed bit NOT NULL CONSTRAINT DF_entry_mode_status_balances DEFAULT 0,
    stock_confirmed bit NOT NULL CONSTRAINT DF_entry_mode_status_stock DEFAULT 0,
    debts_confirmed bit NOT NULL CONSTRAINT DF_entry_mode_status_debts DEFAULT 0,
    bills_confirmed bit NOT NULL CONSTRAINT DF_entry_mode_status_bills DEFAULT 0,
    investments_confirmed bit NOT NULL CONSTRAINT DF_entry_mode_status_investments DEFAULT 0,
    bot_confirmed bit NOT NULL CONSTRAINT DF_entry_mode_status_bot DEFAULT 0,
    backup_acknowledged bit NOT NULL CONSTRAINT DF_entry_mode_status_backup DEFAULT 0,
    updated_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_status_updated DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_entry_mode_status_singleton UNIQUE (singleton_key),
    CONSTRAINT CK_entry_mode_status_singleton CHECK (singleton_key = N'singleton')
  );
END;
GO

IF NOT EXISTS (SELECT 1 FROM dbo.entry_mode_status WHERE singleton_key = N'singleton')
  INSERT INTO dbo.entry_mode_status (singleton_key) VALUES (N'singleton');
GO

/* 2. Draft Balances */
IF OBJECT_ID(N'dbo.entry_mode_balances', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_balances (
    singleton_key nvarchar(40) NOT NULL CONSTRAINT PK_entry_mode_balances PRIMARY KEY DEFAULT N'singleton',
    usd_cash decimal(18,4) NULL,
    huawei_units decimal(18,4) NULL,
    huawei_usd_per_unit decimal(28,12) NULL,
    cny_units decimal(18,4) NULL,
    cny_usd_per_unit decimal(28,12) NULL,
    egp_per_usd decimal(28,12) NULL,
    bot_unspent_usd decimal(18,4) NULL,
    bot_unspent_egp decimal(18,4) NULL,
    start_without_bot bit NOT NULL CONSTRAINT DF_entry_mode_balances_no_bot DEFAULT 0,
    updated_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_balances_updated DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_entry_mode_balances_singleton UNIQUE (singleton_key),
    CONSTRAINT CK_entry_mode_balances_singleton CHECK (singleton_key = N'singleton'),
    CONSTRAINT CK_entry_mode_balances_usd CHECK (usd_cash IS NULL OR usd_cash >= 0),
    CONSTRAINT CK_entry_mode_balances_huawei CHECK (huawei_units IS NULL OR (huawei_units >= 0 AND (huawei_usd_per_unit IS NULL OR huawei_usd_per_unit > 0))),
    CONSTRAINT CK_entry_mode_balances_cny CHECK (cny_units IS NULL OR (cny_units >= 0 AND (cny_usd_per_unit IS NULL OR cny_usd_per_unit > 0))),
    CONSTRAINT CK_entry_mode_balances_rate CHECK (egp_per_usd IS NULL OR egp_per_usd > 0),
    CONSTRAINT CK_entry_mode_balances_bot CHECK ((bot_unspent_usd IS NULL OR bot_unspent_usd >= 0) AND (bot_unspent_egp IS NULL OR bot_unspent_egp >= 0))
  );
END;
GO

IF NOT EXISTS (SELECT 1 FROM dbo.entry_mode_balances WHERE singleton_key = N'singleton')
  INSERT INTO dbo.entry_mode_balances (singleton_key) VALUES (N'singleton');
GO

/* 3. Draft EGP Lots (multi-lot support) */
IF OBJECT_ID(N'dbo.entry_mode_egp_lots', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_egp_lots (
    id uniqueidentifier NOT NULL CONSTRAINT PK_entry_mode_egp_lots PRIMARY KEY DEFAULT NEWID(),
    amount decimal(18,4) NOT NULL,
    rate_snapshot decimal(28,12) NULL,
    income_eligible bit NOT NULL CONSTRAINT DF_entry_mode_egp_lots_eligible DEFAULT 0,
    note nvarchar(200) NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_egp_lots_created DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_entry_mode_egp_lots_amount CHECK (amount > 0),
    CONSTRAINT CK_entry_mode_egp_lots_rate CHECK (rate_snapshot IS NULL OR rate_snapshot > 0)
  );
END;
GO

/* 4. Draft Stock (pre-owned codes with encrypted storage) */
IF OBJECT_ID(N'dbo.entry_mode_stock', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_stock (
    id uniqueidentifier NOT NULL CONSTRAINT PK_entry_mode_stock PRIMARY KEY DEFAULT NEWID(),
    product_id uniqueidentifier NOT NULL,
    code_cipher nvarchar(max) NOT NULL,
    code_iv nvarchar(64) NOT NULL,
    code_hash nvarchar(64) NOT NULL,
    key_version int NOT NULL CONSTRAINT DF_entry_mode_stock_keyver DEFAULT 1,
    cost_price decimal(18,4) NOT NULL,
    expiry_date datetime2(7) NULL,
    vendor_id uniqueidentifier NULL,
    masked_code nvarchar(64) NOT NULL,
    batch_operation_id nvarchar(64) NOT NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_stock_created DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_entry_mode_stock_products FOREIGN KEY (product_id) REFERENCES dbo.products(id),
    CONSTRAINT CK_entry_mode_stock_cost CHECK (cost_price >= 0)
  );
  CREATE INDEX IX_entry_mode_stock_product ON dbo.entry_mode_stock(product_id);
END;
GO

/* 5. Draft Debts */
IF OBJECT_ID(N'dbo.entry_mode_debts', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_debts (
    id uniqueidentifier NOT NULL CONSTRAINT PK_entry_mode_debts PRIMARY KEY DEFAULT NEWID(),
    direction nvarchar(16) NOT NULL,
    person_name nvarchar(200) NOT NULL,
    contact_id uniqueidentifier NULL,
    principal decimal(18,4) NOT NULL,
    paid_amount decimal(18,4) NOT NULL CONSTRAINT DF_entry_mode_debts_paid DEFAULT 0,
    currency nvarchar(16) NOT NULL CONSTRAINT DF_entry_mode_debts_currency DEFAULT N'USD',
    due_date datetime2(7) NULL,
    notes nvarchar(max) NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_debts_created DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_entry_mode_debts_contacts FOREIGN KEY (contact_id) REFERENCES dbo.contacts(id),
    CONSTRAINT CK_entry_mode_debts_direction CHECK (direction IN (N'Lent', N'Borrowed')),
    CONSTRAINT CK_entry_mode_debts_currency CHECK (currency IN (N'USD', N'EGP', N'CNY')),
    CONSTRAINT CK_entry_mode_debts_amounts CHECK (principal > 0 AND paid_amount >= 0 AND paid_amount <= principal)
  );
END;
GO

/* 6. Draft Bills */
IF OBJECT_ID(N'dbo.entry_mode_bills', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_bills (
    id uniqueidentifier NOT NULL CONSTRAINT PK_entry_mode_bills PRIMARY KEY DEFAULT NEWID(),
    name nvarchar(200) NOT NULL,
    amount decimal(18,4) NOT NULL,
    frequency nvarchar(16) NOT NULL,
    interval int NOT NULL CONSTRAINT DF_entry_mode_bills_interval DEFAULT 1,
    anchor_date datetime2(7) NOT NULL,
    next_due_date datetime2(7) NOT NULL,
    category_id uniqueidentifier NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_bills_created DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_entry_mode_bills_categories FOREIGN KEY (category_id) REFERENCES dbo.categories(id),
    CONSTRAINT CK_entry_mode_bills_frequency CHECK (frequency IN (N'daily', N'weekly', N'monthly', N'yearly')),
    CONSTRAINT CK_entry_mode_bills_interval CHECK (interval >= 1),
    CONSTRAINT CK_entry_mode_bills_amount CHECK (amount > 0)
  );
END;
GO

/* 7. Draft Investments */
IF OBJECT_ID(N'dbo.entry_mode_investments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_investments (
    id uniqueidentifier NOT NULL CONSTRAINT PK_entry_mode_investments PRIMARY KEY DEFAULT NEWID(),
    name nvarchar(200) NOT NULL,
    kind nvarchar(32) NOT NULL,
    amount_egp decimal(18,4) NOT NULL,
    start_date datetime2(7) NOT NULL,
    details_json nvarchar(max) NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_investments_created DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_entry_mode_investments_kind CHECK (kind IN (N'direct_stocks', N'clouds', N'gold_funds', N'equity_funds')),
    CONSTRAINT CK_entry_mode_investments_amount CHECK (amount_egp > 0)
  );
END;
GO

/* 8. Immutable Audit Snapshots of Final Preview */
IF OBJECT_ID(N'dbo.entry_mode_audit_snapshots', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entry_mode_audit_snapshots (
    id uniqueidentifier NOT NULL CONSTRAINT PK_entry_mode_audit_snapshots PRIMARY KEY DEFAULT NEWID(),
    operation_id nvarchar(64) NOT NULL,
    preview_token nvarchar(128) NOT NULL,
    snapshot_json nvarchar(max) NOT NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_entry_mode_audit_snapshots_created DEFAULT SYSUTCDATETIME()
  );
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.triggers WHERE name = N'TR_entry_mode_audit_snapshots_immutable')
BEGIN
  EXEC(N'CREATE TRIGGER dbo.TR_entry_mode_audit_snapshots_immutable
        ON dbo.entry_mode_audit_snapshots
        FOR UPDATE, DELETE
        AS
        BEGIN
            SET NOCOUNT ON;
            RAISERROR(N''entry_mode_audit_snapshots is immutable and cannot be modified or deleted.'', 16, 1);
            ROLLBACK TRANSACTION;
        END;');
END;
GO

/* 9. Bot Opening Deposit Tracking Columns */
IF COL_LENGTH(N'dbo.bot_integration_state', N'opening_usd_deposit') IS NULL
BEGIN
  ALTER TABLE dbo.bot_integration_state
    ADD opening_usd_deposit decimal(18,4) NOT NULL CONSTRAINT DF_bot_integration_state_opening_usd DEFAULT 0;
END;
GO

IF COL_LENGTH(N'dbo.bot_integration_state', N'opening_egp_deposit') IS NULL
BEGIN
  ALTER TABLE dbo.bot_integration_state
    ADD opening_egp_deposit decimal(18,4) NOT NULL CONSTRAINT DF_bot_integration_state_opening_egp DEFAULT 0;
END;
GO

IF COL_LENGTH(N'dbo.bot_integration_state', N'opening_egp_rate') IS NULL
BEGIN
  ALTER TABLE dbo.bot_integration_state
    ADD opening_egp_rate decimal(28,12) NULL;
END;
GO

IF COL_LENGTH(N'dbo.bot_integration_state', N'opening_stock_cost_usd') IS NULL
BEGIN
  ALTER TABLE dbo.bot_integration_state
    ADD opening_stock_cost_usd decimal(18,4) NOT NULL CONSTRAINT DF_bot_integration_state_opening_stock_cost DEFAULT 0;
END;
GO

/* 10. Opening Debt Marker */
IF COL_LENGTH(N'dbo.debts', N'is_opening') IS NULL
BEGIN
  ALTER TABLE dbo.debts
    ADD is_opening bit NOT NULL CONSTRAINT DF_debts_is_opening DEFAULT 0;
END;
GO

COMMIT TRANSACTION;
GO
