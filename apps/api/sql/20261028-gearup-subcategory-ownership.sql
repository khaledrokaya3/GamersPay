-- Apply to the MoneyTracker database only, after the existing GearUp migrations.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH(N'dbo.subcategories', N'stock_owner') IS NULL
  ALTER TABLE dbo.subcategories
    ADD stock_owner nvarchar(16) NOT NULL
      CONSTRAINT DF_subcategories_stock_owner DEFAULT N'website';

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE parent_object_id = OBJECT_ID(N'dbo.subcategories')
    AND name = N'CK_subcategories_stock_owner'
)
  EXEC(N'
    ALTER TABLE dbo.subcategories
      ADD CONSTRAINT CK_subcategories_stock_owner
      CHECK (stock_owner IN (N''website'', N''bot''));
  ');

EXEC(N'
  UPDATE dbo.subcategories
  SET stock_owner = N''website''
  WHERE stock_owner = N''bot''
    AND id <> N''70aa0000-0000-4000-8000-000000000002'';

  UPDATE dbo.subcategories
  SET stock_owner = N''bot''
  WHERE id = N''70aa0000-0000-4000-8000-000000000002'';
');

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE parent_object_id = OBJECT_ID(N'dbo.subcategories')
    AND name = N'CK_subcategories_bot_scope'
)
  EXEC(N'
    ALTER TABLE dbo.subcategories
      ADD CONSTRAINT CK_subcategories_bot_scope
      CHECK (stock_owner <> N''bot'' OR
        (id = N''70aa0000-0000-4000-8000-000000000002''
         AND fulfillment_kind = N''Cards'' AND purchase_asset = N''USD''));
  ');

COMMIT TRANSACTION;
