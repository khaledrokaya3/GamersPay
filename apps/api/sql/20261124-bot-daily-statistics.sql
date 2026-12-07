IF OBJECT_ID(N'dbo.bot_events', N'U') IS NOT NULL
BEGIN
  IF COL_LENGTH(N'dbo.bot_events', N'bot_user_id') IS NULL
    ALTER TABLE dbo.bot_events ADD bot_user_id nvarchar(40) NULL;

  IF COL_LENGTH(N'dbo.bot_events', N'sold_cost_usd') IS NULL
    ALTER TABLE dbo.bot_events ADD sold_cost_usd decimal(18,4) NULL;

  EXEC(N'
    UPDATE dbo.bot_events
    SET bot_user_id = JSON_VALUE(activity_details_json, ''$.botUserId'')
    WHERE bot_user_id IS NULL
      AND ISJSON(activity_details_json) = 1
      AND JSON_VALUE(activity_details_json, ''$.botUserId'') <> N''''
      AND JSON_VALUE(activity_details_json, ''$.botUserId'') NOT LIKE N''%[^0-9]%'';
  ');

  IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'IX_bot_events_daily_customer'
      AND object_id = OBJECT_ID(N'dbo.bot_events')
  )
    EXEC(N'
      CREATE INDEX IX_bot_events_daily_customer
        ON dbo.bot_events(completed_at, bot_user_id, currency, event_kind, outbox_id)
        INCLUDE (amount, exchange_rate, sold_cost_usd);
    ');
END;
