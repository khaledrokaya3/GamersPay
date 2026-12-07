-- Migration: 20261109-bot-pending-events.sql
-- Add dbo.bot_pending_events to isolate stuck events (e.g. BOT_RATE_MISSING) without blocking subsequent syncs

IF OBJECT_ID(N'dbo.bot_pending_events', N'U') IS NULL
BEGIN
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
END;
GO
