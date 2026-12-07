-- Migration: 20261108-exchange-rate-history.sql
-- Add append-only exchange_rate_history table for precise sale-time bot rate lookup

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

-- Backfill from current exchange_settings if table is empty
IF NOT EXISTS (SELECT 1 FROM dbo.exchange_rate_history)
BEGIN
  INSERT INTO dbo.exchange_rate_history (id, egp_per_usd, effective_from, source, created_at)
  SELECT NEWID(), egp_per_usd, updated_at, N'backfill', updated_at
  FROM dbo.exchange_settings
  WHERE singleton_key = N'singleton' AND egp_per_usd IS NOT NULL;
END;
GO
