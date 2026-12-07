-- Apply after 20261026-midasbuy-gearup.sql with API workers stopped.
-- MoneyTracker database only. Never run this against the separate bot database.
-- Legacy stopped intervals have no saved closing watermark and cannot safely be
-- reconstructed: only the current known cursor is preserved. No historical scan.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.bot_integration_state', N'U') IS NULL
  THROW 51000, 'Apply the GearUp integration migration first.', 1;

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

-- The singleton lock is also the runtime Start/Stop/scan lock.
INSERT INTO dbo.bot_import_windows
  (epoch, start_outbox_id, cursor_id, end_outbox_id, active_from, stopped_at)
SELECT state.epoch, state.cursor_id, state.cursor_id,
       CASE WHEN state.active = 1 THEN NULL ELSE state.cursor_id END,
       state.active_from,
       CASE WHEN state.active = 1 THEN NULL ELSE COALESCE(state.stopped_at, SYSUTCDATETIME()) END
FROM dbo.bot_integration_state AS state WITH (UPDLOCK, HOLDLOCK)
WHERE state.id = 1 AND state.epoch > 0 AND state.active_from IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM dbo.bot_import_windows AS existing_window WHERE existing_window.epoch = state.epoch);

IF OBJECT_ID(N'dbo.bot_sync_corrections', N'U') IS NULL
  CREATE TABLE dbo.bot_sync_corrections (
    correction_key nvarchar(64) NOT NULL CONSTRAINT PK_bot_sync_corrections PRIMARY KEY,
    corrected_count int NOT NULL,
    applied_at datetime2(7) NOT NULL CONSTRAINT DF_bot_sync_corrections_applied DEFAULT SYSUTCDATETIME()
  );

IF NOT EXISTS (SELECT 1 FROM dbo.bot_sync_corrections WITH (UPDLOCK, HOLDLOCK)
               WHERE correction_key = N'20261027-purchase-income')
BEGIN
  -- Match only this importer's generated purchase journals. Originals, deposits,
  -- manual income, wallet entries and unrelated expenses are left intact.
  INSERT INTO dbo.transactions
    (id, currency, type, amount, date, category_id, source_kind, source_id,
     operation_id, effect_key, reversal_of, accounting_version, profit_eligible,
     note, contact_id, contact_name, voided_at)
  SELECT NEWID(), original.currency, N'expense', original.amount, original.date,
         original.category_id, N'Reversal', original.id,
         N'bot-purchase-fix-' + CONVERT(nvarchar(36), original.id),
         N'purchase-income-reversal', original.id, 2, original.profit_eligible,
         N'Correction: GearUp purchase spends deposited balance; informational only.',
         original.contact_id, original.contact_name, NULL
  FROM dbo.transactions AS original WITH (UPDLOCK, HOLDLOCK)
  INNER JOIN dbo.bot_events AS event ON event.id = original.source_id
  WHERE original.source_kind = N'BotPurchase' AND original.type = N'income'
    AND original.accounting_version = 2 AND original.reversal_of IS NULL
    AND original.voided_at IS NULL AND original.effect_key = N'purchase'
    AND original.operation_id = N'bot-' + CONVERT(nvarchar(24), event.outbox_id)
    AND event.event_kind = N'GearUpPurchased'
    AND event.currency = original.currency AND event.amount = original.amount
    AND NOT EXISTS (SELECT 1 FROM dbo.transactions AS reversal
                    WHERE reversal.reversal_of = original.id);
  DECLARE @corrected int = @@ROWCOUNT;
  INSERT INTO dbo.bot_sync_corrections (correction_key, corrected_count)
  VALUES (N'20261027-purchase-income', @corrected);
END;

COMMIT TRANSACTION;
