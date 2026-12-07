-- MoneyTracker only. Apply after wallet-trading (and other installed upgrades), with API workers stopped.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.investments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investments (
    id uniqueidentifier NOT NULL CONSTRAINT PK_investments PRIMARY KEY,
    name nvarchar(200) NOT NULL,
    kind nvarchar(16) NOT NULL,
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
    CONSTRAINT CK_investments_kind CHECK (kind IN (N'Stock',N'Yield')),
    CONSTRAINT CK_investments_currency CHECK (currency=N'EGP'),
    CONSTRAINT CK_investments_status CHECK (status IN (N'Active',N'Closed')),
    CONSTRAINT CK_investments_money CHECK (principal>0 AND balance>=0 AND pending_profit>=0 AND credited_profit>=0),
    CONSTRAINT CK_investments_quantity CHECK (quantity IS NULL OR quantity>0),
    CONSTRAINT CK_investments_schedule CHECK ((kind=N'Stock' AND schedule_json IS NULL AND next_due_at IS NULL) OR (kind=N'Yield' AND schedule_json IS NOT NULL AND ISJSON(schedule_json)=1)),
    CONSTRAINT CK_investments_closed CHECK (status<>N'Closed' OR (balance=0 AND pending_profit=0 AND next_due_at IS NULL))
  );
  CREATE INDEX IX_investments_due ON dbo.investments(status,next_due_at);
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
    CONSTRAINT CK_investment_events_kind CHECK (kind IN (N'Funded',N'ProfitHeld',N'ProfitCredited',N'Closed',N'Sold',N'SettingsChanged'))
  );
  CREATE UNIQUE INDEX UQ_investment_events_due ON dbo.investment_events(investment_id,scheduled_at) WHERE scheduled_at IS NOT NULL;
  CREATE INDEX IX_investment_events_account ON dbo.investment_events(investment_id,created_at DESC);
END;

IF OBJECT_ID(N'dbo.investment_egp_reservations', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.investment_egp_reservations (
    investment_id uniqueidentifier NOT NULL,
    receipt_entry_id uniqueidentifier NOT NULL,
    reserved_egp decimal(18,4) NOT NULL,
    CONSTRAINT PK_investment_egp_reservations PRIMARY KEY(investment_id,receipt_entry_id),
    CONSTRAINT FK_investment_reservation_account FOREIGN KEY(investment_id) REFERENCES dbo.investments(id),
    CONSTRAINT FK_investment_reservation_receipt FOREIGN KEY(receipt_entry_id) REFERENCES dbo.wallet_entries(id),
    CONSTRAINT CK_investment_reservation_amount CHECK(reserved_egp>=0)
  );
  CREATE INDEX IX_investment_reservation_receipt ON dbo.investment_egp_reservations(receipt_entry_id) INCLUDE(reserved_egp);
END;
COMMIT TRANSACTION;
