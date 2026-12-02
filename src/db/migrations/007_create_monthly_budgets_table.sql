-- Migration: Create monthly_category_budgets table for monthly spending plan allocations
CREATE TABLE IF NOT EXISTS monthly_category_budgets (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month_key VARCHAR(7) NOT NULL,
    category VARCHAR(100) NOT NULL,
    planned_amount NUMERIC(10, 2) NOT NULL CHECK (planned_amount >= 0),
    currency VARCHAR(10) NOT NULL DEFAULT 'NGN',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, month_key, category)
);

CREATE INDEX IF NOT EXISTS idx_monthly_budgets_user_month ON monthly_category_budgets(user_id, month_key);
