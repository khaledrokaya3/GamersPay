-- MoneyTracker database only. Apply after the bot schema and import-window migration.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF COL_LENGTH(N'dbo.bot_product_links',N'bot_package_version') IS NULL
  EXEC(N'ALTER TABLE dbo.bot_product_links ADD bot_package_version int NOT NULL CONSTRAINT DF_bot_product_links_version DEFAULT 0');
IF COL_LENGTH(N'dbo.bot_stock_operations',N'order_id') IS NULL
  EXEC(N'ALTER TABLE dbo.bot_stock_operations ADD order_id uniqueidentifier NULL,request_hash char(64) NULL');
IF COL_LENGTH(N'dbo.bot_stock_operations',N'operation_id')<256
BEGIN
  ALTER TABLE dbo.bot_stock_operations DROP CONSTRAINT PK_bot_stock_operations;
  ALTER TABLE dbo.bot_stock_operations ALTER COLUMN operation_id nvarchar(128) NOT NULL;
  ALTER TABLE dbo.bot_stock_operations ADD CONSTRAINT PK_bot_stock_operations PRIMARY KEY(operation_id);
END;
IF COL_LENGTH(N'dbo.bot_stock_operations',N'bot_operation_id')<256
BEGIN
  ALTER TABLE dbo.bot_stock_operations DROP CONSTRAINT UQ_bot_stock_operations_bot;
  ALTER TABLE dbo.bot_stock_operations ALTER COLUMN bot_operation_id nvarchar(128) NOT NULL;
  ALTER TABLE dbo.bot_stock_operations ADD CONSTRAINT UQ_bot_stock_operations_bot UNIQUE(bot_operation_id);
END;
IF OBJECT_ID(N'dbo.bot_pin_snapshots',N'U') IS NULL
  CREATE TABLE dbo.bot_pin_snapshots (
    bot_pin_id bigint NOT NULL CONSTRAINT PK_bot_pin_snapshots PRIMARY KEY,
    pin_id uniqueidentifier NOT NULL CONSTRAINT UQ_bot_pin_snapshots_pin UNIQUE,
    CONSTRAINT FK_bot_pin_snapshots_pin FOREIGN KEY(pin_id) REFERENCES dbo.pins(id)
  );
IF COL_LENGTH(N'dbo.bot_order_pins',N'claim_operation_id') IS NULL
  EXEC(N'ALTER TABLE dbo.bot_order_pins ADD claim_operation_id nvarchar(128) NULL,local_pin_id uniqueidentifier NULL');
IF EXISTS(SELECT 1 FROM sys.key_constraints WHERE name=N'UQ_bot_order_pins_pin' AND parent_object_id=OBJECT_ID(N'dbo.bot_order_pins'))
  ALTER TABLE dbo.bot_order_pins DROP CONSTRAINT UQ_bot_order_pins_pin;
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE name=N'UQ_bot_order_pins_active' AND object_id=OBJECT_ID(N'dbo.bot_order_pins'))
  CREATE UNIQUE INDEX UQ_bot_order_pins_active ON dbo.bot_order_pins(bot_pin_id) WHERE restored_at IS NULL;
-- Preserve legacy independent GearUp codes for reconciliation; never repurchase or auto-upload them.
UPDATE pin SET status=N'Removed',removed_at=COALESCE(pin.removed_at,SYSUTCDATETIME())
FROM dbo.pins pin JOIN dbo.products product ON product.id=pin.product_id
WHERE product.subcategory_id='70AA0000-0000-4000-8000-000000000002'
  AND pin.status IN (N'InStock',N'Returned');
COMMIT TRANSACTION;
