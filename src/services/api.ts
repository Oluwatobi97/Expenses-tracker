import {
  ContributionBalanceResult,
  CreateMonthlyBudgetRequest,
  CreateSavingsGoalContributionRequest,
  CreateSavingsGoalRequest,
  CreateLoanRequest,
  CreateLoanRepaymentRequest,
  LoanDetailResponse,
  CreateLoanRepaymentResponse,
  LoanListParams,
  LoanWithBalance,
  MonthlyBudget,
  MonthlyCommitmentsSummary,
  RecurrenceFrequency,
  RecurringExpenseRule,
  ReverseLoanRepaymentResponse,
  SavingsGoal,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalProgressResult,
  SavingsGoalsCurrencySummary,
  SavingsGoalStatus,
  SupportedCurrency,
  Transaction,
  UpcomingExpense,
  UpcomingExpenseSettlementAction,
  UpcomingExpenseStatus,
  UpdateMonthlyBudgetRequest,
  UpdateSavingsGoalRequest,
  UpdateLoanRequest,
  User,
} from "../types/index.js";
import { getAuthHeaders } from "../utils/authHeaders.js";
import { Stage4ErrorCode } from "../utils/stage4Errors.js";

const API_URL =
  (import.meta as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL ||
  "/api";

export class ApiError extends Error {
  readonly status: number;
  readonly errorCode?: Stage4ErrorCode | string;

  constructor(
    message: string,
    status: number,
    errorCode?: Stage4ErrorCode | string
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errorCode = errorCode;
  }
}

export interface SavingsGoalWithProgress {
  goal: SavingsGoal;
  progress: SavingsGoalProgressResult;
}

export interface GoalContributionsOverview {
  goal: SavingsGoal;
  contributions: SavingsGoalContributionLedgerEntry[];
  balance: ContributionBalanceResult;
  progress: SavingsGoalProgressResult;
}

export interface SavingsGoalCashFlowTransaction {
  id: number;
  user_id: number;
  type: "savings" | "income";
  amount: number;
  date: string;
  description: string;
  category: string;
  is_goal_withdrawal: boolean;
  income_classification: "goal_withdrawal" | null;
}

export interface CreateContributionResult {
  contribution: SavingsGoalContributionLedgerEntry;
  transaction: SavingsGoalCashFlowTransaction | null;
  progress: SavingsGoalProgressResult;
}

export interface ReversalCashFlowTransaction {
  id: number;
  user_id: number;
  type: "income" | "savings";
  amount: number;
  date: string;
  description: string;
  category: string;
  is_reversal_compensation: true;
  income_classification: "reversal_compensation" | null;
}

export interface ReverseContributionResult {
  reversal: SavingsGoalContributionLedgerEntry;
  reversed_contribution: SavingsGoalContributionLedgerEntry;
  compensating_transaction: ReversalCashFlowTransaction | null;
  progress: SavingsGoalProgressResult;
}

export interface ReverseSavingsGoalContributionRequest {
  note?: string | null;
  occurred_on?: string;
}

export interface SavingsGoalListParams {
  status?: SavingsGoalStatus;
  include_archived?: boolean;
}

export interface SavingsGoalSummaryParams {
  display_currency?: SupportedCurrency;
  include_archived?: boolean;
}

export interface UpcomingExpenseListParams {
  status?: UpcomingExpenseStatus;
  recurrence_rule_id?: number;
}

export interface MonthlyCommitmentsParams {
  month: string;
  include_overdue?: boolean;
  reference_date?: string;
  display_currency?: SupportedCurrency;
}

export interface CreateUpcomingExpenseRequest {
  title: string;
  category?: string;
  amount: number;
  currency?: SupportedCurrency;
  due_date: string;
  notes?: string | null;
}

export interface UpdateUpcomingExpenseRequest {
  title?: string;
  category?: string;
  amount?: number;
  currency?: SupportedCurrency;
  due_date?: string;
  notes?: string | null;
}

export interface PayUpcomingExpenseRequest {
  confirm_fx_conversion?: boolean;
  fx_rate_to_ngn?: number;
  fx_source?: string;
  converted_amount_ngn?: number;
  paid_amount_ngn?: number;
  paid_at?: string;
}

export interface UpcomingExpenseCashFlowTransaction {
  id: number;
  user_id: number;
  type: "expense";
  amount: number;
  date: string;
  description: string;
  category: string;
}

export interface SettleUpcomingExpenseResult {
  action: UpcomingExpenseSettlementAction;
  occurrence: UpcomingExpense;
  transaction: UpcomingExpenseCashFlowTransaction | null;
  rule: RecurringExpenseRule | null;
  next_occurrence: UpcomingExpense | null;
  reached_end_date: boolean;
  creates_financial_transaction: boolean;
  affects_safe_to_spend: boolean;
}

export interface RecurringExpenseListParams {
  is_active?: boolean;
}

export interface CreateRecurringExpenseRuleRequest {
  title: string;
  category?: string;
  amount: number;
  currency?: SupportedCurrency;
  frequency: RecurrenceFrequency;
  interval_count?: number;
  anchor_day?: number | null;
  next_due_date: string;
  end_date?: string | null;
  notes?: string | null;
  create_initial_occurrence?: boolean;
}

export interface CreateRecurringRuleResult {
  rule: RecurringExpenseRule;
  initial_occurrence: UpcomingExpense | null;
}

export interface RecurringExpenseRuleDetail {
  rule: RecurringExpenseRule;
  occurrences: UpcomingExpense[];
}

export interface UpdateRecurringExpenseRuleRequest {
  title?: string;
  category?: string;
  amount?: number;
  currency?: SupportedCurrency;
  frequency?: RecurrenceFrequency;
  interval_count?: number;
  anchor_day?: number | null;
  next_due_date?: string;
  end_date?: string | null;
  notes?: string | null;
}

export interface ResumeRecurringExpenseRuleRequest {
  next_due_date?: string;
  reference_date?: string;
}

export interface ResumeRecurringRuleResult {
  rule: RecurringExpenseRule;
  occurrence: UpcomingExpense | null;
  occurrence_created: boolean;
}

function encodePathId(id: number | string): string {
  return encodeURIComponent(String(id));
}

function buildQueryString(
  params: Record<string, string | number | boolean | undefined | null>
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : "";
}

async function parseErrorResponse(
  response: Response,
  fallbackMessage: string
): Promise<{ message: string; errorCode?: string }> {
  try {
    const contentType = response.headers.get("content-type") || "";
    const raw = await response.text();
    const trimmed = raw.trim();
    if (!trimmed) {
      return { message: fallbackMessage };
    }
    const isJsonContentType = contentType.includes("application/json");
    const looksLikeJson = trimmed.startsWith("{") || trimmed.startsWith("[");

    if (isJsonContentType || looksLikeJson) {
      try {
        const parsed = JSON.parse(trimmed) as {
          message?: unknown;
          error?: unknown;
          error_code?: unknown;
        };
        const errorCode =
          typeof parsed?.error_code === "string" && parsed.error_code.trim()
            ? parsed.error_code.trim()
            : undefined;
        if (typeof parsed?.message === "string" && parsed.message.trim()) {
          return { message: parsed.message.trim(), errorCode };
        }
        if (typeof parsed?.error === "string" && parsed.error.trim()) {
          return { message: parsed.error.trim(), errorCode };
        }
        if (errorCode) {
          return { message: fallbackMessage, errorCode };
        }
      } catch {
        // Fall through to non-json handling
      }
    }

    if (trimmed.startsWith("<") || contentType.includes("text/html")) {
      return { message: fallbackMessage };
    }
    return { message: trimmed || fallbackMessage };
  } catch {
    // Ignore stream read failures and fall back to default error message
  }
  return { message: fallbackMessage };
}

async function requestJson<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    fallbackError: string;
  }
): Promise<T> {
  const hasBody = options.body !== undefined;
  const response = await fetch(`${API_URL}${path}`, {
    method: options.method || "GET",
    headers: getAuthHeaders(hasBody),
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    const { message, errorCode } = await parseErrorResponse(
      response,
      options.fallbackError
    );
    throw new ApiError(message, response.status, errorCode);
  }

  const contentType = response.headers.get("content-type") || "";
  const raw = await response.text();
  const trimmed = raw.trim();

  if (!trimmed) {
    throw new ApiError(options.fallbackError, response.status);
  }

  const isJsonContentType = contentType.includes("application/json");
  const looksLikeJson = trimmed.startsWith("{") || trimmed.startsWith("[");

  if (isJsonContentType || looksLikeJson) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new ApiError("Invalid JSON response from server", response.status);
    }
  }

  if (trimmed.startsWith("<") || contentType.includes("text/html")) {
    throw new ApiError(
      `Unexpected HTML response from server (status ${response.status})`,
      response.status
    );
  }

  throw new ApiError(trimmed || options.fallbackError, response.status);
}

