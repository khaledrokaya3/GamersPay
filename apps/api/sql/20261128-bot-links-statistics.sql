-- ============================================================================
-- Bot statistics: split links purchases (LinkPurchased) — MoneyTracker side.
-- Implementation of bot-stats-plan.md (design v3.5, approved by Khaled
-- 2026-11-28). Rollout order (plan §9): run this FIRST, before the
-- MoneyTracker code deploy and before the bot starts emitting LinkPurchased
-- events; widening only, safe to run at any time. Idempotent.
--
-- This is the ONLY live-database change MoneyTracker needs:
--   * No new columns: bot_events already has package_id, quantity,
--     exchange_rate, bot_user_id and sold_cost_usd. LinkPurchased rows reuse
--     them (sold_cost_usd stays NULL for links — there is no per-sale cost
--     record for link packages in the bot, plan §3.3/§5.5).
--   * No new index: IX_bot_events_daily_customer already covers the
--     allocation scan for the new kind.
--   * bot_pending_events needs nothing: it has no CHECK on event_kind, so a
--     LinkPurchased event waiting for an EGP exchange rate parks there
--     exactly like GearUpPurchased does today.
-- The matching CREATE TABLE string inside BotSyncService.ensureBotState()
-- is updated in the same change, exactly like the 2026-11-24 snapshot
-- columns were handled. This file is the manual equivalent for the live DB.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Allow the new event kind 'LinkPurchased' in CK_bot_events_kind.
-- The constraint name is the one used by both the ensureBotState bootstrap
-- and docs/DATABASE_SCHEMA.sql.
-- ----------------------------------------------------------------------------
IF OBJECT_ID(N'dbo.bot_events', N'U') IS NOT NULL
BEGIN
  IF EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = N'CK_bot_events_kind'
      AND parent_object_id = OBJECT_ID(N'dbo.bot_events')
  )
    ALTER TABLE dbo.bot_events DROP CONSTRAINT CK_bot_events_kind;

  IF NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = N'CK_bot_events_kind'
      AND parent_object_id = OBJECT_ID(N'dbo.bot_events')
  )
    ALTER TABLE dbo.bot_events
      ADD CONSTRAINT CK_bot_events_kind
      CHECK (event_kind IN (N'DepositCredited', N'GearUpPurchased', N'LinkPurchased'));
END;

-- ----------------------------------------------------------------------------
-- Verification (read-only, safe to run any time after the above):
--   SELECT definition FROM sys.check_constraints
--   WHERE name = N'CK_bot_events_kind'
--     AND parent_object_id = OBJECT_ID(N'dbo.bot_events');
-- Expected: the definition lists all three event kinds.
-- ============================================================================
