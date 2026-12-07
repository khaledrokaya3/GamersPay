-- Rename the permanent GearUp bot-code subcategory without changing its identity or behavior.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

UPDATE dbo.subcategories
SET name_ar = N'اكواد بوت',
    updated_at = SYSUTCDATETIME()
WHERE id = N'70aa0000-0000-4000-8000-000000000002';

COMMIT TRANSACTION;
GO
