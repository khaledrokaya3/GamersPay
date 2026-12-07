-- One-off ("Others") orders: order_lines.product_id nullable + cancelled_order_codes pool.
-- Defensive + idempotent. Run BEFORE deploying the API/web build that contains the
-- one-off ("Others") order support. Safe to run more than once.

-- 1. One-off ("Others") order lines have no catalog product:
--    order_lines.product_id must accept NULL for those rows.
--    Metadata-only: no existing rows are read or rewritten, and every existing
--    row keeps its product_id.
--    Notes:
--    * The foreign key FK_order_lines_products needs NO change: SQL Server FKs
--      validate only non-NULL values, so one-off rows with NULL pass.
--    * No CHECK change: one-off lines store source 'External' (Cards) / 'TopUp'
--      (TopUp), both already allowed by CK_order_lines_source.
--    * No new columns: the name snapshots already exist
--      (game/subcategory/product_name_snapshot).
--    * IX_order_lines_product_order indexes product_id, and an index dependency
--      can block ALTER COLUMN, so it is dropped and recreated around the change
--      (same definition; index metadata only, no data touched).
IF EXISTS (SELECT 1 FROM sys.columns
           WHERE object_id = OBJECT_ID(N'dbo.order_lines')
             AND name = N'product_id' AND is_nullable = 0)
BEGIN
  IF EXISTS (SELECT 1 FROM sys.indexes
             WHERE name = N'IX_order_lines_product_order'
               AND object_id = OBJECT_ID(N'dbo.order_lines'))
    DROP INDEX IX_order_lines_product_order ON dbo.order_lines;
  ALTER TABLE dbo.order_lines ALTER COLUMN product_id uniqueidentifier NULL;
  IF NOT EXISTS (SELECT 1 FROM sys.indexes
                 WHERE name = N'IX_order_lines_product_order'
                   AND object_id = OBJECT_ID(N'dbo.order_lines'))
    CREATE INDEX IX_order_lines_product_order ON dbo.order_lines(product_id, order_id);
END;
GO

-- 2. In-the-air codes pool: one row per typed code left on a CANCELLED one-off
--    (Others) Cards line after the Option-A cancel (full money reversal).
--    Populated by the cancel flow; consumed by the codes-export flow.
--    code_hash is the same cipher hash used by pins.code_hash (nvarchar(256)),
--    so a code has ONE identity across the pool, stock and orders.
--    The table stores hashes and state only -- never plaintext codes
--    (plaintext stays in the line's encrypted blob, exactly as before).
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = N'cancelled_order_codes')
  CREATE TABLE dbo.cancelled_order_codes (
    id                  uniqueidentifier NOT NULL PRIMARY KEY,
    order_id            uniqueidentifier NOT NULL,  -- denormalised for listing/badges
    order_line_id       uniqueidentifier NOT NULL,  -- the cancelled one-off line
    code_hash           nvarchar(256)    NOT NULL,  -- cipher.hash(normalised code)
    unit_cost_usd       decimal(18,4)    NOT NULL,  -- per-code split of the line's
                                                    -- cost at cancel time
    status              nvarchar(20)     NOT NULL DEFAULT N'InAir',
                        -- InAir | ExportedStock | ExportedOrder
    destination_pin_id       uniqueidentifier NULL, -- ExportedStock: the pins row
    export_batch_id          uniqueidentifier NULL, -- ExportedStock: purchase_batches id
    destination_order_id     uniqueidentifier NULL, -- ExportedOrder: the new order
    destination_line_id      uniqueidentifier NULL, -- ExportedOrder: its line
    exported_by              uniqueidentifier NULL,
    exported_at              datetime2     NULL,
    created_at               datetime2     NOT NULL  -- = cancel time
  );
GO
-- A code (by hash) can sit in the pool at most once, ever: exported once =
-- consumed forever from the pool.
IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE name = N'UX_cancelled_order_codes_hash'
                 AND object_id = OBJECT_ID(N'dbo.cancelled_order_codes'))
  CREATE UNIQUE INDEX UX_cancelled_order_codes_hash
    ON dbo.cancelled_order_codes (code_hash);
GO
-- Per-line pool reads (detail view, export dialog) and the awaiting-export list.
IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE name = N'IX_cancelled_order_codes_line_status'
                 AND object_id = OBJECT_ID(N'dbo.cancelled_order_codes'))
  CREATE INDEX IX_cancelled_order_codes_line_status
    ON dbo.cancelled_order_codes (order_line_id, status);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE name = N'IX_cancelled_order_codes_status'
                 AND object_id = OBJECT_ID(N'dbo.cancelled_order_codes'))
  CREATE INDEX IX_cancelled_order_codes_status
    ON dbo.cancelled_order_codes (status, created_at);
GO
-- Notes:
-- * No FK constraints, matching the surrounding schema's style (order_lines /
--   pins carry application-enforced references); order_id/order_line_id are
--   validated by the cancel/export code inside its transaction.
-- * No changes to pins, order_lines or transactions: stock exports reuse
--   purchase_batches + pins + the StockPurchase cash entry.
