/*
  MoneyTracker SQL Server schema rebuild script.

  Purpose:
  - Recreate the application tables after an accidental table/database wipe.
  - Seed default finance categories and initial bookkeeping/wallets records.
  - No users, passwords, sessions, pins, or customer data.

  Usage:
  1. Create an empty SQL Server database.
  2. Run this script against that database.
  3. Start the API and complete owner setup in the app.
  4. Optionally run: cd apps/api && npm run db:seed

  Aligned with API code on 2026-10-29 (Schema Version 3, EGP-only investments,
  order adjustments and bot activity metadata). No secrets are included.
  This creates missing objects; it does not erase data or upgrade existing definitions.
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

/* Bookkeeping / Wallets */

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
GO

IF OBJECT_ID(N'dbo.wallets', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.wallets (
    asset nvarchar(16) NOT NULL CONSTRAINT PK_wallets PRIMARY KEY,
    balance decimal(18,4) NOT NULL CONSTRAINT DF_wallets_balance DEFAULT 0,
    usd_per_unit decimal(28,12) NULL,
    version int NOT NULL CONSTRAINT DF_wallets_version DEFAULT 1,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT CK_wallets_asset CHECK (asset IN (N'USD', N'HUAWEI', N'CNY', N'EGP')),
    CONSTRAINT CK_wallets_balance CHECK (asset IN (N'USD', N'EGP') OR balance >= 0),
    CONSTRAINT CK_wallets_usd_per_unit CHECK (usd_per_unit IS NULL OR usd_per_unit > 0)
  );
END;
GO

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
GO

IF OBJECT_ID(N'dbo.exchange_rate_history', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.exchange_rate_history (
    id uniqueidentifier NOT NULL CONSTRAINT PK_exchange_rate_history PRIMARY KEY DEFAULT NEWID(),
    egp_per_usd decimal(28,12) NOT NULL,
    effective_from datetime2(7) NOT NULL,
    source nvarchar(64) NOT NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_exchange_rate_history_created DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_exchange_rate_history_effective ON dbo.exchange_rate_history(effective_from DESC, id DESC);
END;
GO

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
GO

/* Auth / settings */

IF OBJECT_ID(N'dbo.users', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.users (
    id uniqueidentifier NOT NULL CONSTRAINT PK_users PRIMARY KEY,
    singleton_key nvarchar(40) NOT NULL
      CONSTRAINT DF_users_singleton_key DEFAULT N'owner',
    password_hash nvarchar(max) NOT NULL,
    created_at datetime2(7) NOT NULL,
    password_changed_at datetime2(7) NOT NULL,
    CONSTRAINT UQ_users_singleton_key UNIQUE (singleton_key)
  );
END;
GO

IF OBJECT_ID(N'dbo.sessions', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.sessions (
    id uniqueidentifier NOT NULL CONSTRAINT PK_sessions PRIMARY KEY,
    user_id uniqueidentifier NOT NULL,
    created_at datetime2(7) NOT NULL,
    expires_at datetime2(7) NOT NULL,
    revoked_at datetime2(7) NULL,
    ip_address nvarchar(64) NULL,
    user_agent nvarchar(512) NULL,
    CONSTRAINT FK_sessions_users FOREIGN KEY (user_id) REFERENCES dbo.users(id)
  );
END;
GO

IF OBJECT_ID(N'dbo.lockout_counters', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.lockout_counters (
    scope nvarchar(200) NOT NULL CONSTRAINT PK_lockout_counters PRIMARY KEY,
    failures int NOT NULL CONSTRAINT DF_lockout_failures DEFAULT 0,
    last_failure_at datetime2(7) NULL,
    updated_at datetime2(7) NOT NULL
  );
END;
GO

IF OBJECT_ID(N'dbo.app_settings', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.app_settings (
    id nvarchar(40) NOT NULL CONSTRAINT PK_app_settings PRIMARY KEY,
    language nvarchar(8) NOT NULL CONSTRAINT DF_app_settings_language DEFAULT N'ar',
    theme nvarchar(16) NOT NULL CONSTRAINT DF_app_settings_theme DEFAULT N'system',
    time_zone nvarchar(64) NOT NULL CONSTRAINT DF_app_settings_time_zone DEFAULT N'Africa/Cairo',
    stock_selection_strategy nvarchar(32) NOT NULL
      CONSTRAINT DF_app_settings_stock_strategy DEFAULT N'fifo',
    expiry_warning_days int NOT NULL CONSTRAINT DF_app_settings_expiry_warning DEFAULT 3,
    scramble_keypad bit NOT NULL CONSTRAINT DF_app_settings_scramble DEFAULT 0,
    web_push_enabled bit NOT NULL CONSTRAINT DF_app_settings_web_push DEFAULT 0,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT CK_app_settings_language CHECK (language IN (N'ar', N'en')),
    CONSTRAINT CK_app_settings_theme CHECK (theme IN (N'light', N'dark', N'system')),
    CONSTRAINT CK_app_settings_stock_strategy CHECK (
      stock_selection_strategy IN (
        N'fifo',
        N'lifo',
        N'lowestCost',
        N'highestCost',
        N'nearestExpiry',
        N'manual'
      )
    ),
    CONSTRAINT CK_app_settings_expiry_warning CHECK (expiry_warning_days BETWEEN 1 AND 365)
  );
END;
GO

IF OBJECT_ID(N'dbo.audit_logs', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.audit_logs (
    id uniqueidentifier NOT NULL CONSTRAINT PK_audit_logs PRIMARY KEY,
    action nvarchar(120) NOT NULL,
    user_id uniqueidentifier NULL,
    ip_address nvarchar(64) NULL,
    metadata nvarchar(max) NULL,
    created_at datetime2(7) NOT NULL,
    CONSTRAINT FK_audit_logs_users FOREIGN KEY (user_id) REFERENCES dbo.users(id)
  );
END;
GO

IF OBJECT_ID(N'dbo.webauthn_credentials', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.webauthn_credentials (
    id uniqueidentifier NOT NULL CONSTRAINT PK_webauthn_credentials PRIMARY KEY,
    user_id uniqueidentifier NOT NULL,
    credential_id nvarchar(850) NOT NULL,
    public_key nvarchar(max) NOT NULL,
    counter int NOT NULL,
    transports nvarchar(200) NULL,
    created_at datetime2(7) NOT NULL,
    device_kind nvarchar(40) NULL,
    ip_address nvarchar(64) NULL,
    location nvarchar(120) NULL,
    last_used_at datetime2(7) NULL,
    CONSTRAINT UQ_webauthn_credential_id UNIQUE (credential_id),
    CONSTRAINT FK_webauthn_credentials_users FOREIGN KEY (user_id) REFERENCES dbo.users(id)
  );
END;
GO

IF OBJECT_ID(N'dbo.webauthn_challenges', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.webauthn_challenges (
    id uniqueidentifier NOT NULL CONSTRAINT PK_webauthn_challenges PRIMARY KEY,
    purpose nvarchar(16) NOT NULL,
    challenge nvarchar(200) NOT NULL,
    expires_at datetime2(7) NOT NULL
  );
END;
GO

/* Catalog / contacts */

IF OBJECT_ID(N'dbo.games', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.games (
    id uniqueidentifier NOT NULL CONSTRAINT PK_games PRIMARY KEY,
    name_ar nvarchar(200) NOT NULL,
    name_en nvarchar(200) NOT NULL,
    icon_key nvarchar(64) NULL,
    sort_order int NOT NULL CONSTRAINT DF_games_sort_order DEFAULT 0,
    active bit NOT NULL CONSTRAINT DF_games_active DEFAULT 1,
    archived_at datetime2(7) NULL,
    updated_at datetime2(7) NOT NULL
  );
END;
GO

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
GO

IF OBJECT_ID(N'dbo.subcategories', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.subcategories (
    id uniqueidentifier NOT NULL CONSTRAINT PK_subcategories PRIMARY KEY,
    game_id uniqueidentifier NOT NULL,
    name_ar nvarchar(200) NOT NULL,
    name_en nvarchar(200) NOT NULL,
    fulfillment_kind nvarchar(20) NOT NULL CONSTRAINT DF_subcategories_fulfillment_kind DEFAULT N'Cards',
    purchase_asset nvarchar(16) NOT NULL CONSTRAINT DF_subcategories_purchase_asset DEFAULT N'USD',
    stock_owner nvarchar(16) NOT NULL CONSTRAINT DF_subcategories_stock_owner DEFAULT N'website',
    sort_order int NOT NULL CONSTRAINT DF_subcategories_sort_order DEFAULT 0,
    active bit NOT NULL CONSTRAINT DF_subcategories_active DEFAULT 1,
    archived_at datetime2(7) NULL,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT FK_subcategories_games FOREIGN KEY (game_id) REFERENCES dbo.games(id),
    CONSTRAINT CK_subcategories_fulfillment_kind CHECK (fulfillment_kind IN (N'Cards', N'TopUp')),
    CONSTRAINT CK_subcategories_purchase_asset CHECK (purchase_asset IN (N'USD', N'HUAWEI', N'CNY')),
    CONSTRAINT CK_subcategories_stock_owner CHECK (stock_owner IN (N'website', N'bot')),
    CONSTRAINT CK_subcategories_bot_scope CHECK (stock_owner <> N'bot' OR
      (id = N'70aa0000-0000-4000-8000-000000000002'
       AND fulfillment_kind = N'Cards' AND purchase_asset = N'USD'))
  );
END;
GO

IF OBJECT_ID(N'dbo.products', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.products (
    id uniqueidentifier NOT NULL CONSTRAINT PK_products PRIMARY KEY,
    subcategory_id uniqueidentifier NOT NULL,
    name_ar nvarchar(200) NOT NULL,
    name_en nvarchar(200) NOT NULL,
    purchase_price decimal(18,4) NULL,
    default_sell_price decimal(18,4) NULL,
    sell_price_egp decimal(18,4) NULL,
    pricing_version int NOT NULL CONSTRAINT DF_products_pricing_version DEFAULT 1,
    sort_order int NOT NULL CONSTRAINT DF_products_sort_order DEFAULT 0,
    active bit NOT NULL CONSTRAINT DF_products_active DEFAULT 1,
    archived_at datetime2(7) NULL,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT FK_products_subcategories FOREIGN KEY (subcategory_id) REFERENCES dbo.subcategories(id),
    CONSTRAINT CK_products_purchase_price CHECK (purchase_price IS NULL OR purchase_price >= 0),
    CONSTRAINT CK_products_default_sell_price CHECK (
      default_sell_price IS NULL OR default_sell_price >= 0
    ),
    CONSTRAINT CK_products_sell_price_egp CHECK (sell_price_egp IS NULL OR sell_price_egp >= 0)
  );
END;
GO

IF OBJECT_ID(N'dbo.contacts', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.contacts (
    id uniqueidentifier NOT NULL CONSTRAINT PK_contacts PRIMARY KEY,
    type nvarchar(20) NOT NULL,
    name nvarchar(200) NOT NULL,
    phone nvarchar(80) NULL,
    notes nvarchar(2000) NULL,
    archived_at datetime2(7) NULL,
    updated_at datetime2(7) NOT NULL,
    CONSTRAINT CK_contacts_type CHECK (type IN (N'Vendor', N'Customer', N'Both', N'Person'))
  );
END;
GO

/* Inventory */

IF OBJECT_ID(N'dbo.purchase_batches', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.purchase_batches (
    id uniqueidentifier NOT NULL CONSTRAINT PK_purchase_batches PRIMARY KEY,
    vendor_id uniqueidentifier NULL,
    operation_id nvarchar(64) NULL,
    transaction_id uniqueidentifier NULL,
    note nvarchar(2000) NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_purchase_batches_created_at DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_purchase_batches_contacts FOREIGN KEY (vendor_id) REFERENCES dbo.contacts(id)
  );
END;
GO

IF OBJECT_ID(N'dbo.pins', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.pins (
    id uniqueidentifier NOT NULL CONSTRAINT PK_pins PRIMARY KEY,
    product_id uniqueidentifier NOT NULL,
    code_cipher nvarchar(max) NOT NULL,
    code_iv nvarchar(200) NOT NULL,
    code_hash nvarchar(256) NOT NULL,
    key_version int NOT NULL,
    cost_price decimal(18,4) NOT NULL CONSTRAINT DF_pins_cost_price DEFAULT 0,
    expiry_date datetime2(7) NULL,
    vendor_id uniqueidentifier NULL,
    purchase_batch_id uniqueidentifier NULL,
    status nvarchar(20) NOT NULL CONSTRAINT DF_pins_status DEFAULT N'InStock',
    added_at datetime2(7) NOT NULL,
    import_line_number int NULL,
    sold_at datetime2(7) NULL,
    sold_order_id uniqueidentifier NULL,
    was_returned bit NOT NULL CONSTRAINT DF_pins_was_returned DEFAULT 0,
    returned_at datetime2(7) NULL,
    removed_at datetime2(7) NULL,
    CONSTRAINT FK_pins_products FOREIGN KEY (product_id) REFERENCES dbo.products(id),
    CONSTRAINT FK_pins_vendor_contacts FOREIGN KEY (vendor_id) REFERENCES dbo.contacts(id),
    CONSTRAINT FK_pins_purchase_batches FOREIGN KEY (purchase_batch_id) REFERENCES dbo.purchase_batches(id),
    CONSTRAINT CK_pins_status CHECK (status IN (N'InStock', N'Sold', N'Returned', N'Removed')),
    CONSTRAINT CK_pins_cost_price CHECK (cost_price >= 0)
  );
END;
GO

/* Orders */

IF OBJECT_ID(N'dbo.orders', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.orders (
    id uniqueidentifier NOT NULL CONSTRAINT PK_orders PRIMARY KEY,
    number int IDENTITY(1,1) NOT NULL,
    date datetime2(7) NOT NULL,
    contact_id uniqueidentifier NULL,
    customer_name nvarchar(200) NULL,
    sale_currency nvarchar(8) NOT NULL CONSTRAINT DF_orders_sale_currency DEFAULT N'USD',
    accounting_version int NOT NULL CONSTRAINT DF_orders_accounting_version DEFAULT 1,
    selling_rate_snapshot decimal(28,12) NULL,
    usd_list_total decimal(18,4) NULL,
    cost_usd_snapshot decimal(18,4) NULL,
    cancel_operation_id nvarchar(64) NULL,
    total_sell_price decimal(18,4) NOT NULL,
    paid_amount decimal(18,4) NOT NULL CONSTRAINT DF_orders_paid_amount DEFAULT 0,
    refunded_amount decimal(18,4) NOT NULL CONSTRAINT DF_orders_refunded_amount DEFAULT 0,
    status nvarchar(32) NOT NULL,
    notes nvarchar(2000) NULL,
    cancelled_at datetime2(7) NULL,
    CONSTRAINT UQ_orders_number UNIQUE (number),
    CONSTRAINT FK_orders_contacts FOREIGN KEY (contact_id) REFERENCES dbo.contacts(id),
    CONSTRAINT CK_orders_sale_currency CHECK (sale_currency IN (N'USD', N'EGP')),
    CONSTRAINT CK_orders_accounting_version CHECK (accounting_version IN (1, 2)),
    CONSTRAINT CK_orders_status CHECK (
      status IN (
        N'Completed',
        N'PartiallyPaid',
        N'PartiallyReturned',
        N'Returned',
        N'Cancelled'
      )
    ),
    CONSTRAINT CK_orders_money CHECK (
      total_sell_price >= 0 AND paid_amount >= 0 AND refunded_amount >= 0
    )
  );
END;
GO

IF OBJECT_ID(N'dbo.order_lines', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.order_lines (
    id uniqueidentifier NOT NULL CONSTRAINT PK_order_lines PRIMARY KEY,
    order_id uniqueidentifier NOT NULL,
    -- NULL means a one-off ("Others") line: it has no catalog product and its
    -- display names live in the game/subcategory/product_name_snapshot columns.
    product_id uniqueidentifier NULL,
    source nvarchar(20) NOT NULL,
    fulfillment_kind_snapshot nvarchar(20) NOT NULL CONSTRAINT DF_order_lines_fulfillment_kind DEFAULT N'Cards',
    purchase_asset_snapshot nvarchar(16) NOT NULL CONSTRAINT DF_order_lines_purchase_asset DEFAULT N'USD',
    native_unit_cost_snapshot decimal(18,4) NULL,
    native_units_total decimal(18,4) NOT NULL CONSTRAINT DF_order_lines_native_units_total DEFAULT 0,
    usd_per_unit_snapshot decimal(28,12) NULL,
    line_cost_usd_snapshot decimal(18,4) NULL,
    sell_unit_usd_snapshot decimal(18,4) NULL,
    sell_total_usd_snapshot decimal(18,4) NULL,
    sell_total_snapshot decimal(18,4) NULL,
    game_name_snapshot nvarchar(200) NULL,
    subcategory_name_snapshot nvarchar(200) NULL,
    product_name_snapshot nvarchar(200) NULL,
    quantity int NOT NULL,
    returned_quantity int NOT NULL CONSTRAINT DF_order_lines_returned_quantity DEFAULT 0,
    unit_cost decimal(18,4) NOT NULL,
    vendor_name nvarchar(200) NULL,
    external_codes_cipher nvarchar(max) NULL,
    external_codes_iv nvarchar(200) NULL,
    external_codes_key_version int NULL,
    sort_order int NOT NULL CONSTRAINT DF_order_lines_sort_order DEFAULT 0,
    CONSTRAINT FK_order_lines_orders FOREIGN KEY (order_id) REFERENCES dbo.orders(id),
    CONSTRAINT FK_order_lines_products FOREIGN KEY (product_id) REFERENCES dbo.products(id),
    CONSTRAINT CK_order_lines_source CHECK (source IN (N'Stock', N'External', N'TopUp')),
    CONSTRAINT CK_order_lines_quantity CHECK (quantity > 0),
    CONSTRAINT CK_order_lines_returned_quantity CHECK (
      returned_quantity >= 0 AND returned_quantity <= quantity
    ),
    CONSTRAINT CK_order_lines_unit_cost CHECK (unit_cost >= 0)
  );
END;
GO

IF OBJECT_ID(N'dbo.order_line_pins', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.order_line_pins (
    id uniqueidentifier NOT NULL CONSTRAINT PK_order_line_pins PRIMARY KEY,
    order_line_id uniqueidentifier NOT NULL,
    pin_id uniqueidentifier NOT NULL,
    cost_snapshot decimal(18,4) NOT NULL,
    returned_at datetime2(7) NULL,
    released_at datetime2(7) NULL,
    CONSTRAINT FK_order_line_pins_order_lines FOREIGN KEY (order_line_id) REFERENCES dbo.order_lines(id),
    CONSTRAINT FK_order_line_pins_pins FOREIGN KEY (pin_id) REFERENCES dbo.pins(id),
    CONSTRAINT CK_order_line_pins_cost_snapshot CHECK (cost_snapshot >= 0)
  );
END;
GO

-- In-the-air codes pool: one row per typed code left on a CANCELLED one-off
-- ("Others") Cards line after the full-reversal cancel. Populated by the cancel
-- flow; consumed by the codes-export flow (export to stock / use in new order).
-- Stores hashes and state only -- never plaintext codes. code_hash matches
-- pins.code_hash so a code has one identity across pool, stock and orders.
IF OBJECT_ID(N'dbo.cancelled_order_codes', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.cancelled_order_codes (
    id uniqueidentifier NOT NULL CONSTRAINT PK_cancelled_order_codes PRIMARY KEY,
    order_id uniqueidentifier NOT NULL,
    order_line_id uniqueidentifier NOT NULL,
    code_hash nvarchar(256) NOT NULL,
    unit_cost_usd decimal(18,4) NOT NULL,
    status nvarchar(20) NOT NULL CONSTRAINT DF_cancelled_order_codes_status DEFAULT N'InAir',
    destination_pin_id uniqueidentifier NULL,
    export_batch_id uniqueidentifier NULL,
    destination_order_id uniqueidentifier NULL,
    destination_line_id uniqueidentifier NULL,
    exported_by uniqueidentifier NULL,
    exported_at datetime2(7) NULL,
    created_at datetime2(7) NOT NULL,
    CONSTRAINT CK_cancelled_order_codes_status CHECK (status IN (N'InAir', N'ExportedStock', N'ExportedOrder'))
  );
  CREATE UNIQUE INDEX UX_cancelled_order_codes_hash ON dbo.cancelled_order_codes(code_hash);
  CREATE INDEX IX_cancelled_order_codes_line_status ON dbo.cancelled_order_codes(order_line_id, status);
  CREATE INDEX IX_cancelled_order_codes_status ON dbo.cancelled_order_codes(status, created_at);
END;
GO

IF OBJECT_ID(N'dbo.order_payments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.order_payments (
    id uniqueidentifier NOT NULL CONSTRAINT PK_order_payments PRIMARY KEY,
    order_id uniqueidentifier NOT NULL,
    currency nvarchar(8) NOT NULL CONSTRAINT DF_order_payments_currency DEFAULT N'USD',
    amount decimal(18,4) NOT NULL,
    date datetime2(7) NOT NULL,
    operation_id nvarchar(64) NULL,
    note nvarchar(2000) NULL,
    CONSTRAINT FK_order_payments_orders FOREIGN KEY (order_id) REFERENCES dbo.orders(id),
    CONSTRAINT CK_order_payments_currency CHECK (currency IN (N'USD', N'EGP')),
    CONSTRAINT CK_order_payments_amount CHECK (amount >= 0)
  );
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_pins_sold_orders')
BEGIN
  ALTER TABLE dbo.pins
    ADD CONSTRAINT FK_pins_sold_orders FOREIGN KEY (sold_order_id) REFERENCES dbo.orders(id);
END;
GO

/* Finance */

IF OBJECT_ID(N'dbo.categories', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.categories (
    id uniqueidentifier NOT NULL CONSTRAINT PK_categories PRIMARY KEY,
    seed_key nvarchar(120) NULL,
    name_ar nvarchar(200) NOT NULL,
    name_en nvarchar(200) NOT NULL,
    type nvarchar(20) NOT NULL,
    color nvarchar(16) NOT NULL,
    icon nvarchar(64) NOT NULL,
    sort_order int NOT NULL CONSTRAINT DF_categories_sort_order DEFAULT 0,
    archived_at datetime2(7) NULL,
    CONSTRAINT UQ_categories_seed_key UNIQUE (seed_key),
    CONSTRAINT CK_categories_type CHECK (type IN (N'income', N'expense'))
  );
END;
GO

IF OBJECT_ID(N'dbo.transactions', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.transactions (
    id uniqueidentifier NOT NULL CONSTRAINT PK_transactions PRIMARY KEY,
    currency nvarchar(8) NOT NULL CONSTRAINT DF_transactions_currency DEFAULT N'USD',
    type nvarchar(20) NOT NULL,
    amount decimal(18,4) NOT NULL,
    date datetime2(7) NOT NULL,
    category_id uniqueidentifier NOT NULL,
    source_kind nvarchar(40) NOT NULL CONSTRAINT DF_transactions_source_kind DEFAULT N'Manual',
    source_id uniqueidentifier NULL,
    operation_id nvarchar(64) NULL,
    effect_key nvarchar(64) NULL,
    reversal_of uniqueidentifier NULL,
    accounting_version int NOT NULL CONSTRAINT DF_transactions_accounting_version DEFAULT 1,
    profit_eligible bit NOT NULL CONSTRAINT DF_transactions_profit_eligible DEFAULT 1,
    note nvarchar(2000) NULL,
    contact_id uniqueidentifier NULL,
    contact_name nvarchar(200) NULL,
    bill_occurrence_id uniqueidentifier NULL,
    is_personal bit NOT NULL CONSTRAINT DF_transactions_is_personal DEFAULT 0,
    voided_at datetime2(7) NULL,
    CONSTRAINT FK_transactions_categories FOREIGN KEY (category_id) REFERENCES dbo.categories(id),
    CONSTRAINT FK_transactions_contacts FOREIGN KEY (contact_id) REFERENCES dbo.contacts(id),
    CONSTRAINT FK_transactions_reversal FOREIGN KEY (reversal_of) REFERENCES dbo.transactions(id),
    CONSTRAINT CK_transactions_currency CHECK (currency IN (N'USD', N'CNY', N'EGP')),
    CONSTRAINT CK_transactions_accounting_version CHECK (accounting_version IN (1, 2)),
    CONSTRAINT CK_transactions_type CHECK (type IN (N'income', N'expense')),
    CONSTRAINT CK_transactions_amount CHECK (amount >= 0)
  );
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_purchase_batches_transactions')
BEGIN
  ALTER TABLE dbo.purchase_batches
    ADD CONSTRAINT FK_purchase_batches_transactions FOREIGN KEY (transaction_id) REFERENCES dbo.transactions(id);
END;
GO

IF OBJECT_ID(N'dbo.attachments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.attachments (
    id uniqueidentifier NOT NULL CONSTRAINT PK_attachments PRIMARY KEY,
    transaction_id uniqueidentifier NOT NULL,
    file_name nvarchar(255) NOT NULL,
    stored_name nvarchar(255) NOT NULL,
    mime_type nvarchar(120) NOT NULL,
    size_bytes int NOT NULL,
    CONSTRAINT UQ_attachments_stored_name UNIQUE (stored_name),
    CONSTRAINT FK_attachments_transactions FOREIGN KEY (transaction_id) REFERENCES dbo.transactions(id),
    CONSTRAINT CK_attachments_size CHECK (size_bytes >= 0)
  );
END;
GO

IF OBJECT_ID(N'dbo.debts', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.debts (
    id uniqueidentifier NOT NULL CONSTRAINT PK_debts PRIMARY KEY,
    direction nvarchar(20) NOT NULL,
    currency nvarchar(8) NOT NULL CONSTRAINT DF_debts_currency DEFAULT N'USD',
    contact_id uniqueidentifier NULL,
    person_name nvarchar(200) NOT NULL,
    principal decimal(18,4) NOT NULL,
    date datetime2(7) NOT NULL,
    due_date datetime2(7) NULL,
    status nvarchar(32) NOT NULL,
    order_id uniqueidentifier NULL,
    is_opening bit NOT NULL CONSTRAINT DF_debts_is_opening DEFAULT 0,
    is_personal bit NOT NULL CONSTRAINT DF_debts_is_personal DEFAULT 0,
    notes nvarchar(2000) NULL,
    archived_at datetime2(7) NULL,
    cancelled_at datetime2(7) NULL,
    CONSTRAINT FK_debts_contacts FOREIGN KEY (contact_id) REFERENCES dbo.contacts(id),
    CONSTRAINT FK_debts_orders FOREIGN KEY (order_id) REFERENCES dbo.orders(id),
    CONSTRAINT CK_debts_direction CHECK (direction IN (N'Lent', N'Borrowed')),
    CONSTRAINT CK_debts_currency CHECK (currency IN (N'USD', N'CNY', N'EGP')),
    CONSTRAINT CK_debts_status CHECK (
      status IN (N'Open', N'PartiallyPaid', N'Settled', N'WrittenOff', N'Cancelled')
    ),
    CONSTRAINT CK_debts_principal CHECK (principal >= 0)
  );
END;
GO

IF OBJECT_ID(N'dbo.debt_payments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.debt_payments (
    id uniqueidentifier NOT NULL CONSTRAINT PK_debt_payments PRIMARY KEY,
    debt_id uniqueidentifier NOT NULL,
    order_payment_id uniqueidentifier NULL,
    amount decimal(18,4) NOT NULL,
    date datetime2(7) NOT NULL,
    note nvarchar(2000) NULL,
    CONSTRAINT FK_debt_payments_debts FOREIGN KEY (debt_id) REFERENCES dbo.debts(id),
    CONSTRAINT FK_debt_payments_order_payments FOREIGN KEY (order_payment_id) REFERENCES dbo.order_payments(id),
    CONSTRAINT CK_debt_payments_amount CHECK (amount >= 0)
  );
END;
GO

IF OBJECT_ID(N'dbo.bill_rules', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.bill_rules (
    id uniqueidentifier NOT NULL CONSTRAINT PK_bill_rules PRIMARY KEY,
    name nvarchar(200) NOT NULL,
    amount decimal(18,4) NOT NULL,
    currency nvarchar(8) NOT NULL CONSTRAINT DF_bill_rules_currency DEFAULT N'USD',
    amount_is_estimate bit NOT NULL CONSTRAINT DF_bill_rules_amount_is_estimate DEFAULT 0,
    category_id uniqueidentifier NOT NULL,
    frequency nvarchar(20) NOT NULL,
    interval int NOT NULL CONSTRAINT DF_bill_rules_interval DEFAULT 1,
    start_date datetime2(7) NOT NULL,
    end_date datetime2(7) NULL,
    reminder_days_before int NOT NULL CONSTRAINT DF_bill_rules_reminder DEFAULT 1,
    auto_create bit NOT NULL CONSTRAINT DF_bill_rules_auto_create DEFAULT 1,
    is_personal bit NOT NULL CONSTRAINT DF_bill_rules_is_personal DEFAULT 0,
    active bit NOT NULL CONSTRAINT DF_bill_rules_active DEFAULT 1,
    CONSTRAINT FK_bill_rules_categories FOREIGN KEY (category_id) REFERENCES dbo.categories(id),
    CONSTRAINT CK_bill_rules_frequency CHECK (
      frequency IN (N'daily', N'weekly', N'monthly', N'yearly')
    ),
    CONSTRAINT CK_bill_rules_currency CHECK (currency IN (N'USD', N'EGP')),
    CONSTRAINT CK_bill_rules_amount CHECK (amount >= 0),
    CONSTRAINT CK_bill_rules_interval CHECK (interval BETWEEN 1 AND 36),
    CONSTRAINT CK_bill_rules_reminder CHECK (reminder_days_before BETWEEN 0 AND 60)
  );
END;
GO

IF OBJECT_ID(N'dbo.bill_occurrences', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.bill_occurrences (
    id uniqueidentifier NOT NULL CONSTRAINT PK_bill_occurrences PRIMARY KEY,
    rule_id uniqueidentifier NOT NULL,
    due_date datetime2(7) NOT NULL,
    amount decimal(18,4) NOT NULL,
    currency nvarchar(8) NOT NULL CONSTRAINT DF_bill_occurrences_currency DEFAULT N'USD',
    is_personal bit NOT NULL CONSTRAINT DF_bill_occurrences_is_personal DEFAULT 0,
    status nvarchar(20) NOT NULL,
    CONSTRAINT FK_bill_occurrences_bill_rules FOREIGN KEY (rule_id) REFERENCES dbo.bill_rules(id),
    CONSTRAINT CK_bill_occurrences_currency CHECK (currency IN (N'USD', N'EGP')),
    CONSTRAINT CK_bill_occurrences_status CHECK (status IN (N'Pending', N'Overdue', N'Paid', N'Skipped')),
    CONSTRAINT CK_bill_occurrences_amount CHECK (amount >= 0)
  );
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_transactions_bill_occurrences')
BEGIN
  ALTER TABLE dbo.transactions
    ADD CONSTRAINT FK_transactions_bill_occurrences
    FOREIGN KEY (bill_occurrence_id) REFERENCES dbo.bill_occurrences(id);
END;
GO

/* Immutable order money corrections and payment refunds */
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
GO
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
GO

/* Wallet Ledger */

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
    transaction_id uniqueidentifier NULL,
    allocation_id uniqueidentifier NULL,
    reversal_of uniqueidentifier NULL,
    rate_snapshot decimal(28,12) NULL,
    income_eligible bit NOT NULL CONSTRAINT DF_wallet_entries_income_eligible DEFAULT 0,
    created_at datetime2(7) NOT NULL,
    CONSTRAINT FK_wallet_entries_orders FOREIGN KEY (order_id) REFERENCES dbo.orders(id),
    CONSTRAINT FK_wallet_entries_lines FOREIGN KEY (order_line_id) REFERENCES dbo.order_lines(id),
    CONSTRAINT FK_wallet_entries_payments FOREIGN KEY (payment_id) REFERENCES dbo.order_payments(id),
    CONSTRAINT FK_wallet_entries_transactions FOREIGN KEY (transaction_id) REFERENCES dbo.transactions(id),
    CONSTRAINT FK_wallet_entries_reversal FOREIGN KEY (reversal_of) REFERENCES dbo.wallet_entries(id),
    CONSTRAINT UQ_wallet_entries_op_effect UNIQUE (operation_id, effect_key),
    CONSTRAINT CK_wallet_entries_asset CHECK (asset IN (N'USD', N'HUAWEI', N'CNY', N'EGP'))
  );
END;
GO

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
GO

/* Indexes for verified query patterns */

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_sessions_user_active' AND object_id = OBJECT_ID(N'dbo.sessions'))
  CREATE INDEX IX_sessions_user_active ON dbo.sessions(user_id, revoked_at, expires_at);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_audit_logs_created_id' AND object_id = OBJECT_ID(N'dbo.audit_logs'))
  CREATE INDEX IX_audit_logs_created_id ON dbo.audit_logs(created_at DESC, id DESC) INCLUDE (action, ip_address);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_audit_logs_action_created' AND object_id = OBJECT_ID(N'dbo.audit_logs'))
  CREATE INDEX IX_audit_logs_action_created ON dbo.audit_logs(action, created_at DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_webauthn_challenges_purpose_expires' AND object_id = OBJECT_ID(N'dbo.webauthn_challenges'))
  CREATE INDEX IX_webauthn_challenges_purpose_expires ON dbo.webauthn_challenges(purpose, expires_at);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_games_active_sort' AND object_id = OBJECT_ID(N'dbo.games'))
  CREATE INDEX IX_games_active_sort ON dbo.games(archived_at, sort_order);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_subcategories_game_sort' AND object_id = OBJECT_ID(N'dbo.subcategories'))
  CREATE INDEX IX_subcategories_game_sort ON dbo.subcategories(game_id, archived_at, sort_order);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_products_subcategory_sort' AND object_id = OBJECT_ID(N'dbo.products'))
  CREATE INDEX IX_products_subcategory_sort ON dbo.products(subcategory_id, archived_at, sort_order);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_contacts_active_name' AND object_id = OBJECT_ID(N'dbo.contacts'))
  CREATE INDEX IX_contacts_active_name ON dbo.contacts(archived_at, name) INCLUDE (type, phone);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_pins_code_hash' AND object_id = OBJECT_ID(N'dbo.pins'))
  CREATE UNIQUE INDEX UX_pins_code_hash ON dbo.pins(code_hash);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_pins_product_status_added' AND object_id = OBJECT_ID(N'dbo.pins'))
  CREATE INDEX IX_pins_product_status_added ON dbo.pins(product_id, status, added_at DESC, id DESC)
    INCLUDE (cost_price, expiry_date, vendor_id, removed_at, was_returned);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_pins_stock_tree' AND object_id = OBJECT_ID(N'dbo.pins'))
  CREATE INDEX IX_pins_stock_tree ON dbo.pins(removed_at, status, product_id)
    INCLUDE (cost_price);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_pins_vendor_active' AND object_id = OBJECT_ID(N'dbo.pins'))
  CREATE INDEX IX_pins_vendor_active ON dbo.pins(vendor_id, removed_at) INCLUDE (cost_price);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_pins_sold_order' AND object_id = OBJECT_ID(N'dbo.pins'))
  CREATE INDEX IX_pins_sold_order ON dbo.pins(sold_order_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_orders_date_status' AND object_id = OBJECT_ID(N'dbo.orders'))
  CREATE INDEX IX_orders_date_status ON dbo.orders(date DESC, status)
    INCLUDE (number, contact_id, customer_name, total_sell_price, paid_amount, refunded_amount);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_orders_contact_date' AND object_id = OBJECT_ID(N'dbo.orders'))
  CREATE INDEX IX_orders_contact_date ON dbo.orders(contact_id, date DESC)
    INCLUDE (number, total_sell_price, paid_amount, status);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_order_lines_order_sort' AND object_id = OBJECT_ID(N'dbo.order_lines'))
  CREATE INDEX IX_order_lines_order_sort ON dbo.order_lines(order_id, sort_order)
    INCLUDE (product_id, source, quantity, returned_quantity, unit_cost);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_order_lines_product_order' AND object_id = OBJECT_ID(N'dbo.order_lines'))
  CREATE INDEX IX_order_lines_product_order ON dbo.order_lines(product_id, order_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_order_line_pins_line' AND object_id = OBJECT_ID(N'dbo.order_line_pins'))
  CREATE INDEX IX_order_line_pins_line ON dbo.order_line_pins(order_line_id, id)
    INCLUDE (pin_id, cost_snapshot, returned_at);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_order_line_pins_active' AND object_id = OBJECT_ID(N'dbo.order_line_pins'))
  CREATE UNIQUE INDEX UX_order_line_pins_active ON dbo.order_line_pins(pin_id) WHERE released_at IS NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_order_payments_order_date' AND object_id = OBJECT_ID(N'dbo.order_payments'))
  CREATE INDEX IX_order_payments_order_date ON dbo.order_payments(order_id, date)
    INCLUDE (amount, note);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_order_payments_date' AND object_id = OBJECT_ID(N'dbo.order_payments'))
  CREATE INDEX IX_order_payments_date ON dbo.order_payments(date) INCLUDE (order_id, amount);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_order_payments_operation' AND object_id = OBJECT_ID(N'dbo.order_payments'))
  CREATE UNIQUE INDEX UX_order_payments_operation ON dbo.order_payments(operation_id) WHERE operation_id IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_categories_active_type_sort' AND object_id = OBJECT_ID(N'dbo.categories'))
  CREATE INDEX IX_categories_active_type_sort ON dbo.categories(archived_at, type, sort_order);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_transactions_date_type' AND object_id = OBJECT_ID(N'dbo.transactions'))
  CREATE INDEX IX_transactions_date_type ON dbo.transactions(voided_at, date DESC, type)
    INCLUDE (amount, category_id, contact_id, bill_occurrence_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_transactions_bill_occurrence' AND object_id = OBJECT_ID(N'dbo.transactions'))
  CREATE INDEX IX_transactions_bill_occurrence ON dbo.transactions(bill_occurrence_id)
    WHERE bill_occurrence_id IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_transactions_op_effect' AND object_id = OBJECT_ID(N'dbo.transactions'))
  CREATE UNIQUE INDEX UX_transactions_op_effect ON dbo.transactions(operation_id, effect_key)
    WHERE operation_id IS NOT NULL AND effect_key IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_transactions_reversal_of' AND object_id = OBJECT_ID(N'dbo.transactions'))
  CREATE UNIQUE INDEX UX_transactions_reversal_of ON dbo.transactions(reversal_of)
    WHERE reversal_of IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_transactions_source' AND object_id = OBJECT_ID(N'dbo.transactions'))
  CREATE INDEX IX_transactions_source ON dbo.transactions(source_kind, source_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_purchase_batches_operation' AND object_id = OBJECT_ID(N'dbo.purchase_batches'))
  CREATE UNIQUE INDEX UX_purchase_batches_operation ON dbo.purchase_batches(operation_id)
    WHERE operation_id IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_purchase_batches_transaction' AND object_id = OBJECT_ID(N'dbo.purchase_batches'))
  CREATE UNIQUE INDEX UX_purchase_batches_transaction ON dbo.purchase_batches(transaction_id)
    WHERE transaction_id IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_attachments_transaction' AND object_id = OBJECT_ID(N'dbo.attachments'))
  CREATE INDEX IX_attachments_transaction ON dbo.attachments(transaction_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_debts_active_date' AND object_id = OBJECT_ID(N'dbo.debts'))
  CREATE INDEX IX_debts_active_date ON dbo.debts(archived_at, date DESC)
    INCLUDE (direction, person_name, principal, status, due_date, order_id, contact_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_debts_contact' AND object_id = OBJECT_ID(N'dbo.debts'))
  CREATE INDEX IX_debts_contact ON dbo.debts(contact_id) INCLUDE (direction, principal, status);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_debts_order_status' AND object_id = OBJECT_ID(N'dbo.debts'))
  CREATE INDEX IX_debts_order_status ON dbo.debts(order_id, status) INCLUDE (principal);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_debts_active_order' AND object_id = OBJECT_ID(N'dbo.debts'))
  CREATE UNIQUE INDEX UX_debts_active_order ON dbo.debts(order_id)
    WHERE order_id IS NOT NULL AND status IN (N'Open', N'PartiallyPaid') AND cancelled_at IS NULL AND archived_at IS NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_debt_payments_debt' AND object_id = OBJECT_ID(N'dbo.debt_payments'))
  CREATE INDEX IX_debt_payments_debt ON dbo.debt_payments(debt_id, date) INCLUDE (amount);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_debt_payments_order_payment' AND object_id = OBJECT_ID(N'dbo.debt_payments'))
  CREATE UNIQUE INDEX UX_debt_payments_order_payment ON dbo.debt_payments(order_payment_id)
    WHERE order_payment_id IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_bill_rules_active' AND object_id = OBJECT_ID(N'dbo.bill_rules'))
  CREATE INDEX IX_bill_rules_active ON dbo.bill_rules(active, name)
    INCLUDE (frequency, interval, start_date, end_date, amount, category_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_bill_occurrences_rule_due' AND object_id = OBJECT_ID(N'dbo.bill_occurrences'))
  CREATE UNIQUE INDEX UX_bill_occurrences_rule_due ON dbo.bill_occurrences(rule_id, due_date);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_bill_occurrences_due_status' AND object_id = OBJECT_ID(N'dbo.bill_occurrences'))
  CREATE INDEX IX_bill_occurrences_due_status ON dbo.bill_occurrences(due_date, status)
    INCLUDE (rule_id, amount);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_wallet_entries_reversal_of' AND object_id = OBJECT_ID(N'dbo.wallet_entries'))
  CREATE UNIQUE INDEX UX_wallet_entries_reversal_of ON dbo.wallet_entries(reversal_of)
    WHERE reversal_of IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_wallet_entries_asset_created' AND object_id = OBJECT_ID(N'dbo.wallet_entries'))
  CREATE INDEX IX_wallet_entries_asset_created ON dbo.wallet_entries(asset, created_at DESC, id DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_wallet_entries_order' AND object_id = OBJECT_ID(N'dbo.wallet_entries'))
  CREATE INDEX IX_wallet_entries_order ON dbo.wallet_entries(order_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_wallet_entries_transaction' AND object_id = OBJECT_ID(N'dbo.wallet_entries'))
  CREATE INDEX IX_wallet_entries_transaction
    ON dbo.wallet_entries(transaction_id, kind, created_at DESC)
    INCLUDE (units, income_eligible, reversal_of);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_egp_allocations_reversal_of' AND object_id = OBJECT_ID(N'dbo.egp_allocations'))
  CREATE UNIQUE INDEX UX_egp_allocations_reversal_of ON dbo.egp_allocations(reversal_of)
    WHERE reversal_of IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_egp_allocations_receipt' AND object_id = OBJECT_ID(N'dbo.egp_allocations'))
  CREATE INDEX IX_egp_allocations_receipt ON dbo.egp_allocations(receipt_entry_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_egp_allocations_debit' AND object_id = OBJECT_ID(N'dbo.egp_allocations'))
  CREATE INDEX IX_egp_allocations_debit ON dbo.egp_allocations(debit_entry_id);
GO

/* Seed initial bookkeeping and wallets */

IF NOT EXISTS (SELECT 1 FROM dbo.bookkeeping_state WHERE singleton_key = N'singleton')
  INSERT INTO dbo.bookkeeping_state (singleton_key, schema_version, cutover_at, initialized_at)
  VALUES (N'singleton', 3, SYSUTCDATETIME(), NULL);

IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'USD')
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'USD', 0, 1.000000000000, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'HUAWEI')
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'HUAWEI', 0, NULL, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'CNY')
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'CNY', 0, NULL, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'EGP')
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'EGP', 0, NULL, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.exchange_settings WHERE singleton_key = N'singleton')
  INSERT INTO dbo.exchange_settings (singleton_key, egp_per_usd, version, updated_at)
  VALUES (N'singleton', NULL, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.exchange_rate_history)
BEGIN
  INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source, created_at)
  SELECT NEWID(), egp_per_usd, updated_at, N'initial_seed', updated_at
  FROM dbo.exchange_settings
  WHERE singleton_key = N'singleton' AND egp_per_usd IS NOT NULL;
END;

/* Seed default categories */

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.gas')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.gas', N'expense', N'fuel', N'#c47b2b', N'Gas', N'وقود', 10);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.electricity')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.electricity', N'expense', N'zap', N'#d4a017', N'Electricity', N'كهرباء', 20);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.water')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.water', N'expense', N'droplets', N'#2f80ed', N'Water', N'مياه', 30);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.internet')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.internet', N'expense', N'wifi', N'#0f7a5a', N'Internet', N'إنترنت', 40);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.food')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.food', N'expense', N'utensils', N'#c4522a', N'Food', N'طعام', 50);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.transport')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.transport', N'expense', N'bus', N'#3d6b8c', N'Transport', N'مواصلات', 60);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'expense.other')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'expense.other', N'expense', N'circle', N'#66756d', N'Other', N'أخرى', 90);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'income.salary')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'income.salary', N'income', N'banknote', N'#0f7a5a', N'Salary', N'راتب', 10);

IF NOT EXISTS (SELECT 1 FROM dbo.categories WHERE seed_key = N'income.other')
  INSERT INTO dbo.categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
  VALUES (NEWID(), N'income.other', N'income', N'circle', N'#66756d', N'Other', N'أخرى', 90);

/* Seed default categories for wallet trading */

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
GO

/* MidasBuy integration metadata; bot packages and pins stay in the separate bot database. */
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
    opening_usd_deposit decimal(18,4) NOT NULL CONSTRAINT DF_bot_integration_state_opening_usd DEFAULT 0,
    opening_egp_deposit decimal(18,4) NOT NULL CONSTRAINT DF_bot_integration_state_opening_egp DEFAULT 0,
    opening_egp_rate decimal(28,12) NULL,
    opening_stock_cost_usd decimal(18,4) NOT NULL CONSTRAINT DF_bot_integration_state_opening_stock_cost DEFAULT 0,
    CONSTRAINT CK_bot_integration_state_singleton CHECK (id = 1)
  );

IF NOT EXISTS (SELECT 1 FROM dbo.bot_integration_state WHERE id = 1)
  INSERT INTO dbo.bot_integration_state (id) VALUES (1);

IF OBJECT_ID(N'dbo.bot_import_windows', N'U') IS NULL
  CREATE TABLE dbo.bot_import_windows (
    epoch int NOT NULL CONSTRAINT PK_bot_import_windows PRIMARY KEY,
    start_outbox_id bigint NOT NULL,
    cursor_id bigint NOT NULL,
    end_outbox_id bigint NULL,
    active_from datetime2(7) NOT NULL,
    stopped_at datetime2(7) NULL,
    CONSTRAINT CK_bot_import_windows_cursor CHECK (start_outbox_id >= 0 AND cursor_id >= start_outbox_id),
    CONSTRAINT CK_bot_import_windows_end CHECK (end_outbox_id IS NULL OR end_outbox_id >= cursor_id),
    CONSTRAINT CK_bot_import_windows_stop CHECK (
      (end_outbox_id IS NULL AND stopped_at IS NULL) OR
      (end_outbox_id IS NOT NULL AND stopped_at IS NOT NULL))
  );

IF OBJECT_ID(N'dbo.bot_sync_corrections', N'U') IS NULL
  CREATE TABLE dbo.bot_sync_corrections (
    correction_key nvarchar(64) NOT NULL CONSTRAINT PK_bot_sync_corrections PRIMARY KEY,
    corrected_count int NOT NULL,
    applied_at datetime2(7) NOT NULL CONSTRAINT DF_bot_sync_corrections_applied DEFAULT SYSUTCDATETIME()
  );

IF OBJECT_ID(N'dbo.bot_events', N'U') IS NULL
  CREATE TABLE dbo.bot_events (
    id uniqueidentifier NOT NULL CONSTRAINT PK_bot_events PRIMARY KEY,
    epoch int NOT NULL,
    outbox_id bigint NOT NULL,
    event_kind nvarchar(40) NOT NULL,
    external_id nvarchar(128) NOT NULL,
    activity_details_json nvarchar(2000) NULL,
    currency nvarchar(8) NOT NULL,
    amount decimal(18,4) NOT NULL,
    package_id bigint NULL,
    quantity int NULL,
    completed_at datetime2(7) NOT NULL,
    exchange_rate decimal(28,12) NULL,
    bot_user_id nvarchar(40) NULL,
    sold_cost_usd decimal(18,4) NULL,
    imported_at datetime2(7) NOT NULL CONSTRAINT DF_bot_events_imported DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_bot_events_outbox UNIQUE (outbox_id),
    CONSTRAINT UQ_bot_events_source UNIQUE (event_kind, external_id),
    CONSTRAINT CK_bot_events_kind CHECK (event_kind IN (N'DepositCredited', N'GearUpPurchased', N'LinkPurchased')),
    CONSTRAINT CK_bot_events_currency CHECK (currency IN (N'USD', N'EGP')),
    CONSTRAINT CK_bot_events_amount CHECK (amount > 0)
  );

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_bot_events_activity' AND object_id = OBJECT_ID(N'dbo.bot_events'))
  CREATE INDEX IX_bot_events_activity ON dbo.bot_events(event_kind, completed_at DESC, outbox_id DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_bot_events_recent' AND object_id = OBJECT_ID(N'dbo.bot_events'))
  CREATE INDEX IX_bot_events_recent ON dbo.bot_events(completed_at DESC, outbox_id DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_bot_events_daily_customer' AND object_id = OBJECT_ID(N'dbo.bot_events'))
  CREATE INDEX IX_bot_events_daily_customer
    ON dbo.bot_events(completed_at, bot_user_id, currency, event_kind, outbox_id)
    INCLUDE (amount, exchange_rate, sold_cost_usd);

IF OBJECT_ID(N'dbo.bot_pending_events', N'U') IS NULL
  CREATE TABLE dbo.bot_pending_events (
    outbox_id bigint NOT NULL CONSTRAINT PK_bot_pending_events PRIMARY KEY,
    event_kind nvarchar(40) NOT NULL,
    source_id nvarchar(128) NOT NULL,
    currency nvarchar(8) NOT NULL,
    amount decimal(18,4) NOT NULL,
    package_id bigint NULL,
    quantity int NULL,
    completed_at datetime2(7) NOT NULL,
    epoch int NOT NULL,
    error_message nvarchar(2000) NOT NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_bot_pending_events_created DEFAULT SYSUTCDATETIME()
  );

IF OBJECT_ID(N'dbo.bot_product_links', N'U') IS NULL
  CREATE TABLE dbo.bot_product_links (
    product_id uniqueidentifier NOT NULL CONSTRAINT PK_bot_product_links PRIMARY KEY,
    bot_package_id bigint NOT NULL CONSTRAINT UQ_bot_product_links_package UNIQUE,
    bot_package_version int NOT NULL CONSTRAINT DF_bot_product_links_version DEFAULT 0,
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

IF OBJECT_ID(N'dbo.bot_stock_operations', N'U') IS NULL
  CREATE TABLE dbo.bot_stock_operations (
    operation_id nvarchar(128) NOT NULL CONSTRAINT PK_bot_stock_operations PRIMARY KEY,
    kind nvarchar(32) NOT NULL,
    state nvarchar(32) NOT NULL,
    bot_operation_id nvarchar(128) NOT NULL CONSTRAINT UQ_bot_stock_operations_bot UNIQUE,
    order_id uniqueidentifier NULL,
    request_hash char(64) NULL,
    error nvarchar(2000) NULL,
    created_at datetime2(7) NOT NULL CONSTRAINT DF_bot_stock_operations_created DEFAULT SYSUTCDATETIME(),
    updated_at datetime2(7) NOT NULL CONSTRAINT DF_bot_stock_operations_updated DEFAULT SYSUTCDATETIME()
  );

IF OBJECT_ID(N'dbo.bot_order_pins', N'U') IS NULL
  CREATE TABLE dbo.bot_order_pins (
    order_id uniqueidentifier NOT NULL CONSTRAINT FK_bot_order_pins_order REFERENCES dbo.orders(id),
    line_id uniqueidentifier NOT NULL CONSTRAINT FK_bot_order_pins_line REFERENCES dbo.order_lines(id),
    bot_pin_id bigint NOT NULL,
    claim_operation_id nvarchar(128) NULL,
    local_pin_id uniqueidentifier NULL,
    restored_at datetime2(7) NULL,
    CONSTRAINT PK_bot_order_pins PRIMARY KEY (order_id, bot_pin_id)
  );

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name=N'UQ_bot_order_pins_active' AND object_id=OBJECT_ID(N'dbo.bot_order_pins'))
  CREATE UNIQUE INDEX UQ_bot_order_pins_active ON dbo.bot_order_pins(bot_pin_id) WHERE restored_at IS NULL;

IF OBJECT_ID(N'dbo.bot_pin_snapshots',N'U') IS NULL
  CREATE TABLE dbo.bot_pin_snapshots (
    bot_pin_id bigint NOT NULL CONSTRAINT PK_bot_pin_snapshots PRIMARY KEY,
    pin_id uniqueidentifier NOT NULL CONSTRAINT UQ_bot_pin_snapshots_pin UNIQUE,
    CONSTRAINT FK_bot_pin_snapshots_pin FOREIGN KEY(pin_id) REFERENCES dbo.pins(id)
  );

IF NOT EXISTS (SELECT 1 FROM dbo.games WHERE id = '70AA0000-0000-4000-8000-000000000001')
  INSERT INTO dbo.games (id, name_ar, name_en, icon_key, sort_order, active, updated_at)
  VALUES ('70AA0000-0000-4000-8000-000000000001', N'جير أب', N'GearUp', N'gamepad', 900, 1, SYSUTCDATETIME());

IF NOT EXISTS (SELECT 1 FROM dbo.subcategories WHERE id = '70AA0000-0000-4000-8000-000000000002')
  INSERT INTO dbo.subcategories (id, game_id, name_ar, name_en, fulfillment_kind, purchase_asset, stock_owner, sort_order, active, updated_at)
  VALUES ('70AA0000-0000-4000-8000-000000000002', '70AA0000-0000-4000-8000-000000000001', N'اكواد بوت', N'GearUp Codes', N'Cards', N'USD', N'bot', 0, 1, SYSUTCDATETIME());
GO

IF OBJECT_ID(N'dbo.managed_accounts', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.managed_accounts (
    id uniqueidentifier NOT NULL CONSTRAINT PK_managed_accounts PRIMARY KEY,
    platform_type nvarchar(50) NOT NULL,
    email nvarchar(255) NOT NULL,
    password_ciphertext nvarchar(500) NOT NULL,
    password_iv nvarchar(64) NOT NULL,
    balance nvarchar(100) NULL,
    notes nvarchar(1000) NULL,
    created_at datetime2(3) NOT NULL CONSTRAINT DF_managed_accounts_created DEFAULT SYSUTCDATETIME(),
    updated_at datetime2(3) NOT NULL CONSTRAINT DF_managed_accounts_updated DEFAULT SYSUTCDATETIME()
  );

  CREATE INDEX IX_managed_accounts_platform ON dbo.managed_accounts (platform_type);
  CREATE INDEX IX_managed_accounts_email ON dbo.managed_accounts (email);
END;
GO

COMMIT TRANSACTION;
GO

GO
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
    CONSTRAINT CK_investments_gold CHECK ((kind = N'gold_funds' AND type_mode IN (N'digital', N'physical') AND karat IN (18, 21, 24) AND ((status <> N'Closed' AND weight_grams > 0) OR (status = N'Closed' AND weight_grams = 0))) OR (kind <> N'gold_funds' AND type_mode IS NULL AND karat IS NULL AND weight_grams IS NULL)),
    CONSTRAINT CK_investments_equity CHECK ((kind = N'equity_funds' AND fund_kind IN (N'growth', N'balanced', N'sector', N'index') AND unit_price > 0 AND ((status <> N'Closed' AND units_count > 0) OR (status = N'Closed' AND units_count = 0))) OR (kind <> N'equity_funds' AND fund_kind IS NULL AND unit_price IS NULL AND units_count IS NULL)),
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


/* Entry Mode & Go Live Draft Storage */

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

IF NOT EXISTS (SELECT 1 FROM dbo.entry_mode_status WHERE singleton_key = N'singleton')
  INSERT INTO dbo.entry_mode_status (singleton_key) VALUES (N'singleton');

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

IF NOT EXISTS (SELECT 1 FROM dbo.entry_mode_balances WHERE singleton_key = N'singleton')
  INSERT INTO dbo.entry_mode_balances (singleton_key) VALUES (N'singleton');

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



IF OBJECT_ID(N'dbo.managed_accounts', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.managed_accounts (
    id uniqueidentifier NOT NULL CONSTRAINT PK_managed_accounts PRIMARY KEY,
    platform_type nvarchar(50) NOT NULL,
    email nvarchar(255) NOT NULL,
    password_ciphertext nvarchar(500) NOT NULL,
    password_iv nvarchar(64) NOT NULL,
    balance nvarchar(100) NULL,
    notes nvarchar(1000) NULL,
    created_at datetime2(3) NOT NULL CONSTRAINT DF_managed_accounts_created DEFAULT SYSUTCDATETIME(),
    updated_at datetime2(3) NOT NULL CONSTRAINT DF_managed_accounts_updated DEFAULT SYSUTCDATETIME()
  );

  CREATE INDEX IX_managed_accounts_platform ON dbo.managed_accounts (platform_type);
  CREATE INDEX IX_managed_accounts_email ON dbo.managed_accounts (email);
END;
GO

COMMIT TRANSACTION;
