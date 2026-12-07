-- MoneyTracker: permit closed equity/gold positions to retain zero quantity/weight.
-- Apply to existing databases after deploying the matching application code.

IF OBJECT_ID(N'dbo.investments', N'U') IS NOT NULL
BEGIN
  IF EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE parent_object_id = OBJECT_ID(N'dbo.investments') AND name = N'CK_investments_gold'
  )
    ALTER TABLE dbo.investments DROP CONSTRAINT CK_investments_gold;

  IF EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE parent_object_id = OBJECT_ID(N'dbo.investments') AND name = N'CK_investments_equity'
  )
    ALTER TABLE dbo.investments DROP CONSTRAINT CK_investments_equity;

  ALTER TABLE dbo.investments
    ADD CONSTRAINT CK_investments_gold CHECK (
      (kind = N'gold_funds' AND type_mode IN (N'digital', N'physical') AND karat IN (18, 21, 24)
        AND ((status <> N'Closed' AND weight_grams > 0) OR (status = N'Closed' AND weight_grams = 0)))
      OR (kind <> N'gold_funds' AND type_mode IS NULL AND karat IS NULL AND weight_grams IS NULL)
    );

  ALTER TABLE dbo.investments
    ADD CONSTRAINT CK_investments_equity CHECK (
      (kind = N'equity_funds' AND fund_kind IN (N'growth', N'balanced', N'sector', N'index') AND unit_price > 0
        AND ((status <> N'Closed' AND units_count > 0) OR (status = N'Closed' AND units_count = 0)))
      OR (kind <> N'equity_funds' AND fund_kind IS NULL AND unit_price IS NULL AND units_count IS NULL)
    );
END;
