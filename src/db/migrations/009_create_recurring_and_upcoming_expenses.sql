-- Migration 009: Create Recurring Expense Rules & Upcoming Expense Instances

-- 1. Explicit prerequisite checks for Migration 008 schema
DO $$
DECLARE
  v_tx_user_id_not_null BOOLEAN;
  v_has_id_user BOOLEAN;
  v_has_id_user_type BOOLEAN;
BEGIN
  IF to_regclass('public.users') IS NULL OR to_regclass('public.transactions') IS NULL THEN
    RAISE EXCEPTION 'Migration 009 aborted: users and transactions tables must exist.';
  END IF;

  IF to_regclass('public.savings_goals') IS NULL
     OR to_regclass('public.savings_goal_contributions') IS NULL THEN
    RAISE EXCEPTION 'Migration 009 aborted: migration 008 prerequisite tables (savings_goals, savings_goal_contributions) are missing.';
  END IF;

  IF to_regclass('public.recurring_expense_rules') IS NOT NULL
     OR to_regclass('public.upcoming_expenses') IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 009 aborted: recurring_expense_rules or upcoming_expenses already exists prior to applying migration 009.';
  END IF;

  SELECT a.attnotnull INTO v_tx_user_id_not_null
  FROM pg_attribute a
  WHERE a.attrelid = 'public.transactions'::regclass
    AND a.attname = 'user_id'
    AND NOT a.attisdropped;

  IF COALESCE(v_tx_user_id_not_null, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Migration 009 aborted: transactions.user_id must be NOT NULL (apply migration 008 first).';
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
      ) = ARRAY['id', 'user_id']
  ) INTO v_has_id_user;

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

  IF NOT v_has_id_user OR NOT v_has_id_user_type THEN
    RAISE EXCEPTION 'Migration 009 aborted: non-deferrable transactions composite unique constraints on (id, user_id) and (id, user_id, type) are required.';
  END IF;
END $$;

-- 2. Create recurring_expense_rules table
CREATE TABLE recurring_expense_rules (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title VARCHAR(160) NOT NULL,
  category VARCHAR(100) NOT NULL DEFAULT 'Uncategorized',
  amount NUMERIC(14, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  frequency VARCHAR(20) NOT NULL,
  interval_count INTEGER NOT NULL DEFAULT 1,
  anchor_day INTEGER,
  next_due_date DATE NOT NULL,
  end_date DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_recurring_rules_title_nonempty CHECK (char_length(btrim(title)) > 0),
  CONSTRAINT chk_recurring_rules_category_nonempty CHECK (char_length(btrim(category)) > 0),
  CONSTRAINT chk_recurring_rules_amount_positive CHECK (amount > 0),
  CONSTRAINT chk_recurring_rules_currency CHECK (currency IN ('NGN', 'USD', 'EUR', 'GBP')),
  CONSTRAINT chk_recurring_rules_frequency CHECK (frequency IN ('weekly', 'biweekly', 'monthly', 'quarterly', 'yearly')),
  CONSTRAINT chk_recurring_rules_interval CHECK (interval_count >= 1),
  CONSTRAINT chk_recurring_anchor_day CHECK (
    (frequency IN ('weekly', 'biweekly') AND anchor_day IS NULL)
    OR
    (frequency IN ('monthly', 'quarterly', 'yearly') AND anchor_day BETWEEN 1 AND 31)
  ),
  CONSTRAINT chk_recurring_end_date CHECK (end_date IS NULL OR end_date >= next_due_date),
  CONSTRAINT uq_recurring_rules_id_user UNIQUE (id, user_id)
);

CREATE INDEX idx_recurring_rules_user_active
  ON recurring_expense_rules(user_id, is_active, next_due_date);

-- 3. Create upcoming_expenses table
CREATE TABLE upcoming_expenses (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recurrence_rule_id INTEGER,
  title VARCHAR(160) NOT NULL,
  category VARCHAR(100) NOT NULL DEFAULT 'Uncategorized',
  amount NUMERIC(14, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  due_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  linked_transaction_id INTEGER,
  linked_tx_type VARCHAR(50),
  paid_fx_rate_to_ngn NUMERIC(18, 8),
  paid_amount_ngn NUMERIC(14, 2),
  fx_source VARCHAR(100),
  fx_captured_at TIMESTAMP WITH TIME ZONE,
  paid_at TIMESTAMP WITH TIME ZONE,
  notes TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_upcoming_expenses_linked_tx UNIQUE (linked_transaction_id),
  CONSTRAINT fk_upcoming_rule_owner
    FOREIGN KEY (recurrence_rule_id, user_id)
    REFERENCES recurring_expense_rules(id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_upcoming_tx_owner_type
    FOREIGN KEY (linked_transaction_id, user_id, linked_tx_type)
    REFERENCES transactions(id, user_id, type)
    ON DELETE RESTRICT,
  CONSTRAINT chk_upcoming_expenses_title_nonempty CHECK (char_length(btrim(title)) > 0),
  CONSTRAINT chk_upcoming_expenses_category_nonempty CHECK (char_length(btrim(category)) > 0),
  CONSTRAINT chk_upcoming_expenses_amount_positive CHECK (amount > 0),
  CONSTRAINT chk_upcoming_expenses_currency CHECK (currency IN ('NGN', 'USD', 'EUR', 'GBP')),
  CONSTRAINT chk_upcoming_expenses_status CHECK (status IN ('pending', 'paid', 'skipped', 'cancelled')),
  CONSTRAINT chk_upcoming_paid_fx_consistency CHECK (
    (
      status <> 'paid'
      AND linked_transaction_id IS NULL
      AND linked_tx_type IS NULL
      AND paid_at IS NULL
      AND paid_fx_rate_to_ngn IS NULL
      AND paid_amount_ngn IS NULL
      AND fx_source IS NULL
      AND fx_captured_at IS NULL
    )
    OR
    (
      status = 'paid'
      AND linked_transaction_id IS NOT NULL
      AND linked_tx_type = 'expense'
      AND paid_at IS NOT NULL
      AND paid_fx_rate_to_ngn IS NOT NULL AND paid_fx_rate_to_ngn > 0
      AND paid_amount_ngn IS NOT NULL AND paid_amount_ngn > 0
      AND fx_source IS NOT NULL AND char_length(btrim(fx_source)) > 0
      AND fx_captured_at IS NOT NULL
      AND (
        (
          currency = 'NGN'
          AND paid_fx_rate_to_ngn = 1
          AND paid_amount_ngn = amount
          AND fx_source = 'identity_ngn'
        )
        OR
        (
          currency <> 'NGN'
          AND paid_amount_ngn = ROUND(amount * paid_fx_rate_to_ngn, 2)
          AND fx_source <> 'identity_ngn'
        )
      )
    )
  )
);

CREATE UNIQUE INDEX uq_upcoming_expenses_rule_due_date
  ON upcoming_expenses(recurrence_rule_id, due_date)
  WHERE recurrence_rule_id IS NOT NULL;

CREATE INDEX idx_upcoming_expenses_user_status_due
  ON upcoming_expenses(user_id, status, due_date);
