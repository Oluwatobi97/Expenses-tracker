-- Migration 008: Create Savings Goals & Immutable Contribution Ledger + Canonical Transaction Ownership Reconciliation

-- 1. Fail-fast preflight checks & canonical transaction reconciliation
DO $$
DECLARE
  v_users_id_type TEXT;
  v_tx_id_type TEXT;
  v_tx_user_id_type TEXT;
  v_tx_type_col TEXT;
  v_tx_amount_col TEXT;
  v_tx_date_col TEXT;
  v_null_users INTEGER;
  v_orphans INTEGER;
  v_bad_uq_id_user INTEGER;
  v_bad_uq_id_user_type INTEGER;
  v_has_id_user BOOLEAN;
  v_has_id_user_type BOOLEAN;
BEGIN
  IF to_regclass('public.users') IS NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: required table public.users does not exist.';
  END IF;

  IF to_regclass('public.transactions') IS NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: required table public.transactions does not exist.';
  END IF;

  IF to_regclass('public.savings_goals') IS NOT NULL
     OR to_regclass('public.savings_goal_contributions') IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: savings_goals or savings_goal_contributions already exists prior to applying migration 008.';
  END IF;

  SELECT udt_name INTO v_users_id_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'id';

  SELECT udt_name INTO v_tx_id_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'id';

  SELECT udt_name INTO v_tx_user_id_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'user_id';

  SELECT udt_name INTO v_tx_type_col
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'type';

  SELECT udt_name INTO v_tx_amount_col
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'amount';

  SELECT udt_name INTO v_tx_date_col
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'date';

  IF v_users_id_type IS NULL OR v_tx_id_type IS NULL OR v_tx_user_id_type IS NULL
     OR v_tx_type_col IS NULL OR v_tx_amount_col IS NULL OR v_tx_date_col IS NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: transactions or users table is missing canonical columns (id, user_id, type, amount, date).';
  END IF;

  IF v_users_id_type <> 'int4' OR v_tx_id_type <> 'int4' OR v_tx_user_id_type <> 'int4' THEN
    RAISE EXCEPTION 'Migration 008 aborted: incompatible id/user_id column types (users.id=%, transactions.id=%, transactions.user_id=%). Expected int4.',
      v_users_id_type, v_tx_id_type, v_tx_user_id_type;
  END IF;

  IF v_tx_type_col NOT IN ('varchar', 'text', 'bpchar') THEN
    RAISE EXCEPTION 'Migration 008 aborted: incompatible transactions.type column type (%).', v_tx_type_col;
  END IF;

  SELECT COUNT(*)::int INTO v_null_users
  FROM transactions
  WHERE user_id IS NULL;

  IF v_null_users > 0 THEN
    RAISE EXCEPTION 'Migration 008 aborted: % transaction row(s) have NULL user_id. Assign or delete orphaned rows before running migration 008.', v_null_users;
  END IF;

  SELECT COUNT(*)::int INTO v_orphans
  FROM transactions t
  LEFT JOIN users u ON u.id = t.user_id
  WHERE u.id IS NULL;

  IF v_orphans > 0 THEN
    RAISE EXCEPTION 'Migration 008 aborted: % transaction row(s) reference nonexistent users. Resolve orphaned transactions before running migration 008.', v_orphans;
  END IF;

  -- Reject pre-existing constraints sharing target names with wrong definitions or deferrable flags BEFORE mutating schema
  SELECT COUNT(*)::int INTO v_bad_uq_id_user
  FROM pg_constraint c
  WHERE c.conrelid = 'public.transactions'::regclass
    AND c.conname = 'uq_transactions_id_user'
    AND (
      c.contype <> 'u'
      OR c.condeferrable
      OR c.condeferred
      OR (
        SELECT array_agg(a.attname::text ORDER BY k.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      ) <> ARRAY['id', 'user_id']
    );

  IF v_bad_uq_id_user > 0 THEN
    RAISE EXCEPTION 'Migration 008 aborted: existing constraint uq_transactions_id_user has an incompatible or deferrable definition.';
  END IF;

  SELECT COUNT(*)::int INTO v_bad_uq_id_user_type
  FROM pg_constraint c
  WHERE c.conrelid = 'public.transactions'::regclass
    AND c.conname = 'uq_transactions_id_user_type'
    AND (
      c.contype <> 'u'
      OR c.condeferrable
      OR c.condeferred
      OR (
        SELECT array_agg(a.attname::text ORDER BY k.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      ) <> ARRAY['id', 'user_id', 'type']
    );

  IF v_bad_uq_id_user_type > 0 THEN
    RAISE EXCEPTION 'Migration 008 aborted: existing constraint uq_transactions_id_user_type has an incompatible or deferrable definition.';
  END IF;

  -- Add canonical audit/description columns where legacy installations omitted them
  ALTER TABLE users
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;

  ALTER TABLE transactions
    ADD COLUMN IF NOT EXISTS description TEXT;

  ALTER TABLE transactions
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;

  ALTER TABLE transactions
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;

  -- Safe to enforce NOT NULL now that NULL, orphan, and constraint preflight checks passed
  ALTER TABLE transactions
    ALTER COLUMN user_id SET NOT NULL;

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
      ) = ARRAY['id', 'user_id']
  ) INTO v_has_id_user;

  IF NOT v_has_id_user THEN
    ALTER TABLE transactions
      ADD CONSTRAINT uq_transactions_id_user UNIQUE (id, user_id);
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
  ) INTO v_has_id_user_type;

  IF NOT v_has_id_user_type THEN
    ALTER TABLE transactions
      ADD CONSTRAINT uq_transactions_id_user_type UNIQUE (id, user_id, type);
  END IF;
