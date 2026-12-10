export * from "./transaction.js";

export interface Category {
  id: string;
  name: string;
  type: "income" | "expense" | "savings";
}

export const defaultCategories: Category[] = [
  { id: "1", name: "Salary", type: "income" },
  { id: "2", name: "Freelance", type: "income" },
  { id: "3", name: "Investments", type: "income" },
  { id: "4", name: "Food", type: "expense" },
  { id: "5", name: "Transportation", type: "expense" },
  { id: "6", name: "Housing", type: "expense" },
  { id: "7", name: "Utilities", type: "expense" },
  { id: "8", name: "Entertainment", type: "expense" },
  { id: "9", name: "Emergency Fund", type: "savings" },
  { id: "10", name: "Retirement", type: "savings" },
  { id: "11", name: "Vacation Fund", type: "savings" },
];

export type TransactionIncomeClassification =
  | "earned_income"
  | "reversal_compensation"
  | "goal_withdrawal"
  | "unclassified";

export interface IncomeClassificationSummary {
  ordinary_earned_income: number;
  reversal_compensation_income: number;
  goal_withdrawal_income: number;
  unclassified_income: number;
  total_income_cashflow: number;
  earned_income_count: number;
  reversal_compensation_count: number;
  goal_withdrawal_count: number;
  unclassified_income_count: number;
}

