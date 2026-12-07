-- MoneyTracker: order money corrections. Stop API workers before applying.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF COL_LENGTH(N'dbo.order_lines',N'sell_total_usd_snapshot') IS NULL
  ALTER TABLE dbo.order_lines ADD sell_total_usd_snapshot decimal(18,4) NULL;

IF OBJECT_ID(N'dbo.order_adjustments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.order_adjustments (
    id uniqueidentifier NOT NULL CONSTRAINT PK_order_adjustments PRIMARY KEY,
    operation_id nvarchar(64) NOT NULL CONSTRAINT UQ_order_adjustments_operation UNIQUE,
    order_id uniqueidentifier NOT NULL CONSTRAINT FK_order_adjustments_order REFERENCES dbo.orders(id),
    user_id uniqueidentifier NOT NULL CONSTRAINT FK_order_adjustments_user REFERENCES dbo.users(id),
    before_json nvarchar(max) NOT NULL,
    after_json nvarchar(max) NOT NULL,
    additional_payment decimal(18,4) NOT NULL,
    refund decimal(18,4) NOT NULL,
    created_at datetime2(7) NOT NULL,
    CONSTRAINT CK_order_adjustments_json CHECK (ISJSON(before_json)=1 AND ISJSON(after_json)=1),
    CONSTRAINT CK_order_adjustments_money CHECK (additional_payment>=0 AND refund>=0)
  );
  CREATE INDEX IX_order_adjustments_order ON dbo.order_adjustments(order_id,created_at,id);
END;
IF OBJECT_ID(N'dbo.order_payment_refunds', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.order_payment_refunds (
    id uniqueidentifier NOT NULL CONSTRAINT PK_order_payment_refunds PRIMARY KEY,
    adjustment_id uniqueidentifier NOT NULL CONSTRAINT FK_order_payment_refunds_adjustment REFERENCES dbo.order_adjustments(id),
    payment_id uniqueidentifier NOT NULL CONSTRAINT FK_order_payment_refunds_payment REFERENCES dbo.order_payments(id),
    amount decimal(18,4) NOT NULL,
    created_at datetime2(7) NOT NULL,
    CONSTRAINT CK_order_payment_refunds_amount CHECK (amount>0),
    CONSTRAINT UQ_order_payment_refunds_adjustment_payment UNIQUE(adjustment_id,payment_id)
  );
  CREATE INDEX IX_order_payment_refunds_payment ON dbo.order_payment_refunds(payment_id) INCLUDE(amount);
END;
IF EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.wallets') AND name=N'CK_wallets_balance')
  ALTER TABLE dbo.wallets DROP CONSTRAINT CK_wallets_balance;
ALTER TABLE dbo.wallets ADD CONSTRAINT CK_wallets_balance CHECK (asset=N'EGP' OR balance>=0);

COMMIT TRANSACTION;
