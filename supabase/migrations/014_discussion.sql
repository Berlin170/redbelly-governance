-- Migration 014 — the 5-day discussion rule
-- Run this in the Supabase SQL editor after 013_personhood_audit.sql.
--
-- A proposal is discussed in public for 5 days on the DAO website before it goes to a vote here.
-- The website signs a receipt with the time the discussion opened; publishing checks it
-- (lib/discussion.ts) and records which discussion the proposal came from.
--
-- discussion_id is unique: one discussion backs one proposal, so a single discussion that waited
-- out its 5 days can't be used to publish several proposals. Nulls (proposals without a
-- discussion: imported history, admin overrides, and everything while the rule is off) don't
-- collide.
--
-- The rule itself is switched on with REQUIRE_DISCUSSION=1 and DAO_DISCUSSION_PUBLIC_KEY in the
-- deployment's environment, after this has run.

alter table proposals add column if not exists discussion_id        text;
alter table proposals add column if not exists discussion_url       text;
alter table proposals add column if not exists discussion_opened_at timestamptz;

create unique index if not exists proposals_discussion_id_key
  on proposals (discussion_id)
  where discussion_id is not null;
