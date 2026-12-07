-- Migration: Add exchange_rate column to dbo.bot_events
-- Records the exact exchange rate used at the time of each bot sale.
IF COL_LENGTH(N'dbo.bot_events', N'exchange_rate') IS NULL
BEGIN
  ALTER TABLE dbo.bot_events ADD exchange_rate decimal(28,12) NULL;
END;
GO

