-- Migration: Add category column to transactions table
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS category VARCHAR(100) DEFAULT 'Uncategorized';
CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category);
