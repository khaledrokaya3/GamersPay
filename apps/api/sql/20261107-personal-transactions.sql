-- Migration: Add is_personal column to transactions, debts, bill_rules, bill_occurrences

IF NOT EXISTS (
  SELECT 1 FROM sys.columns 
  WHERE object_id = OBJECT_ID(N'dbo.transactions') AND name = N'is_personal'
)
BEGIN
  ALTER TABLE dbo.transactions ADD is_personal bit NOT NULL CONSTRAINT DF_transactions_is_personal DEFAULT 0;
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.columns 
  WHERE object_id = OBJECT_ID(N'dbo.debts') AND name = N'is_personal'
)
BEGIN
  ALTER TABLE dbo.debts ADD is_personal bit NOT NULL CONSTRAINT DF_debts_is_personal DEFAULT 0;
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.columns 
  WHERE object_id = OBJECT_ID(N'dbo.bill_rules') AND name = N'is_personal'
)
BEGIN
  ALTER TABLE dbo.bill_rules ADD is_personal bit NOT NULL CONSTRAINT DF_bill_rules_is_personal DEFAULT 0;
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.columns 
  WHERE object_id = OBJECT_ID(N'dbo.bill_occurrences') AND name = N'is_personal'
)
BEGIN
  ALTER TABLE dbo.bill_occurrences ADD is_personal bit NOT NULL CONSTRAINT DF_bill_occurrences_is_personal DEFAULT 0;
END;
GO

