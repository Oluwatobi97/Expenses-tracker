-- Migration 011: Replace chk_goal_contrib_reversal_tx_consistency with strict Boolean IS TRUE validation

-- 1. Fail-fast preflight checks ensuring Migration 010 is applied and no rows violate strict rules
DO $$
DECLARE
  v_has_rev_tx_id BOOLEAN;
  v_has_rev_tx_type BOOLEAN;
  v_invalid_rows INTEGER;
BEGIN
  IF to_regclass('public.users') IS NULL OR to_regclass('public.transactions') IS NULL THEN
    RAISE EXCEPTION 'Migration 011 aborted: users and transactions tables must exist.';
  END IF;

  IF to_regclass('public.savings_goals') IS NULL
     OR to_regclass('public.savings_goal_contributions') IS NULL THEN
    RAISE EXCEPTION 'Migration 011 aborted: prerequisite tables (savings_goals, savings_goal_contributions) are missing.';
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

  IF NOT v_has_rev_tx_id OR NOT v_has_rev_tx_type THEN
    RAISE EXCEPTION 'Migration 011 aborted: migration 010 columns (reversal_transaction_id, reversal_tx_type) are missing from savings_goal_contributions.';
  END IF;

  SELECT COUNT(*)::int INTO v_invalid_rows
  FROM savings_goal_contributions
  WHERE NOT (
    (
      (
        entry_type IN ('deposit', 'withdrawal')
        AND reversal_transaction_id IS NULL
        AND reversal_tx_type IS NULL
      )
      OR
      (
        entry_type = 'reversal'
        AND (
          (
            reversed_entry_type IN ('deposit', 'withdrawal')
            AND reversal_transaction_id IS NULL
            AND reversal_tx_type IS NULL
          )
          OR
          (
            reversal_transaction_id IS NOT NULL
            AND reversal_tx_type IS NOT NULL
            AND (
              (reversed_entry_type = 'deposit' AND reversal_tx_type = 'income')
              OR (reversed_entry_type = 'withdrawal' AND reversal_tx_type = 'savings')
            )
          )
        )
      )
    ) IS TRUE
  );

  IF v_invalid_rows > 0 THEN
    RAISE EXCEPTION 'Migration 011 aborted: % existing row(s) in savings_goal_contributions violate strict reversal transaction consistency rules.', v_invalid_rows;
  END IF;
END $$;

-- 2. Atomically replace chk_goal_contrib_reversal_tx_consistency with strict Boolean semantics
ALTER TABLE savings_goal_contributions
  DROP CONSTRAINT IF EXISTS chk_goal_contrib_reversal_tx_consistency,
  ADD CONSTRAINT chk_goal_contrib_reversal_tx_consistency CHECK (
    (
      (
        entry_type IN ('deposit', 'withdrawal')
        AND reversal_transaction_id IS NULL
        AND reversal_tx_type IS NULL
      )
      OR
      (
        entry_type = 'reversal'
        AND (
          (
            reversed_entry_type IN ('deposit', 'withdrawal')
            AND reversal_transaction_id IS NULL
            AND reversal_tx_type IS NULL
          )
          OR
          (
            reversal_transaction_id IS NOT NULL
            AND reversal_tx_type IS NOT NULL
            AND (
              (reversed_entry_type = 'deposit' AND reversal_tx_type = 'income')
              OR (reversed_entry_type = 'withdrawal' AND reversal_tx_type = 'savings')
            )
          )
        )
      )
    ) IS TRUE
  );
