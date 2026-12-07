-- 20261107-bills-currency.sql: Add currency to dbo.bill_rules and dbo.bill_occurrences

IF COL_LENGTH(N'dbo.bill_rules', N'currency') IS NULL
BEGIN
  ALTER TABLE dbo.bill_rules
    ADD currency nvarchar(8) NOT NULL 
      CONSTRAINT DF_bill_rules_currency DEFAULT N'USD'
      CONSTRAINT CK_bill_rules_currency CHECK (currency IN (N'USD', N'EGP'));
END;
GO

IF COL_LENGTH(N'dbo.bill_occurrences', N'currency') IS NULL
BEGIN
  ALTER TABLE dbo.bill_occurrences
    ADD currency nvarchar(8) NOT NULL 
      CONSTRAINT DF_bill_occurrences_currency DEFAULT N'USD'
      CONSTRAINT CK_bill_occurrences_currency CHECK (currency IN (N'USD', N'EGP'));
END;
GO