export const api = {
  // Transaction endpoints
  async getTransactions(userId: number): Promise<Transaction[]> {
    const response = await fetch(`${API_URL}/transactions/${userId}`, {
      headers: getAuthHeaders(false),
    });
    if (!response.ok) {
      throw new Error("Failed to fetch transactions");
    }
    return response.json();
  },

  async createTransaction(
    transaction: Omit<Transaction, "id" | "created_at" | "updated_at">
  ): Promise<Transaction> {
    const response = await fetch(`${API_URL}/transactions`, {
      method: "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(transaction),
    });
    if (!response.ok) {
      throw new Error("Failed to create transaction");
    }
    return response.json();
  },

  // Monthly Spending Plan (Budget) endpoints
  async getMonthlyBudgets(monthKey: string): Promise<MonthlyBudget[]> {
    const data = await requestJson<{ budgets: MonthlyBudget[] }>(
      `/budgets?month=${encodeURIComponent(monthKey)}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch monthly budgets",
      }
    );
    return Array.isArray(data?.budgets) ? data.budgets : [];
  },

  async createMonthlyBudget(
    payload: CreateMonthlyBudgetRequest
  ): Promise<MonthlyBudget> {
    const data = await requestJson<{ budget: MonthlyBudget }>("/budgets", {
      method: "POST",
      body: payload,
      fallbackError: "Failed to create monthly budget",
    });
    if (!data?.budget) {
      throw new ApiError("Invalid budget response from server", 500);
    }
    return data.budget;
  },

  async updateMonthlyBudget(
    budgetId: number,
    payload: UpdateMonthlyBudgetRequest
  ): Promise<MonthlyBudget> {
    const data = await requestJson<{ budget: MonthlyBudget }>(
      `/budgets/${encodePathId(budgetId)}`,
      {
        method: "PUT",
        body: payload,
        fallbackError: "Failed to update monthly budget",
      }
    );
    if (!data?.budget) {
      throw new ApiError("Invalid budget response from server", 500);
    }
    return data.budget;
  },

  async deleteMonthlyBudget(budgetId: number): Promise<{ message: string }> {
    const data = await requestJson<{ message?: string }>(
      `/budgets/${encodePathId(budgetId)}`,
      {
        method: "DELETE",
        fallbackError: "Failed to delete monthly budget",
      }
    );
    return {
      message: data?.message || "Monthly budget deleted successfully",
    };
  },

  // Stage 4: Savings Goals endpoints
  async getSavingsGoals(
    params?: SavingsGoalListParams
  ): Promise<SavingsGoalWithProgress[]> {
    const qs = buildQueryString({
      status: params?.status,
      include_archived: params?.include_archived,
    });
    const data = await requestJson<{ goals: SavingsGoalWithProgress[] }>(
      `/savings-goals${qs}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch savings goals",
      }
    );
    return Array.isArray(data?.goals) ? data.goals : [];
  },

  async getSavingsGoalsSummary(
    params?: SavingsGoalSummaryParams
  ): Promise<SavingsGoalsCurrencySummary> {
    const qs = buildQueryString({
      display_currency: params?.display_currency,
      include_archived: params?.include_archived,
    });
    const data = await requestJson<{ summary: SavingsGoalsCurrencySummary }>(
      `/savings-goals/summary${qs}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch savings goals summary",
      }
    );
    if (!data?.summary) {
      throw new ApiError("Invalid savings goals summary response from server", 500);
    }
    return data.summary;
  },

  async createSavingsGoal(
    payload: CreateSavingsGoalRequest
  ): Promise<SavingsGoalWithProgress> {
    const data = await requestJson<SavingsGoalWithProgress>("/savings-goals", {
      method: "POST",
      body: payload,
      fallbackError: "Failed to create savings goal",
    });
    if (!data?.goal || !data?.progress) {
      throw new ApiError("Invalid savings goal response from server", 500);
    }
    return data;
  },

  async getSavingsGoal(goalId: number): Promise<GoalContributionsOverview> {
    const data = await requestJson<GoalContributionsOverview>(
      `/savings-goals/${encodePathId(goalId)}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch savings goal",
      }
    );
    if (!data?.goal || !data?.progress || !data?.balance) {
      throw new ApiError("Invalid savings goal detail response from server", 500);
    }
    return {
      ...data,
      contributions: Array.isArray(data.contributions) ? data.contributions : [],
    };
  },

  async updateSavingsGoal(
    goalId: number,
    payload: UpdateSavingsGoalRequest,
    method: "PUT" | "PATCH" = "PUT"
  ): Promise<SavingsGoalWithProgress> {
    const data = await requestJson<SavingsGoalWithProgress>(
      `/savings-goals/${encodePathId(goalId)}`,
      {
        method,
        body: payload,
        fallbackError: "Failed to update savings goal",
      }
    );
    if (!data?.goal || !data?.progress) {
      throw new ApiError("Invalid savings goal response from server", 500);
    }
    return data;
  },

  async patchSavingsGoal(
    goalId: number,
    payload: UpdateSavingsGoalRequest
  ): Promise<SavingsGoalWithProgress> {
    return this.updateSavingsGoal(goalId, payload, "PATCH");
  },

  async archiveSavingsGoal(goalId: number): Promise<SavingsGoalWithProgress> {
    const data = await requestJson<SavingsGoalWithProgress>(
      `/savings-goals/${encodePathId(goalId)}/archive`,
      {
        method: "POST",
        fallbackError: "Failed to archive savings goal",
      }
    );
    if (!data?.goal || !data?.progress) {
      throw new ApiError("Invalid savings goal archive response from server", 500);
    }
    return data;
  },

  async deleteSavingsGoal(goalId: number): Promise<{ message: string }> {
    const data = await requestJson<{ message?: string }>(
      `/savings-goals/${encodePathId(goalId)}`,
      {
        method: "DELETE",
        fallbackError: "Failed to delete savings goal",
      }
    );
    return {
      message: data?.message || "Savings goal deleted successfully",
    };
  },

  async getSavingsGoalContributions(
    goalId: number
  ): Promise<GoalContributionsOverview> {
    const data = await requestJson<GoalContributionsOverview>(
      `/savings-goals/${encodePathId(goalId)}/contributions`,
      {
        method: "GET",
        fallbackError: "Failed to fetch savings goal contributions",
      }
    );
    if (!data?.goal || !data?.progress || !data?.balance) {
      throw new ApiError(
        "Invalid savings goal contributions response from server",
        500
      );
    }
    return {
      ...data,
      contributions: Array.isArray(data.contributions) ? data.contributions : [],
    };
  },

  async createSavingsGoalContribution(
    goalId: number,
    payload: CreateSavingsGoalContributionRequest
  ): Promise<CreateContributionResult> {
    const data = await requestJson<CreateContributionResult>(
      `/savings-goals/${encodePathId(goalId)}/contributions`,
      {
        method: "POST",
        body: payload,
        fallbackError: "Failed to record savings goal contribution",
      }
    );
    if (!data?.contribution || !data?.progress) {
      throw new ApiError(
        "Invalid savings goal contribution response from server",
        500
      );
    }
    return data;
  },

  async reverseSavingsGoalContribution(
    goalId: number,
    contributionId: number,
    payload: ReverseSavingsGoalContributionRequest = {}
  ): Promise<ReverseContributionResult> {
    const data = await requestJson<ReverseContributionResult>(
      `/savings-goals/${encodePathId(goalId)}/contributions/${encodePathId(
        contributionId
      )}/reverse`,
      {
        method: "POST",
        body: payload,
        fallbackError: "Failed to reverse savings goal contribution",
      }
    );
    if (!data?.reversal || !data?.reversed_contribution || !data?.progress) {
      throw new ApiError(
        "Invalid savings goal reversal response from server",
        500
      );
    }
    return data;
  },

  // Stage 4: Upcoming Expenses endpoints
  async getUpcomingExpenses(
    params?: UpcomingExpenseListParams
  ): Promise<UpcomingExpense[]> {
    const qs = buildQueryString({
      status: params?.status,
      recurrence_rule_id: params?.recurrence_rule_id,
    });
    const data = await requestJson<{ upcoming_expenses: UpcomingExpense[] }>(
      `/upcoming-expenses${qs}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch upcoming expenses",
      }
    );
    return Array.isArray(data?.upcoming_expenses) ? data.upcoming_expenses : [];
  },

  async getUpcomingExpenseCommitments(
    params: MonthlyCommitmentsParams
  ): Promise<MonthlyCommitmentsSummary> {
    const qs = buildQueryString({
      month: params.month,
      include_overdue: params.include_overdue,
      reference_date: params.reference_date,
      display_currency: params.display_currency,
    });
    const data = await requestJson<{ commitments: MonthlyCommitmentsSummary }>(
      `/upcoming-expenses/commitments${qs}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch monthly upcoming commitments",
      }
    );
    if (!data?.commitments) {
      throw new ApiError("Invalid commitments response from server", 500);
    }
    return data.commitments;
  },

  async createUpcomingExpense(
    payload: CreateUpcomingExpenseRequest
  ): Promise<UpcomingExpense> {
    const data = await requestJson<{ upcoming_expense: UpcomingExpense }>(
      "/upcoming-expenses",
      {
        method: "POST",
        body: payload,
        fallbackError: "Failed to create upcoming expense",
      }
    );
    if (!data?.upcoming_expense) {
      throw new ApiError("Invalid upcoming expense response from server", 500);
    }
    return data.upcoming_expense;
  },

  async getUpcomingExpense(expenseId: number): Promise<UpcomingExpense> {
    const data = await requestJson<{ upcoming_expense: UpcomingExpense }>(
      `/upcoming-expenses/${encodePathId(expenseId)}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch upcoming expense",
      }
    );
    if (!data?.upcoming_expense) {
      throw new ApiError("Invalid upcoming expense response from server", 500);
    }
    return data.upcoming_expense;
  },

  async updateUpcomingExpense(
    expenseId: number,
    payload: UpdateUpcomingExpenseRequest,
    method: "PUT" | "PATCH" = "PUT"
  ): Promise<UpcomingExpense> {
    const data = await requestJson<{ upcoming_expense: UpcomingExpense }>(
      `/upcoming-expenses/${encodePathId(expenseId)}`,
      {
        method,
        body: payload,
        fallbackError: "Failed to update upcoming expense",
      }
    );
    if (!data?.upcoming_expense) {
      throw new ApiError("Invalid upcoming expense response from server", 500);
    }
    return data.upcoming_expense;
  },

  async patchUpcomingExpense(
    expenseId: number,
    payload: UpdateUpcomingExpenseRequest
  ): Promise<UpcomingExpense> {
    return this.updateUpcomingExpense(expenseId, payload, "PATCH");
  },

  async payUpcomingExpense(
    expenseId: number,
    payload: PayUpcomingExpenseRequest = {}
  ): Promise<SettleUpcomingExpenseResult> {
    const data = await requestJson<SettleUpcomingExpenseResult>(
      `/upcoming-expenses/${encodePathId(expenseId)}/pay`,
      {
        method: "POST",
        body: payload,
        fallbackError: "Failed to pay upcoming expense",
      }
    );
    if (!data?.occurrence) {
      throw new ApiError("Invalid upcoming expense payment response from server", 500);
    }
    return data;
  },

  async skipUpcomingExpense(
    expenseId: number
  ): Promise<SettleUpcomingExpenseResult> {
    const data = await requestJson<SettleUpcomingExpenseResult>(
      `/upcoming-expenses/${encodePathId(expenseId)}/skip`,
      {
        method: "POST",
        fallbackError: "Failed to skip upcoming expense",
      }
    );
    if (!data?.occurrence) {
      throw new ApiError("Invalid upcoming expense skip response from server", 500);
    }
    return data;
  },

  async cancelUpcomingExpense(expenseId: number): Promise<UpcomingExpense> {
    const data = await requestJson<{ upcoming_expense: UpcomingExpense }>(
      `/upcoming-expenses/${encodePathId(expenseId)}/cancel`,
      {
        method: "POST",
        fallbackError: "Failed to cancel upcoming expense",
      }
    );
    if (!data?.upcoming_expense) {
      throw new ApiError(
        "Invalid upcoming expense cancellation response from server",
        500
      );
    }
    return data.upcoming_expense;
  },

  // Stage 4: Recurring Expense Rules endpoints
  async getRecurringExpenses(
    params?: RecurringExpenseListParams
  ): Promise<RecurringExpenseRule[]> {
    const qs = buildQueryString({
      is_active: params?.is_active,
    });
    const data = await requestJson<{ recurring_rules: RecurringExpenseRule[] }>(
      `/recurring-expenses${qs}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch recurring expense rules",
      }
    );
    return Array.isArray(data?.recurring_rules) ? data.recurring_rules : [];
  },

  async createRecurringExpense(
    payload: CreateRecurringExpenseRuleRequest
  ): Promise<CreateRecurringRuleResult> {
    const data = await requestJson<CreateRecurringRuleResult>(
      "/recurring-expenses",
      {
        method: "POST",
        body: payload,
        fallbackError: "Failed to create recurring expense rule",
      }
    );
    if (!data?.rule) {
      throw new ApiError("Invalid recurring rule response from server", 500);
    }
    return data;
  },

  async getRecurringExpense(
    ruleId: number
  ): Promise<RecurringExpenseRuleDetail> {
    const data = await requestJson<RecurringExpenseRuleDetail>(
      `/recurring-expenses/${encodePathId(ruleId)}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch recurring expense rule",
      }
    );
    if (!data?.rule) {
      throw new ApiError(
        "Invalid recurring rule detail response from server",
        500
      );
    }
    return {
      rule: data.rule,
      occurrences: Array.isArray(data.occurrences) ? data.occurrences : [],
    };
  },

  async updateRecurringExpense(
    ruleId: number,
    payload: UpdateRecurringExpenseRuleRequest,
    method: "PUT" | "PATCH" = "PUT"
  ): Promise<RecurringExpenseRule> {
    const data = await requestJson<{ rule: RecurringExpenseRule }>(
      `/recurring-expenses/${encodePathId(ruleId)}`,
      {
        method,
        body: payload,
        fallbackError: "Failed to update recurring expense rule",
      }
    );
    if (!data?.rule) {
      throw new ApiError("Invalid recurring rule response from server", 500);
    }
    return data.rule;
  },

  async patchRecurringExpense(
    ruleId: number,
    payload: UpdateRecurringExpenseRuleRequest
  ): Promise<RecurringExpenseRule> {
    return this.updateRecurringExpense(ruleId, payload, "PATCH");
  },

  async pauseRecurringExpense(ruleId: number): Promise<RecurringExpenseRule> {
    const data = await requestJson<{ rule: RecurringExpenseRule }>(
      `/recurring-expenses/${encodePathId(ruleId)}/pause`,
      {
        method: "POST",
        fallbackError: "Failed to pause recurring expense rule",
      }
    );
    if (!data?.rule) {
      throw new ApiError("Invalid recurring rule pause response from server", 500);
    }
    return data.rule;
  },

  async resumeRecurringExpense(
    ruleId: number,
    payload: ResumeRecurringExpenseRuleRequest = {}
  ): Promise<ResumeRecurringRuleResult> {
    const data = await requestJson<ResumeRecurringRuleResult>(
      `/recurring-expenses/${encodePathId(ruleId)}/resume`,
      {
        method: "POST",
        body: payload,
        fallbackError: "Failed to resume recurring expense rule",
      }
    );
    if (!data?.rule) {
      throw new ApiError("Invalid recurring rule resume response from server", 500);
    }
    return data;
  },

  // Stage 5: Loans & Debt Management endpoints
  async getLoans(params?: LoanListParams): Promise<LoanWithBalance[]> {
    const qs = buildQueryString({
      loan_type: params?.loan_type,
      status: params?.status,
    });
    const data = await requestJson<{ loans: LoanWithBalance[] }>(
      `/loans${qs}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch loans",
      }
    );
    return Array.isArray(data?.loans) ? data.loans : [];
  },

  async createLoan(payload: CreateLoanRequest): Promise<LoanWithBalance> {
    const data = await requestJson<LoanWithBalance>("/loans", {
      method: "POST",
      body: payload,
      fallbackError: "Failed to create loan",
    });
    if (!data?.loan) {
      throw new ApiError("Invalid loan response from server", 500);
    }
    return data;
  },

  async getLoanDetail(loanId: number): Promise<LoanDetailResponse> {
    const data = await requestJson<LoanDetailResponse>(
      `/loans/${encodePathId(loanId)}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch loan detail",
      }
    );
    if (!data?.loan) {
      throw new ApiError("Invalid loan detail response from server", 500);
    }
    return {
      loan: data.loan,
      balance: data.balance,
      repayments: Array.isArray(data.repayments) ? data.repayments : [],
    };
  },

  async updateLoan(
    loanId: number,
    payload: UpdateLoanRequest
  ): Promise<LoanWithBalance> {
    const data = await requestJson<LoanWithBalance>(
      `/loans/${encodePathId(loanId)}`,
      {
        method: "PATCH",
        body: payload,
        fallbackError: "Failed to update loan",
      }
    );
    if (!data?.loan) {
      throw new ApiError("Invalid loan update response from server", 500);
    }
    return data;
  },

  async createRepayment(
    loanId: number,
    payload: CreateLoanRepaymentRequest
  ): Promise<CreateLoanRepaymentResponse> {
    const data = await requestJson<CreateLoanRepaymentResponse>(
      `/loans/${encodePathId(loanId)}/repayments`,
      {
        method: "POST",
        body: payload,
        fallbackError: "Failed to record repayment",
      }
    );
    if (!data?.repayment || !data?.loan) {
      throw new ApiError("Invalid repayment response from server", 500);
    }
    return data;
  },

  async reverseRepayment(
    loanId: number,
    repaymentId: number
  ): Promise<ReverseLoanRepaymentResponse> {
    const data = await requestJson<ReverseLoanRepaymentResponse>(
      `/loans/${encodePathId(loanId)}/repayments/${encodePathId(repaymentId)}/reverse`,
      {
        method: "POST",
        fallbackError: "Failed to reverse repayment",
      }
    );
    if (!data?.reversal || !data?.loan) {
      throw new ApiError("Invalid repayment reversal response from server", 500);
    }
    return data;
  },

  // User endpoints
  async createUser(
    user: Omit<User, "id" | "created_at" | "updated_at">
  ): Promise<User> {
    const response = await fetch(`${API_URL}/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(user),
    });
    if (!response.ok) {
      throw new Error("Failed to create user");
    }
    return response.json();
  },

  async login(email: string, password: string): Promise<User> {
    const response = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password }),
    });
    if (!response.ok) {
      throw new Error("Invalid email or password");
    }
    return response.json();
  },
};
