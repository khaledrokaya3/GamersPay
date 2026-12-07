-- Apply to MoneyTracker with API workers stopped. No financial history is rewritten.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF COL_LENGTH(N'dbo.bot_events',N'activity_details_json') IS NULL
  EXEC(N'ALTER TABLE dbo.bot_events ADD activity_details_json nvarchar(2000) NULL');
UPDATE dbo.subcategories SET name_en=N'GearUp Codes'
WHERE id='70AA0000-0000-4000-8000-000000000002' AND name_en=N'GearUp Cards';
UPDATE dbo.subcategories SET name_en=N'GearUp Codes'
WHERE id='70AA0000-0000-4000-8000-000000000002' AND name_en=N'GearUp Cards';
COMMIT TRANSACTION;
