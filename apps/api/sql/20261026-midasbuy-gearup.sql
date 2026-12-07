-- Apply after 20261026-wallet-trading.sql. This migration never connects to the bot database.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH(N'dbo.products', N'sell_price_egp') IS NULL
  EXEC(N'ALTER TABLE dbo.products ADD sell_price_egp decimal(18,4) NULL');

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_products_sell_price_egp' AND parent_object_id = OBJECT_ID(N'dbo.products'))
  EXEC(N'ALTER TABLE dbo.products ADD CONSTRAINT CK_products_sell_price_egp CHECK (sell_price_egp IS NULL OR sell_price_egp >= 0)');

IF OBJECT_ID(N'dbo.bot_integration_state', N'U') IS NULL
  CREATE TABLE dbo.bot_integration_state (
    id tinyint NOT NULL CONSTRAINT PK_bot_integration_state PRIMARY KEY,
    active bit NOT NULL CONSTRAINT DF_bot_integration_state_active DEFAULT 0,
    epoch int NOT NULL CONSTRAINT DF_bot_integration_state_epoch DEFAULT 0,
    cursor_id bigint NOT NULL CONSTRAINT DF_bot_integration_state_cursor DEFAULT 0,
    active_from datetime2(7) NULL,
    stopped_at datetime2(7) NULL,
    last_scan_at datetime2(7) NULL,
    last_error nvarchar(2000) NULL,
    CONSTRAINT CK_bot_integration_state_singleton CHECK (id = 1)
  );

IF NOT EXISTS (SELECT 1 FROM dbo.bot_integration_state WHERE id = 1)
  INSERT INTO dbo.bot_integration_state (id) VALUES (1);

