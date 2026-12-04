-- Migration 010: Link Cash-Flow-Backed Contribution Reversals to Compensating Transactions

-- 1. Fail-fast preflight checks for Migrations 008/009 prerequisite schema
DO $$
DECLARE
  v_has_rev_tx_id BOOLEAN;
  v_has_rev_tx_type BOOLEAN;
  v_has_tx_uq BOOLEAN;
  v_conflicting_constraints INTEGER;
BEGIN
  IF to_regclass('public.users') IS NULL OR to_regclass('public.transactions') IS NULL THEN
    RAISE EXCEPTION 'Migration 010 aborted: users and transactions tables must exist.';
  END IF;

  IF to_regclass('public.savings_goals') IS NULL
     OR to_regclass('public.savings_goal_contributions') IS NULL THEN
    RAISE EXCEPTION 'Migration 010 aborted: migration 008 prerequisite tables (savings_goals, savings_goal_contributions) are missing.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.transactions'::regclass
      AND c.contype IN ('u', 'p')
      AND NOT c.condeferrable
      AND NOT c.condeferred
      AND (
        SELECT array_agg(a.attname::text ORDER BY k.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      ) = ARRAY['id', 'user_id', 'type']
  ) INTO v_has_tx_uq;

  IF NOT v_has_tx_uq THEN
    RAISE EXCEPTION 'Migration 010 aborted: non-deferrable transactions composite unique constraint on (id, user_id, type) is required.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'savings_goal_contributions'
      AND column_name = 'reversal_transaction_id'
  ) INTO v_has_rev_tx_id;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'savings_goal_contributions'
      AND column_name = 'reversal_tx_type'
  ) INTO v_has_rev_tx_type;

  IF v_has_rev_tx_id OR v_has_rev_tx_type THEN
    RAISE EXCEPTION 'Migration 010 aborted: reversal_transaction_id or reversal_tx_type already exists on savings_goal_contributions.';
  END IF;

  SELECT COUNT(*)::int INTO v_conflicting_constraints
  FROM pg_constraint c
  WHERE c.conrelid = 'public.savings_goal_contributions'::regclass
    AND c.conname IN (
      'uq_goal_contrib_reversal_tx',
      'fk_goal_contrib_reversal_tx_owner_type',
      'chk_goal_contrib_reversal_tx_consistency'
    );

  IF v_conflicting_constraints > 0 THEN
    RAISE EXCEPTION 'Migration 010 aborted: reversal transaction link constraints already exist on savings_goal_contributions.';
  END IF;
END $$;

-- 2. Add reversal compensating transaction columns, composite FK, and strict consistency rules
ALTER TABLE savings_goal_contributions
  ADD COLUMN reversal_transaction_id INTEGER,
  ADD COLUMN reversal_tx_type VARCHAR(50),
  ADD CONSTRAINT uq_goal_contrib_reversal_tx UNIQUE (reversal_transaction_id),
  ADD CONSTRAINT fk_goal_contrib_reversal_tx_owner_type
    FOREIGN KEY (reversal_transaction_id, user_id, reversal_tx_type)
    REFERENCES transactions(id, user_id, type)
    ON DELETE RESTRICT,
  ADD CONSTRAINT chk_goal_contrib_reversal_tx_consistency CHECK (
    (
      entry_type <> 'reversal'
      AND reversal_transaction_id IS NULL
      AND reversal_tx_type IS NULL
    )
    OR
    (
      entry_type = 'reversal'
      AND (
        (reversal_transaction_id IS NULL AND reversal_tx_type IS NULL)
        OR
        (
          reversal_transaction_id IS NOT NULL
          AND (
            (reversed_entry_type = 'deposit' AND reversal_tx_type = 'income')
            OR (reversed_entry_type = 'withdrawal' AND reversal_tx_type = 'savings')
          )
        )
      )
    )
  );

CREATE INDEX idx_goal_contributions_reversal_tx
  ON savings_goal_contributions(reversal_transaction_id)
  WHERE reversal_transaction_id IS NOT NULL;
