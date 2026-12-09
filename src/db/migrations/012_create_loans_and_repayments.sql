-- Migration 012: Create Loans and Loan Repayments tables

DO $$
BEGIN
  IF to_regclass('public.users') IS NULL THEN
    RAISE EXCEPTION 'Migration 012 aborted: required table public.users does not exist.';
  END IF;

  IF to_regclass('public.loans') IS NOT NULL
     OR to_regclass('public.loan_repayments') IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 012 aborted: loans or loan_repayments already exists.';
  END IF;
END $$;

CREATE TABLE loans (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  loan_type VARCHAR(20) NOT NULL,
  counterparty_name VARCHAR(160),
  principal_amount NUMERIC(14, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
  interest_rate NUMERIC(8, 4) NOT NULL DEFAULT 0,
  start_date DATE NOT NULL,
  due_date DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  notes TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_loan_type CHECK (loan_type IN ('received', 'given')),
  CONSTRAINT chk_loan_principal_positive CHECK (principal_amount > 0),
  CONSTRAINT chk_loan_currency CHECK (currency IN ('NGN', 'USD', 'EUR', 'GBP')),
  CONSTRAINT chk_loan_interest_nonnegative CHECK (interest_rate >= 0),
  CONSTRAINT chk_loan_status CHECK (status IN ('active', 'settled', 'defaulted', 'cancelled', 'archived')),
  CONSTRAINT uq_loans_id_user_currency UNIQUE (id, user_id, currency)
);

CREATE INDEX idx_loans_user_type_status ON loans(user_id, loan_type, status);

CREATE TABLE loan_repayments (
  id SERIAL PRIMARY KEY,
  loan_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL,
  principal_portion NUMERIC(14, 2) NOT NULL,
  interest_portion NUMERIC(14, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  occurred_on DATE NOT NULL,
  note TEXT,
  linked_transaction_id INTEGER,
  linked_tx_type VARCHAR(50),
  is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
  reversed_repayment_id INTEGER,
  reversed_entry_type VARCHAR(20),
  fx_rate_to_ngn NUMERIC(18, 8),
  converted_amount_ngn NUMERIC(14, 2),
  fx_source VARCHAR(100),
  fx_captured_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_loan_repayment_amount_positive CHECK (amount > 0),
  CONSTRAINT chk_loan_repayment_principal_nonnegative CHECK (principal_portion >= 0),
  CONSTRAINT chk_loan_repayment_interest_nonnegative CHECK (interest_portion >= 0),
  CONSTRAINT chk_loan_repayment_sum CHECK (amount = principal_portion + interest_portion),
  CONSTRAINT chk_loan_repayment_currency CHECK (currency IN ('NGN', 'USD', 'EUR', 'GBP')),
  CONSTRAINT fk_loan_repayments_loan_owner_currency
    FOREIGN KEY (loan_id, user_id, currency)
    REFERENCES loans(id, user_id, currency)
    ON DELETE RESTRICT
);

CREATE INDEX idx_loan_repayments_loan_date ON loan_repayments(loan_id, occurred_on, id);
CREATE INDEX idx_loan_repayments_user ON loan_repayments(user_id);
