-- Test-only GearUp subset of bot-v2/src/database/schema.sql (2026-10-27).
-- users has only the primary key required by the purchase foreign key.
CREATE TABLE dbo.users (id bigint NOT NULL PRIMARY KEY);
GO
CREATE TABLE dbo.deposits (
  id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  method NVARCHAR(64) NOT NULL,
  amount FLOAT NOT NULL,
  tx_id NVARCHAR(255) NULL,
  status NVARCHAR(64) NOT NULL CONSTRAINT DF_deposits_status DEFAULT N'pending',
  currency NVARCHAR(16) NOT NULL CONSTRAINT DF_deposits_currency DEFAULT N'usd',
  memo NVARCHAR(128) NULL,
  phone NVARCHAR(64) NULL,
  expires_at DATETIME2 NULL,
  invoice_msg_id BIGINT NULL,
  egp_amount FLOAT NULL,
  notif_msg_id BIGINT NULL,
  notif_chat_id NVARCHAR(64) NULL,
  created_at DATETIME2 NOT NULL CONSTRAINT DF_deposits_created_at DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_deposits_user FOREIGN KEY (user_id) REFERENCES dbo.users(id) ON DELETE CASCADE
);
GO
IF OBJECT_ID(N'dbo.gearup_packages', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.gearup_packages (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    name NVARCHAR(255) NOT NULL,
    price_usd FLOAT NOT NULL,
    price_egp FLOAT NOT NULL,
    active INT NOT NULL CONSTRAINT DF_gearup_packages_active DEFAULT 1,
    package_version INT NOT NULL CONSTRAINT DF_gearup_packages_version DEFAULT 1,
    created_at DATETIME2 NOT NULL CONSTRAINT DF_gearup_packages_created_at DEFAULT SYSUTCDATETIME(),
    updated_at DATETIME2 NOT NULL CONSTRAINT DF_gearup_packages_updated_at DEFAULT SYSUTCDATETIME()
  );
END
GO

IF OBJECT_ID(N'dbo.gearup_purchases', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.gearup_purchases (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    package_id BIGINT NOT NULL,
    quantity INT NOT NULL,
    currency NVARCHAR(16) NOT NULL,
    unit_price FLOAT NOT NULL,
    total_price FLOAT NOT NULL,
    balance_usd_before FLOAT NOT NULL,
    balance_usd_after FLOAT NOT NULL,
    balance_egp_before FLOAT NOT NULL,
    balance_egp_after FLOAT NOT NULL,
    status NVARCHAR(64) NOT NULL CONSTRAINT DF_gearup_purchases_status DEFAULT N'completed',
    created_at DATETIME2 NOT NULL CONSTRAINT DF_gearup_purchases_created_at DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_gearup_purchases_user FOREIGN KEY (user_id) REFERENCES dbo.users(id) ON DELETE CASCADE,
    CONSTRAINT FK_gearup_purchases_package FOREIGN KEY (package_id) REFERENCES dbo.gearup_packages(id)
  );
END
GO

IF OBJECT_ID(N'dbo.gearup_pins', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.gearup_pins (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    package_id BIGINT NOT NULL,
    pin_encrypted NVARCHAR(MAX) NOT NULL,
    pin_hash NVARCHAR(128) NOT NULL,
    status NVARCHAR(32) NOT NULL CONSTRAINT DF_gearup_pins_status DEFAULT N'available',
    created_at DATETIME2 NOT NULL CONSTRAINT DF_gearup_pins_created_at DEFAULT SYSUTCDATETIME(),
    sold_at DATETIME2 NULL,
    removed_at DATETIME2 NULL,
    purchase_id BIGINT NULL,
    acquisition_cost_usd DECIMAL(18,4) NULL,
    import_batch_id NVARCHAR(128) NULL,
    origin NVARCHAR(16) NULL,
    import_status NVARCHAR(32) NOT NULL CONSTRAINT DF_gearup_pins_import_status DEFAULT N'active',
    manual_claim_operation_id NVARCHAR(128) NULL,
    manual_claim_order_id NVARCHAR(128) NULL,
    restored_at DATETIME2 NULL,
    CONSTRAINT UQ_gearup_pins_hash UNIQUE (pin_hash),
    CONSTRAINT FK_gearup_pins_package FOREIGN KEY (package_id) REFERENCES dbo.gearup_packages(id) ON DELETE CASCADE,
    CONSTRAINT FK_gearup_pins_purchase FOREIGN KEY (purchase_id) REFERENCES dbo.gearup_purchases(id)
  );
END
GO

IF OBJECT_ID(N'dbo.integration_events', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.integration_events (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    event_kind NVARCHAR(40) NOT NULL,
    source_id NVARCHAR(128) NOT NULL,
    currency NVARCHAR(8) NOT NULL,
    amount DECIMAL(18,4) NOT NULL,
    package_id BIGINT NULL,
    quantity INT NULL,
    completed_at DATETIME2(7) NOT NULL,
    CONSTRAINT UQ_integration_events_source UNIQUE (event_kind, source_id),
    CONSTRAINT CK_integration_events_kind CHECK (event_kind IN (N'DepositCredited', N'GearUpPurchased')),
    CONSTRAINT CK_integration_events_currency CHECK (currency IN (N'USD', N'EGP')),
    CONSTRAINT CK_integration_events_amount CHECK (amount >= 0),
    CONSTRAINT CK_integration_events_purchase_fields CHECK (
      (event_kind = N'DepositCredited' AND package_id IS NULL AND quantity IS NULL)
      OR (event_kind = N'GearUpPurchased' AND package_id IS NOT NULL AND quantity IS NOT NULL AND quantity > 0)
    )
  );
END
GO

IF OBJECT_ID(N'dbo.integration_contract', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.integration_contract (
    component NVARCHAR(32) NOT NULL PRIMARY KEY,
    version INT NOT NULL,
    ready BIT NOT NULL
  );
END
GO

IF OBJECT_ID(N'dbo.gearup_operation_results', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.gearup_operation_results (
    operation_id NVARCHAR(128) NOT NULL PRIMARY KEY,
    operation_kind NVARCHAR(40) NOT NULL,
    result_json NVARCHAR(MAX) NOT NULL,
    created_at DATETIME2(7) NOT NULL CONSTRAINT DF_gearup_operation_results_created_at DEFAULT SYSUTCDATETIME()
  );
END
GO

IF OBJECT_ID(N'dbo.gearup_admin_events', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.gearup_admin_events (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    operation_id NVARCHAR(128) NOT NULL,
    event_kind NVARCHAR(40) NOT NULL,
    source_id NVARCHAR(128) NOT NULL,
    package_id BIGINT NULL,
    package_name NVARCHAR(255) NULL,
    price_usd DECIMAL(18,4) NULL,
    price_egp DECIMAL(18,4) NULL,
    accepted_pin_ids_json NVARCHAR(MAX) NULL,
    accepted_quantity INT NULL,
    acquisition_cost_usd DECIMAL(18,4) NULL,
    accepted_total_usd DECIMAL(18,4) NULL,
    created_at DATETIME2(7) NOT NULL,
    CONSTRAINT UQ_gearup_admin_events_operation UNIQUE (operation_id),
    CONSTRAINT UQ_gearup_admin_events_source UNIQUE (event_kind, source_id)
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_gearup_pins_origin')
  ALTER TABLE dbo.gearup_pins ADD CONSTRAINT CK_gearup_pins_origin CHECK (origin IS NULL OR origin IN (N'BotAdmin', N'MoneyTracker'));
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_gearup_pins_import_status')
  ALTER TABLE dbo.gearup_pins ADD CONSTRAINT CK_gearup_pins_import_status CHECK (import_status IN (N'active', N'pending_expense'));
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_gearup_pins_acquisition_cost')
  ALTER TABLE dbo.gearup_pins ADD CONSTRAINT CK_gearup_pins_acquisition_cost CHECK (acquisition_cost_usd IS NULL OR acquisition_cost_usd > 0);
GO