export interface Transaction {
  id: string;
  user_id: string;
  type: "income" | "expense" | "savings";
  category?: string;
  amount: number;
  date: string;
  description: string;
  created_at: string;
  updated_at: string;
  is_reversal_compensation?: boolean | null;
  is_goal_withdrawal?: boolean | null;
  reversal_contribution_id?: number | null;
  withdrawal_contribution_id?: number | null;
  reversed_goal_id?: number | null;
  withdrawal_goal_id?: number | null;
  income_classification?: TransactionIncomeClassification | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterCredentials extends LoginCredentials {
  name: string;
}

export interface AuthContextType {
  user: User | null;
  login: (credentials: LoginCredentials) => Promise<void>;
  register: (credentials: RegisterCredentials) => Promise<void>;
  logout: () => void;
}

export interface TransactionContextType {
  transactions: Transaction[];
  addTransaction: (
    transaction: Omit<Transaction, "id" | "created_at" | "updated_at">
  ) => Promise<void>;
  deleteTransaction?: (id: string) => Promise<void>;
  loading: boolean;
  error: string | null;
}

export interface Notification {
  id: number;
  user_id: number;
  message: string;
  reply?: string | null;
  created_at: string;
  replied_at?: string | null;
  read: boolean;
}

export interface UserLimit {
  id: number;
  user_id: number;
  daily_limit: number | null;
  monthly_limit: number | null;
  daily_limit_enabled: boolean;
  monthly_limit_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateUserLimitRequest {
  daily_limit?: number | null;
  monthly_limit?: number | null;
  daily_limit_enabled?: boolean;
  monthly_limit_enabled?: boolean;
}

export type SupportedCurrency = "NGN" | "USD" | "EUR" | "GBP";

export type BudgetStatus = "normal" | "approaching" | "exceeded";

export interface MonthlyBudget {
  id: number;
  user_id: number;
  month_key: string;
  category: string;
  planned_amount: number;
  currency: SupportedCurrency | string;
  created_at: string;
  updated_at: string;
}

export interface CreateMonthlyBudgetRequest {
  month_key: string;
  category: string;
  planned_amount: number;
  currency?: SupportedCurrency;
}

export interface UpdateMonthlyBudgetRequest {
  planned_amount?: number;
  currency?: SupportedCurrency;
}

export interface CategorySpendingAggregation {
  categoryKey: string;
  category: string;
  actualAmount: number;
  actualMinor: number;
  transactionCount: number;
}

export interface CategoryBudgetSummary {
  budget: MonthlyBudget;
  category: string;
  plannedAmount: number | null;
  actualAmount: number | null;
  remainingAmount: number | null;
  utilization: number | null;
  isZeroPlannedWithSpend: boolean;
  status: BudgetStatus | null;
  transactionCount: number;
  conversionUnavailable: boolean;
}

export interface UnbudgetedCategorySummary {
  category: string;
  actualAmount: number | null;
  transactionCount: number;
  conversionUnavailable: boolean;
}

export interface MonthlyBudgetSummary {
  monthKey: string;
  displayCurrency: SupportedCurrency;
  totalPlanned: number | null;
  totalActualSpending: number | null;
  budgetedActualSpending: number | null;
  unbudgetedActualSpending: number | null;
  remainingBudget: number | null;
  overallUtilization: number | null;
  overallIsZeroPlannedWithSpend: boolean;
  overallStatus: BudgetStatus | null;
  categories: CategoryBudgetSummary[];
  unbudgetedCategories: UnbudgetedCategorySummary[];
  hasUnavailableConversion: boolean;
}

// ============================================================================
// Stage 4 Domain Types: Savings Goals & Upcoming Expenses
// ============================================================================

export type SavingsGoalStatus = "active" | "completed" | "archived";

export type SavingsGoalContributionType = "deposit" | "withdrawal";

export type SavingsGoalContributionEntryType =
  | "deposit"
  | "withdrawal"
  | "reversal";

export interface SavingsGoal {
  id: number;
  user_id: number;
  name: string;
  category: string;
  target_amount: number;
  currency: SupportedCurrency | string;
  target_date: string | null;
  status: SavingsGoalStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateSavingsGoalRequest {
  name: string;
  category?: string;
  target_amount: number;
  currency?: SupportedCurrency;
  target_date?: string | null;
  notes?: string | null;
}

export interface UpdateSavingsGoalRequest {
  name?: string;
  category?: string;
  target_amount?: number;
  currency?: SupportedCurrency;
  target_date?: string | null;
  status?: SavingsGoalStatus;
  notes?: string | null;
}

export interface SavingsGoalContribution {
  id: number;
  goal_id: number;
  user_id: number;
  entry_type: SavingsGoalContributionType;
  amount: number;
  occurred_on: string;
  note: string | null;
  linked_transaction_id: number | null;
  created_at: string;
}

export interface SavingsGoalContributionLedgerEntry {
  id: number;
  goal_id: number;
  user_id: number;
  entry_type: SavingsGoalContributionEntryType;
  amount: number;
  currency: SupportedCurrency | string;
  occurred_on: string;
  note: string | null;
  linked_transaction_id: number | null;
  linked_tx_type: "savings" | "income" | null;
  reversed_contribution_id: number | null;
  reversed_entry_type: SavingsGoalContributionType | null;
  reversal_transaction_id?: number | null;
  reversal_tx_type?: "income" | "savings" | null;
  fx_rate_to_ngn: number | null;
  converted_amount_ngn: number | null;
  fx_source: string | null;
  fx_captured_at: string | null;
  created_at: string;
  is_reversed?: boolean;
}

export interface CreateSavingsGoalContributionRequest {
  entry_type: SavingsGoalContributionType;
  amount: number;
  currency?: SupportedCurrency;
  occurred_on?: string;
  note?: string | null;
  record_transaction?: boolean;
  confirm_fx_conversion?: boolean;
  fx_rate_to_ngn?: number;
  fx_source?: string;
  converted_amount_ngn?: number;
  transaction_amount_ngn?: number;
}

export type ContributionBalanceUnavailableReason =
  | "withdrawals_exceed_deposits"
  | "invalid_ledger";

export interface ContributionBalanceResult {
  available: boolean;
  current_amount: number;
  total_deposits: number;
  total_withdrawals: number;
  contribution_count: number;
  deposit_count: number;
  withdrawal_count: number;
  unavailable_reason: ContributionBalanceUnavailableReason | null;
}

export type GoalProgressUnavailableReason =
  | "invalid_target_amount"
  | "invalid_currency"
  | "invalid_ledger"
  | "withdrawals_exceed_deposits";

export interface SavingsGoalProgressResult {
  available: boolean;
  goal_id: number;
  currency: string;
  target_amount: number;
  current_amount: number;
  total_deposits: number;
  total_withdrawals: number;
  remaining_to_target: number;
  progress_percentage: number | null;
  is_goal_reached: boolean;
  contribution_count: number;
  is_archived: boolean;
  unavailable_reason: GoalProgressUnavailableReason | null;
}

export type WithdrawalValidationErrorCode =
  | "invalid_amount"
  | "non_positive_amount"
  | "invalid_balance"
  | "exceeds_balance"
  | "goal_completed"
  | "goal_archived";

export interface WithdrawalValidationResult {
  valid: boolean;
  requested_amount: number | null;
  available_balance: number | null;
  remaining_balance_after: number | null;
  error_code: WithdrawalValidationErrorCode | null;
  error: string | null;
}

export type SuggestedMonthlyContributionUnavailableReason =
  | "missing_target_date"
  | "invalid_target_date"
  | "invalid_reference_date"
  | "past_target_date"
  | "goal_already_reached"
  | "goal_archived"
  | "invalid_target_amount"
  | "invalid_currency"
  | "invalid_ledger"
  | "negative_goal_balance";

export interface SuggestedMonthlyContributionResult {
  available: boolean;
  is_estimate: true;
  currency: string;
  remaining_to_target: number;
  remaining_months: number | null;
  suggested_monthly_amount: number | null;
  target_date: string | null;
  unavailable_reason: SuggestedMonthlyContributionUnavailableReason | null;
  message: string | null;
}

export interface CurrencyGoalTotal {
  currency: string;
  goal_count: number;
  active_goal_count: number;
  completed_goal_count: number;
  archived_goal_count: number;
  total_target: number;
  total_current: number;
  total_remaining: number;
}

export type CurrencyConversionUnavailableReason =
  | "invalid_currency"
  | "invalid_amount"
  | "missing_exchange_rate";

export interface ConvertedAmountResult {
  available: boolean;
  amount: number | null;
  from_currency: string;
  to_currency: string;
  rate: number | null;
  unavailable_reason: CurrencyConversionUnavailableReason | null;
}

export interface SavingsGoalsCurrencySummary {
  by_currency: CurrencyGoalTotal[];
  has_multiple_currencies: boolean;
  display_currency: SupportedCurrency | null;
  total_target_converted: number | null;
  total_current_converted: number | null;
  total_remaining_converted: number | null;
  conversion_unavailable: boolean;
  unavailable_reason: CurrencyConversionUnavailableReason | null;
}

export type UpcomingExpenseStatus = "pending" | "paid" | "skipped" | "cancelled";

export type UpcomingExpenseDisplayState =
  | "paid"
  | "skipped"
  | "cancelled"
  | "overdue"
  | "due_today"
  | "due_soon"
  | "upcoming";

export type RecurrenceFrequency =
  | "weekly"
  | "biweekly"
  | "monthly"
  | "quarterly"
  | "yearly";

export interface UpcomingExpense {
  id: number;
  user_id: number;
  recurrence_rule_id: number | null;
  title: string;
  category: string;
  amount: number;
  currency: SupportedCurrency | string;
  due_date: string;
  status: UpcomingExpenseStatus;
  linked_transaction_id: number | null;
  linked_tx_type?: "expense" | null;
  paid_fx_rate_to_ngn?: number | null;
  paid_amount_ngn?: number | null;
  fx_source?: string | null;
  fx_captured_at?: string | null;
  paid_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface RecurringExpenseRule {
  id: number;
  user_id: number;
  title: string;
  category: string;
  amount: number;
  currency: SupportedCurrency | string;
  frequency: RecurrenceFrequency;
  interval_count: number;
  anchor_day: number | null;
  next_due_date: string;
  end_date: string | null;
  is_active: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export type UpcomingExpenseDueStatusUnavailableReason =
  | "invalid_due_date"
  | "invalid_reference_date"
  | "invalid_status";

export interface UpcomingExpenseDueStatusResult {
  available: boolean;
  display_state: UpcomingExpenseDisplayState | null;
  days_until_due: number | null;
  is_overdue: boolean;
  is_due_today: boolean;
  is_due_soon: boolean;
  due_date: string | null;
  reference_date: string | null;
  unavailable_reason: UpcomingExpenseDueStatusUnavailableReason | null;
}

export interface CurrencyCommitmentTotal {
  currency: string;
  total_amount: number;
  current_month_pending_amount: number;
  overdue_pending_amount: number;
  expense_count: number;
  current_month_count: number;
  overdue_count: number;
}

export type MonthlyCommitmentsUnavailableReason =
  | "invalid_month_key"
  | "invalid_reference_date";

export interface MonthlyCommitmentsSummary {
  available: boolean;
  month_key: string;
  include_overdue: boolean;
  totals_by_currency: CurrencyCommitmentTotal[];
  has_multiple_currencies: boolean;
  display_currency: SupportedCurrency | null;
  converted_total_amount: number | null;
  conversion_unavailable: boolean;
  conversion_unavailable_reason: CurrencyConversionUnavailableReason | null;
  excluded_invalid_date_count: number;
  unavailable_reason: MonthlyCommitmentsUnavailableReason | null;
}

export type RecurrenceNextDateUnavailableReason =
  | "inactive_rule"
  | "invalid_frequency"
  | "invalid_interval_count"
  | "invalid_current_date"
  | "invalid_end_date"
  | "invalid_anchor_day"
  | "past_end_date"
  | "exceeds_end_date";

export interface RecurrenceNextDateResult {
  available: boolean;
  next_due_date: string | null;
  anchor_day_used: number | null;
  was_clamped: boolean;
  unavailable_reason: RecurrenceNextDateUnavailableReason | null;
}

export type UpcomingExpenseSettlementAction = "paid" | "skipped";

export type RecurrenceSettlementUnavailableReason =
  | "invalid_rule"
  | "inactive_rule"
  | "invalid_occurrence"
  | "rule_occurrence_mismatch"
  | "occurrence_already_settled"
  | "invalid_action"
  | "missing_linked_transaction"
  | "invalid_paid_at"
  | "unexpected_linked_transaction"
  | "invalid_frequency"
  | "invalid_interval_count"
  | "invalid_current_date"
  | "invalid_end_date"
  | "invalid_anchor_day"
  | "past_end_date";

export interface SettleRecurringOccurrenceInput {
  action: UpcomingExpenseSettlementAction;
  linked_transaction_id?: number | null;
  paid_at?: string | null;
}

export interface RecurringSettlementResult {
  available: boolean;
  action: UpcomingExpenseSettlementAction | null;
  settled_occurrence: UpcomingExpense | null;
  updated_rule: RecurringExpenseRule | null;
  reached_end_date: boolean;
  should_generate_next_occurrence: boolean;
  next_occurrence_due_date: string | null;
  creates_financial_transaction: boolean;
  affects_safe_to_spend: boolean;
  unavailable_reason: RecurrenceSettlementUnavailableReason | null;
}

export type LoanType = "received" | "given";
export type LoanStatus = "active" | "settled" | "defaulted" | "cancelled" | "archived";

export interface Loan {
  id: number;
  user_id: number;
  loan_type: LoanType;
  counterparty_name: string | null;
  principal_amount: number;
  currency: SupportedCurrency;
  interest_rate: number;
  start_date: string;
  due_date: string | null;
  status: LoanStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoanRepayment {
  id: number;
  loan_id: number;
  user_id: number;
  amount: number;
  principal_portion: number;
  interest_portion: number;
  currency: SupportedCurrency;
  occurred_on: string;
  note: string | null;
  linked_transaction_id: number | null;
  linked_tx_type: string | null;
  is_reversed: boolean;
  reversed_repayment_id: number | null;
  reversed_entry_type: string | null;
  fx_rate_to_ngn: number | null;
  converted_amount_ngn: number | null;
  fx_source: string | null;
  fx_captured_at: string | null;
  created_at: string;
}

export interface LoanBalanceResult {
  principal_amount: number;
  total_principal_repaid: number;
  total_interest_paid: number;
  outstanding_principal: number;
  is_fully_repaid: boolean;
  repayment_count: number;
}

export interface LoanWithBalance {
  loan: Loan;
  balance: LoanBalanceResult;
}

export interface LoanListParams {
  loan_type?: LoanType;
  status?: LoanStatus;
}

export interface CreateLoanRequest {
  loan_type: LoanType;
  counterparty_name?: string | null;
  principal_amount: number;
  currency?: SupportedCurrency;
  interest_rate?: number;
  start_date?: string;
  due_date?: string | null;
  notes?: string | null;
  record_transaction?: boolean;
}

export interface UpdateLoanRequest {
  counterparty_name?: string | null;
  due_date?: string | null;
  interest_rate?: number;
  status?: LoanStatus;
  notes?: string | null;
}

export interface CreateLoanRepaymentRequest {
  amount: number;
  principal_portion: number;
  interest_portion: number;
  occurred_on?: string;
  note?: string | null;
  record_transaction?: boolean;
}

export interface LoanDetailResponse {
  loan: Loan;
  balance: LoanBalanceResult;
  repayments: LoanRepayment[];
}

export interface CreateLoanRepaymentResponse {
  repayment: LoanRepayment;
  loan: Loan;
  balance: LoanBalanceResult;
}

export interface ReverseLoanRepaymentResponse {
  reversal: LoanRepayment;
  loan: Loan;
  balance: LoanBalanceResult;
}

