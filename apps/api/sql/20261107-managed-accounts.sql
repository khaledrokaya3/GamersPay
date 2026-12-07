-- 20261107-managed-accounts.sql
-- Independent accounts & credentials vault table for operations (Razer, Huawei, Google, etc.)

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

