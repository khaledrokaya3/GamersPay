-- 20261108-unified-wallets.sql: Add USD to dbo.wallets and dbo.wallet_entries

-- 1. Update CK_wallets_asset to include USD
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_wallets_asset')
BEGIN
  ALTER TABLE dbo.wallets DROP CONSTRAINT CK_wallets_asset;
END;
ALTER TABLE dbo.wallets ADD CONSTRAINT CK_wallets_asset CHECK (asset IN (N'USD', N'HUAWEI', N'CNY', N'EGP'));
GO

-- 2. Update CK_wallets_balance to allow negative/overdraft for USD and EGP
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_wallets_balance')
BEGIN
  ALTER TABLE dbo.wallets DROP CONSTRAINT CK_wallets_balance;
END;
ALTER TABLE dbo.wallets ADD CONSTRAINT CK_wallets_balance CHECK (asset IN (N'USD', N'EGP') OR balance >= 0);
GO

-- 3. Update CK_wallet_entries_asset to include USD
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_wallet_entries_asset')
BEGIN
  ALTER TABLE dbo.wallet_entries DROP CONSTRAINT CK_wallet_entries_asset;
END;
ALTER TABLE dbo.wallet_entries ADD CONSTRAINT CK_wallet_entries_asset CHECK (asset IN (N'USD', N'HUAWEI', N'CNY', N'EGP'));
GO

-- 4. Add transaction_id column to dbo.wallet_entries if missing
IF COL_LENGTH(N'dbo.wallet_entries', N'transaction_id') IS NULL
BEGIN
  ALTER TABLE dbo.wallet_entries ADD transaction_id uniqueidentifier NULL;
END;
GO

-- 5. Add foreign key for transaction_id if missing
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_wallet_entries_transactions')
BEGIN
  ALTER TABLE dbo.wallet_entries ADD CONSTRAINT FK_wallet_entries_transactions FOREIGN KEY (transaction_id) REFERENCES dbo.transactions(id);
END;
GO

-- 6. Seed USD wallet row if absent
IF NOT EXISTS (SELECT 1 FROM dbo.wallets WHERE asset = N'USD')
BEGIN
  INSERT INTO dbo.wallets (asset, balance, usd_per_unit, version, updated_at)
  VALUES (N'USD', 0, 1.000000000000, 1, SYSUTCDATETIME());
END;
GO

