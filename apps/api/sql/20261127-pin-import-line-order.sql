-- Preserve import line order for FIFO/LIFO ties.
IF COL_LENGTH(N'dbo.pins', N'import_line_number') IS NULL
  ALTER TABLE dbo.pins ADD import_line_number int NULL;
