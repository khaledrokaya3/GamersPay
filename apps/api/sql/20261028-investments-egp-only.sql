-- MoneyTracker investment currency cutover. Apply after 20261028-investments.sql.
-- WARNING: this migration permanently deletes existing USD investment positions,
-- their events, and their EGP reservation rows. Take a backup before applying.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DELETE r
FROM dbo.investment_egp_reservations r
JOIN dbo.investments i ON i.id=r.investment_id
WHERE i.currency=N'USD';

DELETE e
FROM dbo.investment_events e
JOIN dbo.investments i ON i.id=e.investment_id
WHERE i.currency=N'USD';

DELETE FROM dbo.investments WHERE currency=N'USD';

IF EXISTS (
  SELECT 1
  FROM sys.check_constraints
  WHERE parent_object_id=OBJECT_ID(N'dbo.investments')
    AND name=N'CK_investments_currency'
)
  ALTER TABLE dbo.investments DROP CONSTRAINT CK_investments_currency;

ALTER TABLE dbo.investments
  ADD CONSTRAINT CK_investments_currency CHECK (currency=N'EGP');

IF OBJECT_ID(N'dbo.investment_cash_state', N'U') IS NOT NULL
  DROP TABLE dbo.investment_cash_state;

COMMIT TRANSACTION;