END $$;

-- 2. Create savings_goals table
CREATE TABLE savings_goals (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name VARCHAR(120) NOT NULL,
  category VARCHAR(100) NOT NULL DEFAULT 'Emergency Fund',
  notes TEXT,
  target_amount NUMERIC(14, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  target_date DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_savings_goals_name_nonempty CHECK (char_length(btrim(name)) > 0),
  CONSTRAINT chk_savings_goals_category_nonempty CHECK (char_length(btrim(category)) > 0),
  CONSTRAINT chk_savings_goals_target_positive CHECK (target_amount > 0),
  CONSTRAINT chk_savings_goals_currency CHECK (currency IN ('NGN', 'USD', 'EUR', 'GBP')),
  CONSTRAINT chk_savings_goals_status CHECK (status IN ('active', 'completed', 'archived')),
  CONSTRAINT uq_savings_goals_id_user_currency UNIQUE (id, user_id, currency)
);

CREATE INDEX idx_savings_goals_user_status ON savings_goals(user_id, status);

-- 3. Create append-only savings_goal_contributions ledger
CREATE TABLE savings_goal_contributions (
  id SERIAL PRIMARY KEY,
  goal_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  entry_type VARCHAR(20) NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  occurred_on DATE NOT NULL,
  note TEXT,
  linked_transaction_id INTEGER,
  linked_tx_type VARCHAR(50),
  reversed_contribution_id INTEGER,
  reversed_entry_type VARCHAR(20),
  fx_rate_to_ngn NUMERIC(18, 8),
  converted_amount_ngn NUMERIC(14, 2),
  fx_source VARCHAR(100),
  fx_captured_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_goal_contrib_linked_tx UNIQUE (linked_transaction_id),
  CONSTRAINT uq_goal_contrib_reversal_target UNIQUE (id, goal_id, user_id, currency, amount, entry_type),
  CONSTRAINT fk_goal_contrib_goal_owner_currency
    FOREIGN KEY (goal_id, user_id, currency)
    REFERENCES savings_goals(id, user_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT fk_goal_contrib_tx_owner_type
    FOREIGN KEY (linked_transaction_id, user_id, linked_tx_type)
    REFERENCES transactions(id, user_id, type)
    ON DELETE RESTRICT,
  CONSTRAINT fk_goal_contrib_reversal_target
    FOREIGN KEY (reversed_contribution_id, goal_id, user_id, currency, amount, reversed_entry_type)
    REFERENCES savings_goal_contributions(id, goal_id, user_id, currency, amount, entry_type)
    ON DELETE RESTRICT,
  CONSTRAINT chk_goal_contrib_entry_type CHECK (entry_type IN ('deposit', 'withdrawal', 'reversal')),
  CONSTRAINT chk_goal_contrib_amount_positive CHECK (amount > 0),
  CONSTRAINT chk_goal_contrib_currency CHECK (currency IN ('NGN', 'USD', 'EUR', 'GBP')),
  CONSTRAINT chk_goal_contrib_reversal_fields CHECK (
    (
      entry_type = 'reversal'
      AND reversed_contribution_id IS NOT NULL
      AND reversed_contribution_id <> id
      AND reversed_entry_type IN ('deposit', 'withdrawal')
      AND linked_transaction_id IS NULL
    )
    OR
    (
      entry_type IN ('deposit', 'withdrawal')
      AND reversed_contribution_id IS NULL
      AND reversed_entry_type IS NULL
    )
  ),
  CONSTRAINT chk_goal_contrib_fx_consistency CHECK (
    (
      linked_transaction_id IS NULL
      AND linked_tx_type IS NULL
      AND fx_rate_to_ngn IS NULL
      AND converted_amount_ngn IS NULL
      AND fx_source IS NULL
      AND fx_captured_at IS NULL
    )
    OR
    (
      linked_transaction_id IS NOT NULL
      AND (
        (entry_type = 'deposit' AND linked_tx_type = 'savings')
        OR (entry_type = 'withdrawal' AND linked_tx_type = 'income')
      )
      AND fx_rate_to_ngn IS NOT NULL AND fx_rate_to_ngn > 0
      AND converted_amount_ngn IS NOT NULL AND converted_amount_ngn > 0
      AND fx_source IS NOT NULL AND char_length(btrim(fx_source)) > 0
      AND fx_captured_at IS NOT NULL
      AND (
        (
          currency = 'NGN'
          AND fx_rate_to_ngn = 1
          AND converted_amount_ngn = amount
          AND fx_source = 'identity_ngn'
        )
        OR
        (
          currency <> 'NGN'
          AND converted_amount_ngn = ROUND(amount * fx_rate_to_ngn, 2)
          AND fx_source <> 'identity_ngn'
        )
      )
    )
  )
);

CREATE UNIQUE INDEX uq_goal_contributions_reversed_id
  ON savings_goal_contributions(reversed_contribution_id)
  WHERE reversed_contribution_id IS NOT NULL;

CREATE INDEX idx_goal_contributions_goal_created
  ON savings_goal_contributions(goal_id, occurred_on, id);

CREATE INDEX idx_goal_contributions_user
  ON savings_goal_contributions(user_id);

-- 4. Mandatory append-only immutability trigger on savings_goal_contributions
CREATE OR REPLACE FUNCTION prevent_goal_contribution_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'savings_goal_contributions is append-only (% is not permitted); record a reversal entry instead.', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_goal_contrib_immutable ON savings_goal_contributions;
CREATE TRIGGER trg_goal_contrib_immutable
  BEFORE UPDATE OR DELETE ON savings_goal_contributions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_goal_contribution_mutation();