IF OBJECT_ID(N'dbo.bot_events', N'U') IS NULL
  CREATE TABLE dbo.bot_events (
    id uniqueidentifier NOT NULL CONSTRAINT PK_bot_events PRIMARY KEY,
    epoch int NOT NULL,
    outbox_id bigint NOT NULL,
    event_kind nvarchar(40) NOT NULL,
    external_id nvarchar(128) NOT NULL,
    currency nvarchar(8) NOT NULL,
    amount decimal(18,4) NOT NULL,
    package_id bigint NULL,
    quantity int NULL,
    completed_at datetime2(7) NOT NULL,
    imported_at datetime2(7) NOT NULL CONSTRAINT DF_bot_events_imported DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_bot_events_outbox UNIQUE (outbox_id),
    CONSTRAINT UQ_bot_events_source UNIQUE (event_kind, external_id),
    CONSTRAINT CK_bot_events_kind CHECK (event_kind IN (N'DepositCredited', N'GearUpPurchased')),
    CONSTRAINT CK_bot_events_currency CHECK (currency IN (N'USD', N'EGP')),
    CONSTRAINT CK_bot_events_amount CHECK (amount > 0)
  );

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_bot_events_activity' AND object_id = OBJECT_ID(N'dbo.bot_events'))
  CREATE INDEX IX_bot_events_activity ON dbo.bot_events(event_kind, completed_at DESC, outbox_id DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_bot_events_recent' AND object_id = OBJECT_ID(N'dbo.bot_events'))
  CREATE INDEX IX_bot_events_recent ON dbo.bot_events(completed_at DESC, outbox_id DESC);

IF OBJECT_ID(N'dbo.bot_product_links', N'U') IS NULL
  CREATE TABLE dbo.bot_product_links (
    product_id uniqueidentifier NOT NULL CONSTRAINT PK_bot_product_links PRIMARY KEY,
    bot_package_id bigint NOT NULL CONSTRAINT UQ_bot_product_links_package UNIQUE,
    CONSTRAINT FK_bot_product_links_product FOREIGN KEY (product_id) REFERENCES dbo.products(id)
  );

IF OBJECT_ID(N'dbo.bot_admin_sync_state', N'U') IS NULL
  CREATE TABLE dbo.bot_admin_sync_state (
    id tinyint NOT NULL CONSTRAINT PK_bot_admin_sync_state PRIMARY KEY,
    cursor_id bigint NOT NULL CONSTRAINT DF_bot_admin_sync_cursor DEFAULT 0,
    bootstrapped bit NOT NULL CONSTRAINT DF_bot_admin_sync_bootstrapped DEFAULT 0,
    last_scan_at datetime2(7) NULL,
    last_error nvarchar(2000) NULL,
    CONSTRAINT CK_bot_admin_sync_singleton CHECK (id = 1)
  );

IF NOT EXISTS (SELECT 1 FROM dbo.bot_admin_sync_state WHERE id = 1)
  INSERT INTO dbo.bot_admin_sync_state (id) VALUES (1);

IF OBJECT_ID(N'dbo.bot_admin_events', N'U') IS NULL
  CREATE TABLE dbo.bot_admin_events (
    id uniqueidentifier NOT NULL CONSTRAINT PK_bot_admin_events PRIMARY KEY,
    outbox_id bigint NOT NULL CONSTRAINT UQ_bot_admin_events_outbox UNIQUE,
    operation_id nvarchar(128) NOT NULL CONSTRAINT UQ_bot_admin_events_operation UNIQUE,
    event_kind nvarchar(40) NOT NULL,
    package_id bigint NOT NULL,
    created_at datetime2(7) NOT NULL,
    imported_at datetime2(7) NOT NULL CONSTRAINT DF_bot_admin_events_imported DEFAULT SYSUTCDATETIME()
  );

IF OBJECT_ID(N'dbo.bot_inventory_batches', N'U') IS NULL
  CREATE TABLE dbo.bot_inventory_batches (
    id uniqueidentifier NOT NULL CONSTRAINT PK_bot_inventory_batches PRIMARY KEY,
    operation_id nvarchar(128) NOT NULL CONSTRAINT UQ_bot_inventory_batches_operation UNIQUE,
    product_id uniqueidentifier NOT NULL CONSTRAINT FK_bot_inventory_batches_product REFERENCES dbo.products(id),
    accepted_count int NOT NULL,
    unit_cost_usd decimal(18,4) NOT NULL,
    activated_at datetime2(7) NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_bot_inventory_batches_created DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_bot_inventory_batches_count CHECK (accepted_count > 0),
    CONSTRAINT CK_bot_inventory_batches_cost CHECK (unit_cost_usd >= 0)
  );

IF COL_LENGTH(N'dbo.bot_inventory_batches', N'activated_at') IS NULL
  EXEC(N'ALTER TABLE dbo.bot_inventory_batches ADD activated_at datetime2(7) NULL');

IF COL_LENGTH(N'dbo.bot_inventory_batches', N'operation_id') < 256
BEGIN
  ALTER TABLE dbo.bot_inventory_batches DROP CONSTRAINT UQ_bot_inventory_batches_operation;
  ALTER TABLE dbo.bot_inventory_batches ALTER COLUMN operation_id nvarchar(128) NOT NULL;
  ALTER TABLE dbo.bot_inventory_batches ADD CONSTRAINT UQ_bot_inventory_batches_operation UNIQUE (operation_id);
END;

IF OBJECT_ID(N'dbo.bot_stock_operations', N'U') IS NULL
  CREATE TABLE dbo.bot_stock_operations (
    operation_id nvarchar(64) NOT NULL CONSTRAINT PK_bot_stock_operations PRIMARY KEY,
    kind nvarchar(32) NOT NULL,
    state nvarchar(32) NOT NULL,
    bot_operation_id nvarchar(64) NOT NULL CONSTRAINT UQ_bot_stock_operations_bot UNIQUE,
    error nvarchar(2000) NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_bot_stock_operations_created DEFAULT SYSUTCDATETIME(),
    updated_at datetime2(7) NOT NULL CONSTRAINT DF_bot_stock_operations_updated DEFAULT SYSUTCDATETIME()
  );

IF OBJECT_ID(N'dbo.bot_order_pins', N'U') IS NULL
  CREATE TABLE dbo.bot_order_pins (
    order_id uniqueidentifier NOT NULL CONSTRAINT FK_bot_order_pins_order REFERENCES dbo.orders(id),
    line_id uniqueidentifier NOT NULL CONSTRAINT FK_bot_order_pins_line REFERENCES dbo.order_lines(id),
    bot_pin_id bigint NOT NULL,
    restored_at datetime2(7) NULL,
    CONSTRAINT PK_bot_order_pins PRIMARY KEY (order_id, bot_pin_id),
    CONSTRAINT UQ_bot_order_pins_pin UNIQUE (bot_pin_id)
  );

-- Fixed IDs make the game and subgame immutable without relying on display names.
IF NOT EXISTS (SELECT 1 FROM dbo.games WHERE id = '70AA0000-0000-4000-8000-000000000001')
  INSERT INTO dbo.games (id, name_ar, name_en, icon_key, sort_order, active, updated_at)
  VALUES ('70AA0000-0000-4000-8000-000000000001', N'جير أب', N'GearUp', N'gamepad', 900, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.subcategories WHERE id = '70AA0000-0000-4000-8000-000000000002')
  INSERT INTO dbo.subcategories (id, game_id, name_ar, name_en, fulfillment_kind, purchase_asset, sort_order, active, updated_at)
  VALUES ('70AA0000-0000-4000-8000-000000000002', '70AA0000-0000-4000-8000-000000000001', N'اكواد بوت', N'GearUp Cards', N'Cards', N'USD', 0, 1, SYSUTCDATETIME());

COMMIT TRANSACTION;
