IF OBJECT_ID(N'dbo.wallet_entries', N'U') IS NOT NULL
   AND OBJECT_ID(N'dbo.transactions', N'U') IS NOT NULL
BEGIN
  INSERT INTO dbo.wallet_entries (
    id, operation_id, effect_key, asset, units, kind,
    transaction_id, income_eligible, created_at
  )
  SELECT NEWID(),
         CONCAT(N'manual-egp-lot-', CONVERT(nvarchar(36), t.id)),
         N'manual-egp-income-lot', N'EGP', t.amount, N'ManualIncome',
         t.id, t.profit_eligible, t.date
  FROM dbo.transactions t
  WHERE t.source_kind = N'Manual'
    AND t.currency = N'EGP'
    AND t.type = N'income'
    AND t.voided_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM dbo.wallet_entries e
      WHERE e.transaction_id = t.id AND e.kind = N'ManualIncome'
    );

  IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'IX_wallet_entries_transaction'
      AND object_id = OBJECT_ID(N'dbo.wallet_entries')
  )
    CREATE INDEX IX_wallet_entries_transaction
      ON dbo.wallet_entries(transaction_id, kind, created_at DESC)
      INCLUDE (units, income_eligible, reversal_of);
END;
