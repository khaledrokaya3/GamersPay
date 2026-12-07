SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DECLARE @repairs TABLE (
  id uniqueidentifier NOT NULL,
  batch_id uniqueidentifier NULL,
  amount decimal(18,4) NOT NULL,
  category_id uniqueidentifier NOT NULL,
  contact_id uniqueidentifier NULL,
  contact_name nvarchar(200) NULL
);

UPDATE original
SET voided_at = NULL,
    profit_eligible = 1
OUTPUT inserted.id, inserted.source_id, inserted.amount, inserted.category_id,
       inserted.contact_id, inserted.contact_name
INTO @repairs (id, batch_id, amount, category_id, contact_id, contact_name)
FROM dbo.transactions original
WHERE original.source_kind = N'StockPurchase'
  AND original.currency = N'USD'
  AND original.type = N'expense'
  AND original.accounting_version = 2
  AND original.voided_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM dbo.purchase_batches batch WHERE batch.transaction_id = original.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM dbo.transactions reversed WHERE reversed.reversal_of = original.id
  );

INSERT INTO dbo.transactions (
  id, currency, type, amount, date, category_id,
  source_kind, source_id, operation_id, effect_key,
  reversal_of, accounting_version, profit_eligible, note,
  contact_id, contact_name, voided_at
)
SELECT NEWID(), N'USD', N'income', repair.amount, SYSUTCDATETIME(), repair.category_id,
       N'Reversal', repair.id,
       CONCAT(N'stock-revert-', CONVERT(nvarchar(36), COALESCE(repair.batch_id, repair.id))),
       N'stock-purchase-reversal', repair.id, 2, 1,
       CONCAT(N'Reversal of transaction ', CONVERT(nvarchar(36), repair.id)),
       repair.contact_id, repair.contact_name, NULL
FROM @repairs repair;

IF EXISTS (SELECT 1 FROM @repairs)
BEGIN
  UPDATE dbo.wallets WITH (UPDLOCK, HOLDLOCK)
  SET balance = balance + (SELECT SUM(amount) FROM @repairs),
      version = version + 1,
      updated_at = SYSUTCDATETIME()
  WHERE asset = N'USD';

  IF @@ROWCOUNT <> 1
    THROW 50001, 'USD wallet is missing while repairing inventory reversals', 1;
END;

COMMIT TRANSACTION;
