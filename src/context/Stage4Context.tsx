import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ConvertedAmountResult,
  CreateSavingsGoalContributionRequest,
  CreateSavingsGoalRequest,
  CurrencyGoalTotal,
  MonthlyCommitmentsSummary,
  RecurringExpenseRule,
  SavingsGoalProgressResult,
  SavingsGoalsCurrencySummary,
  SupportedCurrency,
  UpcomingExpense,
  UpdateSavingsGoalRequest,
} from "../types/index.js";
import {
  ApiError,
  CreateContributionResult,
  CreateRecurringExpenseRuleRequest,
  CreateRecurringRuleResult,
  CreateUpcomingExpenseRequest,
  GoalContributionsOverview,
  MonthlyCommitmentsParams,
  PayUpcomingExpenseRequest,
  RecurringExpenseListParams,
  RecurringExpenseRuleDetail,
  ResumeRecurringExpenseRuleRequest,
  ResumeRecurringRuleResult,
  ReverseContributionResult,
  ReverseSavingsGoalContributionRequest,
  SavingsGoalListParams,
  SavingsGoalSummaryParams,
  SavingsGoalWithProgress,
  SettleUpcomingExpenseResult,
  UpcomingExpenseListParams,
  UpdateRecurringExpenseRuleRequest,
  UpdateUpcomingExpenseRequest,
  api,
} from "../services/api.js";
import { resolveCurrencyRate } from "../utils/budgetPlan.js";
import { fromMinorUnits, toMinorUnits } from "../utils/financial.js";
import { convertGoalCurrencyAmount } from "../utils/savingsGoals.js";
import { calculateMonthlyCommitments } from "../utils/upcomingExpenses.js";
import { useAuth } from "./AuthContext.js";
import { useTransactions } from "./TransactionContext.js";

const SUPPORTED_CURRENCIES_SET: ReadonlySet<string> = new Set([
  "NGN",
  "USD",
  "EUR",
  "GBP",
]);

export type Stage4AvailabilityStatus =
  | "unknown"
  | "available"
  | "schema_not_ready"
  | "disabled";

export interface Stage4AvailabilityState {
  status: Stage4AvailabilityStatus;
  reason: string | null;
  errorCode: string | null;
}

export interface Stage4ResourceError {
  message: string;
  status: number | null;
  errorCode?: string;
  isReadinessError: boolean;
}

export interface Stage4LoadingState {
  goals: boolean;
  goalsSummary: boolean;
  upcomingExpenses: boolean;
  monthlyCommitments: boolean;
  recurringRules: boolean;
  goalDetails: Record<number, boolean>;
  recurringRuleDetails: Record<number, boolean>;
}

export interface Stage4ErrorState {
  goals: Stage4ResourceError | null;
  goalsSummary: Stage4ResourceError | null;
  upcomingExpenses: Stage4ResourceError | null;
  monthlyCommitments: Stage4ResourceError | null;
  recurringRules: Stage4ResourceError | null;
  goalDetails: Record<number, Stage4ResourceError | null>;
  recurringRuleDetails: Record<number, Stage4ResourceError | null>;
}

export type Stage4MutationKey =
  | "createGoal"
  | "updateGoal"
  | "archiveGoal"
  | "deleteGoal"
  | "addContribution"
  | "reverseContribution"
  | "createUpcomingExpense"
  | "updateUpcomingExpense"
  | "payUpcomingExpense"
  | "skipUpcomingExpense"
  | "cancelUpcomingExpense"
  | "createRecurringRule"
  | "updateRecurringRule"
  | "pauseRecurringRule"
  | "resumeRecurringRule";

export type Stage4MutationLoadingState = Record<Stage4MutationKey, boolean>;

export interface Stage4State {
  sessionUserKey: string | null;
  availability: Stage4AvailabilityState;
  goals: SavingsGoalWithProgress[];
  goalsSummary: SavingsGoalsCurrencySummary | null;
  goalDetailsById: Record<number, GoalContributionsOverview>;
  upcomingExpenses: UpcomingExpense[];
  monthlyCommitments: MonthlyCommitmentsSummary | null;
  recurringRules: RecurringExpenseRule[];
  recurringRuleDetailsById: Record<number, RecurringExpenseRuleDetail>;
  loading: Stage4LoadingState;
  errors: Stage4ErrorState;
  mutating: Stage4MutationLoadingState;
}

export interface Stage4FetchOptions {
  force?: boolean;
}

export interface Stage4ApiClient {
  getSavingsGoals: typeof api.getSavingsGoals;
  getSavingsGoalsSummary: typeof api.getSavingsGoalsSummary;
  createSavingsGoal: typeof api.createSavingsGoal;
  getSavingsGoal: typeof api.getSavingsGoal;
  updateSavingsGoal: typeof api.updateSavingsGoal;
  archiveSavingsGoal: typeof api.archiveSavingsGoal;
  deleteSavingsGoal: typeof api.deleteSavingsGoal;
  getSavingsGoalContributions: typeof api.getSavingsGoalContributions;
  createSavingsGoalContribution: typeof api.createSavingsGoalContribution;
  reverseSavingsGoalContribution: typeof api.reverseSavingsGoalContribution;
  getUpcomingExpenses: typeof api.getUpcomingExpenses;
  getUpcomingExpenseCommitments: typeof api.getUpcomingExpenseCommitments;
  createUpcomingExpense: typeof api.createUpcomingExpense;
  getUpcomingExpense: typeof api.getUpcomingExpense;
  updateUpcomingExpense: typeof api.updateUpcomingExpense;
  payUpcomingExpense: typeof api.payUpcomingExpense;
  skipUpcomingExpense: typeof api.skipUpcomingExpense;
  cancelUpcomingExpense: typeof api.cancelUpcomingExpense;
  getRecurringExpenses: typeof api.getRecurringExpenses;
  createRecurringExpense: typeof api.createRecurringExpense;
  getRecurringExpense: typeof api.getRecurringExpense;
  updateRecurringExpense: typeof api.updateRecurringExpense;
  pauseRecurringExpense: typeof api.pauseRecurringExpense;
  resumeRecurringExpense: typeof api.resumeRecurringExpense;
}

export interface Stage4ControllerDependencies {
  apiClient?: Stage4ApiClient;
  refreshTransactions: () => Promise<void>;
  getExchangeRate: (fromCurrency: string, toCurrency: string) => number | null;
  ensureExchangeRates: (baseCurrencies: ReadonlyArray<string>) => Promise<void>;
}

export interface Stage4ContextValue extends Stage4State {
  ratesVersion: number;
  fetchGoals: (
    params?: SavingsGoalListParams,
    options?: Stage4FetchOptions
  ) => Promise<SavingsGoalWithProgress[] | null>;
  fetchGoalsSummary: (
    params?: SavingsGoalSummaryParams,
    options?: Stage4FetchOptions
  ) => Promise<SavingsGoalsCurrencySummary | null>;
  fetchGoalDetail: (
    goalId: number,
    options?: Stage4FetchOptions
  ) => Promise<GoalContributionsOverview | null>;
  fetchUpcomingExpenses: (
    params?: UpcomingExpenseListParams,
    options?: Stage4FetchOptions
  ) => Promise<UpcomingExpense[] | null>;
  fetchMonthlyCommitments: (
    params: MonthlyCommitmentsParams,
    options?: Stage4FetchOptions
  ) => Promise<MonthlyCommitmentsSummary | null>;
  fetchRecurringRules: (
    params?: RecurringExpenseListParams,
    options?: Stage4FetchOptions
  ) => Promise<RecurringExpenseRule[] | null>;
  fetchRecurringRuleDetail: (
    ruleId: number,
    options?: Stage4FetchOptions
  ) => Promise<RecurringExpenseRuleDetail | null>;
  createGoal: (
    payload: CreateSavingsGoalRequest
  ) => Promise<SavingsGoalWithProgress>;
  updateGoal: (
    goalId: number,
    payload: UpdateSavingsGoalRequest,
    method?: "PUT" | "PATCH"
  ) => Promise<SavingsGoalWithProgress>;
  archiveGoal: (goalId: number) => Promise<SavingsGoalWithProgress>;
  deleteGoal: (goalId: number) => Promise<{ message: string }>;
  addGoalContribution: (
    goalId: number,
    payload: CreateSavingsGoalContributionRequest
  ) => Promise<CreateContributionResult>;
  reverseGoalContribution: (
    goalId: number,
    contributionId: number,
    payload?: ReverseSavingsGoalContributionRequest
  ) => Promise<ReverseContributionResult>;
  createUpcomingExpense: (
    payload: CreateUpcomingExpenseRequest
  ) => Promise<UpcomingExpense>;
  updateUpcomingExpense: (
    expenseId: number,
    payload: UpdateUpcomingExpenseRequest,
    method?: "PUT" | "PATCH"
  ) => Promise<UpcomingExpense>;
  payUpcomingExpense: (
    expenseId: number,
    payload?: PayUpcomingExpenseRequest
  ) => Promise<SettleUpcomingExpenseResult>;
  skipUpcomingExpense: (
    expenseId: number
  ) => Promise<SettleUpcomingExpenseResult>;
  cancelUpcomingExpense: (expenseId: number) => Promise<UpcomingExpense>;
  createRecurringRule: (
    payload: CreateRecurringExpenseRuleRequest
  ) => Promise<CreateRecurringRuleResult>;
  updateRecurringRule: (
    ruleId: number,
    payload: UpdateRecurringExpenseRuleRequest,
    method?: "PUT" | "PATCH"
  ) => Promise<RecurringExpenseRule>;
  pauseRecurringRule: (ruleId: number) => Promise<RecurringExpenseRule>;
  resumeRecurringRule: (
    ruleId: number,
    payload?: ResumeRecurringExpenseRuleRequest
  ) => Promise<ResumeRecurringRuleResult>;
  ensureExchangeRates: (baseCurrencies: ReadonlyArray<string>) => Promise<void>;
  getVerifiedExchangeRate: (
    fromCurrency: string,
    toCurrency: string
  ) => number | null;
  convertAmountSafely: (
    amount: number,
    fromCurrency: string,
    toCurrency: string
  ) => ConvertedAmountResult;
  summarizeGoalsInDisplayCurrency: (options?: {
    displayCurrency?: SupportedCurrency;
    includeArchivedInTotals?: boolean;
  }) => SavingsGoalsCurrencySummary;
  summarizeUpcomingCommitments: (params: {
    monthKey: string;
    includeOverdue?: boolean;
    referenceDate?: string;
    displayCurrency?: SupportedCurrency;
  }) => MonthlyCommitmentsSummary;
  clearErrors: () => void;
}

function createInitialMutationState(): Stage4MutationLoadingState {
  return {
    createGoal: false,
    updateGoal: false,
    archiveGoal: false,
    deleteGoal: false,
    addContribution: false,
    reverseContribution: false,
    createUpcomingExpense: false,
    updateUpcomingExpense: false,
    payUpcomingExpense: false,
    skipUpcomingExpense: false,
    cancelUpcomingExpense: false,
    createRecurringRule: false,
    updateRecurringRule: false,
    pauseRecurringRule: false,
    resumeRecurringRule: false,
  };
}

export function createInitialStage4State(
  sessionUserKey: string | null = null
): Stage4State {
  return {
    sessionUserKey,
    availability: {
      status: "unknown",
      reason: null,
      errorCode: null,
    },
    goals: [],
    goalsSummary: null,
    goalDetailsById: {},
    upcomingExpenses: [],
    monthlyCommitments: null,
    recurringRules: [],
    recurringRuleDetailsById: {},
    loading: {
      goals: false,
      goalsSummary: false,
      upcomingExpenses: false,
      monthlyCommitments: false,
      recurringRules: false,
      goalDetails: {},
      recurringRuleDetails: {},
    },
    errors: {
      goals: null,
      goalsSummary: null,
      upcomingExpenses: null,
      monthlyCommitments: null,
      recurringRules: null,
      goalDetails: {},
      recurringRuleDetails: {},
    },
    mutating: createInitialMutationState(),
  };
}

export function normalizeAuthUserKey(
  user: { id?: string | number | null; email?: string | null } | null | undefined
): string | null {
  if (!user || user.id === undefined || user.id === null) {
    return null;
  }
  const idPart = String(user.id).trim();
  if (!idPart) {
    return null;
  }
  const emailPart =
    typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  return `${idPart}:${emailPart}`;
}

export function normalizeSupportedCurrencyCode(
  currency: unknown
): SupportedCurrency | null {
  if (typeof currency !== "string") {
    return null;
  }
  const normalized = currency.trim().toUpperCase();
  if (!SUPPORTED_CURRENCIES_SET.has(normalized)) {
    return null;
  }
  return normalized as SupportedCurrency;
}

export function buildGoalsRequestKey(params?: SavingsGoalListParams): string {
  const status = params?.status ?? "";
  const includeArchived =
    params?.include_archived === undefined
      ? "default"
      : String(params.include_archived);
  return `goals|status=${status}|include_archived=${includeArchived}`;
}

export function buildGoalsSummaryRequestKey(
  params?: SavingsGoalSummaryParams
): string {
  const display = params?.display_currency ?? "";
  const includeArchived =
    params?.include_archived === undefined
      ? "default"
      : String(params.include_archived);
  return `goalsSummary|display=${display}|include_archived=${includeArchived}`;
}

export function buildUpcomingExpensesRequestKey(
  params?: UpcomingExpenseListParams
): string {
  const status = params?.status ?? "";
  const ruleId =
    params?.recurrence_rule_id === undefined
      ? ""
      : String(params.recurrence_rule_id);
  return `upcomingExpenses|status=${status}|rule=${ruleId}`;
}

export function buildMonthlyCommitmentsRequestKey(
  params: MonthlyCommitmentsParams
): string {
  const month = params.month.trim();
  const includeOverdue = Boolean(params.include_overdue);
  const referenceDate = params.reference_date ?? "";
  const displayCurrency = params.display_currency ?? "";
  return `commitments|month=${month}|overdue=${includeOverdue}|ref=${referenceDate}|display=${displayCurrency}`;
}

export function buildRecurringRulesRequestKey(
  params?: RecurringExpenseListParams
): string {
  const isActive =
    params?.is_active === undefined ? "default" : String(params.is_active);
  return `recurringRules|is_active=${isActive}`;
}

export function classifyStage4Error(
  err: unknown,
  options: { collectionEndpoint?: boolean } = {}
): {
  resourceError: Stage4ResourceError;
  nextAvailability: Stage4AvailabilityState | null;
} {
  if (err instanceof ApiError) {
    if (err.status === 503 && err.errorCode === "stage4_schema_not_ready") {
      const resourceError: Stage4ResourceError = {
        message: err.message,
        status: 503,
        errorCode: "stage4_schema_not_ready",
        isReadinessError: true,
      };
      return {
        resourceError,
        nextAvailability: {
          status: "schema_not_ready",
          reason: err.message,
          errorCode: "stage4_schema_not_ready",
        },
      };
    }

    if (
      err.status === 404 &&
      (options.collectionEndpoint === true || err.errorCode !== "not_found")
    ) {
      const reason =
        err.message || "Stage 4 features are not enabled on the server.";
      const errorCode = err.errorCode ?? "stage4_disabled";
      return {
        resourceError: {
          message: reason,
          status: 404,
          errorCode,
          isReadinessError: true,
        },
        nextAvailability: {
          status: "disabled",
          reason,
          errorCode,
        },
      };
    }

    return {
      resourceError: {
        message: err.message,
        status: err.status,
        errorCode: err.errorCode,
        isReadinessError: false,
      },
      nextAvailability: null,
    };
  }

  const message =
    err instanceof Error && err.message
      ? err.message
      : "An unexpected Stage 4 error occurred";
  return {
    resourceError: {
      message,
      status: null,
      isReadinessError: false,
    },
    nextAvailability: null,
  };
}

export function summarizeGoalsListWithRates(
  goals: ReadonlyArray<SavingsGoalWithProgress>,
  options: {
    displayCurrency?: SupportedCurrency;
    includeArchivedInTotals?: boolean;
    getRate?: (fromCurrency: string, toCurrency: string) => number | null;
  } = {}
): SavingsGoalsCurrencySummary {
  const safeGoals = Array.isArray(goals) ? goals : [];
  const includeArchived = Boolean(options.includeArchivedInTotals);

  const buckets = new Map<
    string,
    {
      currency: string;
      goal_count: number;
      active_goal_count: number;
      completed_goal_count: number;
      archived_goal_count: number;
      targetMinor: number;
      currentMinor: number;
      remainingMinor: number;
    }
  >();

  let hasInvalidGoalCurrency = false;

  for (const item of safeGoals) {
    if (!item?.goal) continue;
    const { goal, progress } = item;
    if (!includeArchived && goal.status === "archived") {
      continue;
    }

    const curr = normalizeSupportedCurrencyCode(goal.currency);
    if (!curr) {
      hasInvalidGoalCurrency = true;
      continue;
    }

    let bucket = buckets.get(curr);
    if (!bucket) {
      bucket = {
        currency: curr,
        goal_count: 0,
        active_goal_count: 0,
        completed_goal_count: 0,
        archived_goal_count: 0,
        targetMinor: 0,
        currentMinor: 0,
        remainingMinor: 0,
      };
      buckets.set(curr, bucket);
    }

    bucket.goal_count += 1;
    if (goal.status === "active") bucket.active_goal_count += 1;
    else if (goal.status === "completed") bucket.completed_goal_count += 1;
    else if (goal.status === "archived") bucket.archived_goal_count += 1;

    if (progress?.available) {
      bucket.targetMinor += toMinorUnits(progress.target_amount);
      bucket.currentMinor += toMinorUnits(progress.current_amount);
      bucket.remainingMinor += toMinorUnits(progress.remaining_to_target);
    } else {
      const targetNum = Number(goal.target_amount);
      if (Number.isFinite(targetNum) && targetNum > 0) {
        bucket.targetMinor += toMinorUnits(targetNum);
        bucket.remainingMinor += toMinorUnits(targetNum);
      }
    }
  }

  const byCurrency: CurrencyGoalTotal[] = Array.from(buckets.values())
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((b) => ({
      currency: b.currency,
      goal_count: b.goal_count,
      active_goal_count: b.active_goal_count,
      completed_goal_count: b.completed_goal_count,
      archived_goal_count: b.archived_goal_count,
      total_target: fromMinorUnits(b.targetMinor),
      total_current: fromMinorUnits(b.currentMinor),
      total_remaining: fromMinorUnits(b.remainingMinor),
    }));

  const hasMultipleCurrencies = byCurrency.length > 1;
  const hasDisplayCurrencyOption = options.displayCurrency !== undefined;
  const displayCurrency = hasDisplayCurrencyOption
    ? normalizeSupportedCurrencyCode(options.displayCurrency)
    : null;

  if (hasInvalidGoalCurrency || (hasDisplayCurrencyOption && !displayCurrency)) {
    return {
      by_currency: byCurrency,
      has_multiple_currencies: hasMultipleCurrencies,
      display_currency: displayCurrency,
      total_target_converted: null,
      total_current_converted: null,
      total_remaining_converted: null,
      conversion_unavailable: true,
      unavailable_reason: "invalid_currency",
    };
  }

  if (!displayCurrency) {
    return {
      by_currency: byCurrency,
      has_multiple_currencies: hasMultipleCurrencies,
      display_currency: null,
      total_target_converted: null,
      total_current_converted: null,
      total_remaining_converted: null,
      conversion_unavailable: false,
      unavailable_reason: null,
    };
  }

  let totalTargetMinor = 0;
  let totalCurrentMinor = 0;
  let totalRemainingMinor = 0;

  for (const bucket of byCurrency) {
    const rateOpts = { getRate: options.getRate };
    const convTarget = convertGoalCurrencyAmount(
      bucket.total_target,
      bucket.currency,
      displayCurrency,
      rateOpts
    );
    const convCurrent = convertGoalCurrencyAmount(
      bucket.total_current,
      bucket.currency,
      displayCurrency,
      rateOpts
    );
    const convRemaining = convertGoalCurrencyAmount(
      bucket.total_remaining,
      bucket.currency,
      displayCurrency,
      rateOpts
    );

    if (
      !convTarget.available ||
      convTarget.amount === null ||
      !convCurrent.available ||
      convCurrent.amount === null ||
      !convRemaining.available ||
      convRemaining.amount === null
    ) {
      return {
        by_currency: byCurrency,
        has_multiple_currencies: hasMultipleCurrencies,
        display_currency: displayCurrency,
        total_target_converted: null,
        total_current_converted: null,
        total_remaining_converted: null,
        conversion_unavailable: true,
        unavailable_reason:
          convTarget.unavailable_reason ?? "missing_exchange_rate",
      };
    }

    totalTargetMinor += toMinorUnits(convTarget.amount);
    totalCurrentMinor += toMinorUnits(convCurrent.amount);
    totalRemainingMinor += toMinorUnits(convRemaining.amount);
  }

  return {
    by_currency: byCurrency,
    has_multiple_currencies: hasMultipleCurrencies,
    display_currency: displayCurrency,
    total_target_converted: fromMinorUnits(totalTargetMinor),
    total_current_converted: fromMinorUnits(totalCurrentMinor),
    total_remaining_converted: fromMinorUnits(totalRemainingMinor),
    conversion_unavailable: false,
    unavailable_reason: null,
  };
}

function upsertGoalInList(
  list: SavingsGoalWithProgress[],
  entry: SavingsGoalWithProgress
): SavingsGoalWithProgress[] {
  const idx = list.findIndex((item) => item.goal.id === entry.goal.id);
  if (idx === -1) {
    return [entry, ...list];
  }
  const next = list.slice();
  next[idx] = entry;
  return next;
}

function updateGoalProgressInList(
  list: SavingsGoalWithProgress[],
  goalId: number,
  progress: SavingsGoalProgressResult
): SavingsGoalWithProgress[] {
  const idx = list.findIndex((item) => item.goal.id === goalId);
  if (idx === -1) {
    return list;
  }
  const next = list.slice();
  next[idx] = { ...next[idx], progress };
  return next;
}

function upsertUpcomingExpenseInList(
  list: UpcomingExpense[],
  expense: UpcomingExpense
): UpcomingExpense[] {
  const idx = list.findIndex((item) => item.id === expense.id);
  if (idx === -1) {
    return [expense, ...list];
  }
  const next = list.slice();
  next[idx] = expense;
  return next;
}

function upsertRecurringRuleInList(
  list: RecurringExpenseRule[],
  rule: RecurringExpenseRule
): RecurringExpenseRule[] {
  const idx = list.findIndex((item) => item.id === rule.id);
  if (idx === -1) {
    return [rule, ...list];
  }
  const next = list.slice();
  next[idx] = rule;
  return next;
}

export function createStage4Controller(
  initialDeps: Stage4ControllerDependencies
) {
  let deps: Stage4ControllerDependencies = { ...initialDeps };
  const getClient = (): Stage4ApiClient => deps.apiClient ?? api;

  let state: Stage4State = createInitialStage4State(null);
  let sessionEpoch = 0;
  let seqBySlot: Record<string, number> = {};
  let inFlightRequests = new Map<string, Promise<unknown>>();
  let mutationCounts: Record<Stage4MutationKey, number> = {
    createGoal: 0,
    updateGoal: 0,
    archiveGoal: 0,
    deleteGoal: 0,
    addContribution: 0,
    reverseContribution: 0,
    createUpcomingExpense: 0,
    updateUpcomingExpense: 0,
    payUpcomingExpense: 0,
    skipUpcomingExpense: 0,
    cancelUpcomingExpense: 0,
    createRecurringRule: 0,
    updateRecurringRule: 0,
    pauseRecurringRule: 0,
    resumeRecurringRule: 0,
  };

  let hasLoadedGoals = false;
  let lastGoalsParams: SavingsGoalListParams | undefined;
  let hasLoadedUpcomingExpenses = false;
  let lastUpcomingExpensesParams: UpcomingExpenseListParams | undefined;
  let hasLoadedRecurringRules = false;
  let lastRecurringRulesParams: RecurringExpenseListParams | undefined;

  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setState = (updater: (prev: Stage4State) => Stage4State) => {
    state = updater(state);
    notify();
  };

  const resetSessionInternal = (
    nextUserKey: string | null,
    shouldNotify: boolean
  ) => {
    sessionEpoch += 1;
    seqBySlot = {};
    inFlightRequests = new Map();
    hasLoadedGoals = false;
    lastGoalsParams = undefined;
    hasLoadedUpcomingExpenses = false;
    lastUpcomingExpensesParams = undefined;
    hasLoadedRecurringRules = false;
    lastRecurringRulesParams = undefined;
    mutationCounts = {
      createGoal: 0,
      updateGoal: 0,
      archiveGoal: 0,
      deleteGoal: 0,
      addContribution: 0,
      reverseContribution: 0,
      createUpcomingExpense: 0,
      updateUpcomingExpense: 0,
      payUpcomingExpense: 0,
      skipUpcomingExpense: 0,
      cancelUpcomingExpense: 0,
      createRecurringRule: 0,
      updateRecurringRule: 0,
      pauseRecurringRule: 0,
      resumeRecurringRule: 0,
    };
    state = createInitialStage4State(nextUserKey);
    if (shouldNotify) {
      notify();
    }
  };

  const syncDependencies = (nextDeps: Stage4ControllerDependencies) => {
    deps = { ...nextDeps };
  };

  const syncUserIdentitySilent = (nextUserKey: string | null): boolean => {
    if (nextUserKey === state.sessionUserKey) {
      return false;
    }
    resetSessionInternal(nextUserKey, false);
    return true;
  };

  const setUserIdentity = (nextUserKey: string | null) => {
    if (nextUserKey === state.sessionUserKey) {
      return;
    }
    resetSessionInternal(nextUserKey, true);
  };

  const getState = (): Stage4State => state;

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const nextSeq = (slotKey: string): number => {
    const next = (seqBySlot[slotKey] ?? 0) + 1;
    seqBySlot[slotKey] = next;
    return next;
  };

  const isCurrentRequest = (epoch: number, slotKey: string, seq: number): boolean =>
    epoch === sessionEpoch && seqBySlot[slotKey] === seq;

  const runDeduplicatedFetch = <T,>(
    slotKey: string,
    requestKey: string,
    options: Stage4FetchOptions | undefined,
    handlers: {
      collectionEndpoint?: boolean;
      setLoading: (prev: Stage4State, active: boolean) => Stage4State;
      onSuccess: (prev: Stage4State, result: T) => Stage4State;
      onError: (prev: Stage4State, err: Stage4ResourceError) => Stage4State;
      execute: () => Promise<T>;
    }
  ): Promise<T | null> => {
    if (state.sessionUserKey === null) {
      return Promise.resolve(null);
    }

    const epoch = sessionEpoch;
    const fullKey = `${epoch}:${requestKey}`;

    if (!options?.force) {
      const existing = inFlightRequests.get(fullKey);
      if (existing) {
        return existing as Promise<T | null>;
      }
    }

    const seq = nextSeq(slotKey);
    setState((prev) => handlers.setLoading(prev, true));

    let promise: Promise<T | null> | undefined;
    promise = (async (): Promise<T | null> => {
      try {
        const result = await handlers.execute();
        if (!isCurrentRequest(epoch, slotKey, seq)) {
          return null;
        }
        setState((prev) => {
          const updated = handlers.onSuccess(prev, result);
          return {
            ...updated,
            availability: {
              status: "available",
              reason: null,
              errorCode: null,
            },
          };
        });
        return result;
      } catch (err) {
        if (!isCurrentRequest(epoch, slotKey, seq)) {
          return null;
        }
        const classified = classifyStage4Error(err, {
          collectionEndpoint: handlers.collectionEndpoint,
        });
        setState((prev) => {
          const updated = handlers.onError(prev, classified.resourceError);
          return {
            ...updated,
            availability: classified.nextAvailability ?? updated.availability,
          };
        });
        return null;
      } finally {
        if (promise && inFlightRequests.get(fullKey) === promise) {
          inFlightRequests.delete(fullKey);
        }
      }
    })();

    inFlightRequests.set(fullKey, promise);
    return promise;
  };

  const runMutation = async <T,>(
    key: Stage4MutationKey,
    execute: (epoch: number) => Promise<T>
  ): Promise<T> => {
    const epoch = sessionEpoch;
    mutationCounts[key] += 1;
    setState((prev) => ({
      ...prev,
      mutating: { ...prev.mutating, [key]: true },
    }));

    try {
      const result = await execute(epoch);
      if (epoch === sessionEpoch) {
        setState((prev) => ({
          ...prev,
          availability: {
            status: "available",
            reason: null,
            errorCode: null,
          },
        }));
      }
      return result;
    } catch (err) {
      if (epoch === sessionEpoch) {
        const classified = classifyStage4Error(err, {
          collectionEndpoint: false,
        });
        if (classified.nextAvailability) {
          setState((prev) => ({
            ...prev,
            availability: classified.nextAvailability!,
          }));
        }
      }
      throw err;
    } finally {
      mutationCounts[key] = Math.max(0, mutationCounts[key] - 1);
      if (epoch === sessionEpoch && mutationCounts[key] === 0) {
        setState((prev) => ({
          ...prev,
          mutating: { ...prev.mutating, [key]: false },
        }));
      }
    }
  };

  const fetchGoals = async (
    params?: SavingsGoalListParams,
    options?: Stage4FetchOptions
  ): Promise<SavingsGoalWithProgress[] | null> => {
    if (state.sessionUserKey === null) return null;
    lastGoalsParams = params;
    const requestKey = buildGoalsRequestKey(params);
    return runDeduplicatedFetch<SavingsGoalWithProgress[]>(
      "goals",
      requestKey,
      options,
      {
        collectionEndpoint: true,
        setLoading: (prev, active) => ({
          ...prev,
          loading: { ...prev.loading, goals: active },
          errors: active ? { ...prev.errors, goals: null } : prev.errors,
        }),
        onSuccess: (prev, goals) => {
          hasLoadedGoals = true;
          return {
            ...prev,
            goals,
            loading: { ...prev.loading, goals: false },
            errors: { ...prev.errors, goals: null },
          };
        },
        onError: (prev, err) => ({
          ...prev,
          loading: { ...prev.loading, goals: false },
          errors: { ...prev.errors, goals: err },
        }),
        execute: () => getClient().getSavingsGoals(params),
      }
    );
  };

  const fetchGoalsSummary = async (
    params?: SavingsGoalSummaryParams,
    options?: Stage4FetchOptions
  ): Promise<SavingsGoalsCurrencySummary | null> => {
    if (state.sessionUserKey === null) return null;
    const requestKey = buildGoalsSummaryRequestKey(params);
    return runDeduplicatedFetch<SavingsGoalsCurrencySummary>(
      "goalsSummary",
      requestKey,
      options,
      {
        collectionEndpoint: true,
        setLoading: (prev, active) => ({
          ...prev,
          loading: { ...prev.loading, goalsSummary: active },
          errors: active ? { ...prev.errors, goalsSummary: null } : prev.errors,
        }),
        onSuccess: (prev, summary) => ({
          ...prev,
          goalsSummary: summary,
          loading: { ...prev.loading, goalsSummary: false },
          errors: { ...prev.errors, goalsSummary: null },
        }),
        onError: (prev, err) => ({
          ...prev,
          loading: { ...prev.loading, goalsSummary: false },
          errors: { ...prev.errors, goalsSummary: err },
        }),
        execute: () => getClient().getSavingsGoalsSummary(params),
      }
    );
  };

  const fetchGoalDetail = async (
    goalId: number,
    options?: Stage4FetchOptions
  ): Promise<GoalContributionsOverview | null> => {
    if (state.sessionUserKey === null) return null;
    const slotKey = `goalDetail:${goalId}`;
    const requestKey = `goalDetail|id=${goalId}`;
    return runDeduplicatedFetch<GoalContributionsOverview>(
      slotKey,
      requestKey,
      options,
      {
        collectionEndpoint: false,
        setLoading: (prev, active) => ({
          ...prev,
          loading: {
            ...prev.loading,
            goalDetails: { ...prev.loading.goalDetails, [goalId]: active },
          },
          errors: active
            ? {
                ...prev.errors,
                goalDetails: { ...prev.errors.goalDetails, [goalId]: null },
              }
            : prev.errors,
        }),
        onSuccess: (prev, detail) => ({
          ...prev,
          goalDetailsById: { ...prev.goalDetailsById, [goalId]: detail },
          loading: {
            ...prev.loading,
            goalDetails: { ...prev.loading.goalDetails, [goalId]: false },
          },
          errors: {
            ...prev.errors,
            goalDetails: { ...prev.errors.goalDetails, [goalId]: null },
          },
        }),
        onError: (prev, err) => ({
          ...prev,
          loading: {
            ...prev.loading,
            goalDetails: { ...prev.loading.goalDetails, [goalId]: false },
          },
          errors: {
            ...prev.errors,
            goalDetails: { ...prev.errors.goalDetails, [goalId]: err },
          },
        }),
        execute: () => getClient().getSavingsGoal(goalId),
      }
    );
  };

  const fetchUpcomingExpenses = async (
    params?: UpcomingExpenseListParams,
    options?: Stage4FetchOptions
  ): Promise<UpcomingExpense[] | null> => {
    if (state.sessionUserKey === null) return null;
    lastUpcomingExpensesParams = params;
    const requestKey = buildUpcomingExpensesRequestKey(params);
    return runDeduplicatedFetch<UpcomingExpense[]>(
      "upcomingExpenses",
      requestKey,
      options,
      {
        collectionEndpoint: true,
        setLoading: (prev, active) => ({
          ...prev,
          loading: { ...prev.loading, upcomingExpenses: active },
          errors: active
            ? { ...prev.errors, upcomingExpenses: null }
            : prev.errors,
        }),
        onSuccess: (prev, expenses) => {
          hasLoadedUpcomingExpenses = true;
          return {
            ...prev,
            upcomingExpenses: expenses,
            loading: { ...prev.loading, upcomingExpenses: false },
            errors: { ...prev.errors, upcomingExpenses: null },
          };
        },
        onError: (prev, err) => ({
          ...prev,
          loading: { ...prev.loading, upcomingExpenses: false },
          errors: { ...prev.errors, upcomingExpenses: err },
        }),
        execute: () => getClient().getUpcomingExpenses(params),
      }
    );
  };

  const fetchMonthlyCommitments = async (
    params: MonthlyCommitmentsParams,
    options?: Stage4FetchOptions
  ): Promise<MonthlyCommitmentsSummary | null> => {
    if (state.sessionUserKey === null) return null;
    const requestKey = buildMonthlyCommitmentsRequestKey(params);
    return runDeduplicatedFetch<MonthlyCommitmentsSummary>(
      "monthlyCommitments",
      requestKey,
      options,
      {
        collectionEndpoint: true,
        setLoading: (prev, active) => ({
          ...prev,
          loading: { ...prev.loading, monthlyCommitments: active },
          errors: active
            ? { ...prev.errors, monthlyCommitments: null }
            : prev.errors,
        }),
        onSuccess: (prev, commitments) => ({
          ...prev,
          monthlyCommitments: commitments,
          loading: { ...prev.loading, monthlyCommitments: false },
          errors: { ...prev.errors, monthlyCommitments: null },
        }),
        onError: (prev, err) => ({
          ...prev,
          loading: { ...prev.loading, monthlyCommitments: false },
          errors: { ...prev.errors, monthlyCommitments: err },
        }),
        execute: () => getClient().getUpcomingExpenseCommitments(params),
      }
    );
  };

  const fetchRecurringRules = async (
    params?: RecurringExpenseListParams,
    options?: Stage4FetchOptions
  ): Promise<RecurringExpenseRule[] | null> => {
    if (state.sessionUserKey === null) return null;
    lastRecurringRulesParams = params;
    const requestKey = buildRecurringRulesRequestKey(params);
    return runDeduplicatedFetch<RecurringExpenseRule[]>(
      "recurringRules",
      requestKey,
      options,
      {
        collectionEndpoint: true,
        setLoading: (prev, active) => ({
          ...prev,
          loading: { ...prev.loading, recurringRules: active },
          errors: active
            ? { ...prev.errors, recurringRules: null }
            : prev.errors,
        }),
        onSuccess: (prev, rules) => {
          hasLoadedRecurringRules = true;
          return {
            ...prev,
            recurringRules: rules,
            loading: { ...prev.loading, recurringRules: false },
            errors: { ...prev.errors, recurringRules: null },
          };
        },
        onError: (prev, err) => ({
          ...prev,
          loading: { ...prev.loading, recurringRules: false },
          errors: { ...prev.errors, recurringRules: err },
        }),
        execute: () => getClient().getRecurringExpenses(params),
      }
    );
  };

  const fetchRecurringRuleDetail = async (
    ruleId: number,
    options?: Stage4FetchOptions
  ): Promise<RecurringExpenseRuleDetail | null> => {
    if (state.sessionUserKey === null) return null;
    const slotKey = `recurringRuleDetail:${ruleId}`;
    const requestKey = `recurringRuleDetail|id=${ruleId}`;
    return runDeduplicatedFetch<RecurringExpenseRuleDetail>(
      slotKey,
      requestKey,
      options,
      {
        collectionEndpoint: false,
        setLoading: (prev, active) => ({
          ...prev,
          loading: {
            ...prev.loading,
            recurringRuleDetails: {
              ...prev.loading.recurringRuleDetails,
              [ruleId]: active,
            },
          },
          errors: active
            ? {
                ...prev.errors,
                recurringRuleDetails: {
                  ...prev.errors.recurringRuleDetails,
                  [ruleId]: null,
                },
              }
            : prev.errors,
        }),
        onSuccess: (prev, detail) => ({
          ...prev,
          recurringRuleDetailsById: {
            ...prev.recurringRuleDetailsById,
            [ruleId]: detail,
          },
          loading: {
            ...prev.loading,
            recurringRuleDetails: {
              ...prev.loading.recurringRuleDetails,
              [ruleId]: false,
            },
          },
          errors: {
            ...prev.errors,
            recurringRuleDetails: {
              ...prev.errors.recurringRuleDetails,
              [ruleId]: null,
            },
          },
        }),
        onError: (prev, err) => ({
          ...prev,
          loading: {
            ...prev.loading,
            recurringRuleDetails: {
              ...prev.loading.recurringRuleDetails,
              [ruleId]: false,
            },
          },
          errors: {
            ...prev.errors,
            recurringRuleDetails: {
              ...prev.errors.recurringRuleDetails,
              [ruleId]: err,
            },
          },
        }),
        execute: () => getClient().getRecurringExpense(ruleId),
      }
    );
  };

  // Mutations
  const createGoal = (payload: CreateSavingsGoalRequest) =>
    runMutation("createGoal", async (epoch) => {
      const created = await getClient().createSavingsGoal(payload);
      if (epoch !== sessionEpoch) return created;

      setState((prev) => ({
        ...prev,
        goals: upsertGoalInList(prev.goals, created),
      }));
      if (hasLoadedGoals) {
        await fetchGoals(lastGoalsParams, { force: true });
      }
      return created;
    });

  const updateGoal = (
    goalId: number,
    payload: UpdateSavingsGoalRequest,
    method: "PUT" | "PATCH" = "PUT"
  ) =>
    runMutation("updateGoal", async (epoch) => {
      const updated = await getClient().updateSavingsGoal(goalId, payload, method);
      if (epoch !== sessionEpoch) return updated;

      setState((prev) => {
        const existingDetail = prev.goalDetailsById[goalId];
        return {
          ...prev,
          goals: upsertGoalInList(prev.goals, updated),
          goalDetailsById: existingDetail
            ? {
                ...prev.goalDetailsById,
                [goalId]: {
                  ...existingDetail,
                  goal: updated.goal,
                  progress: updated.progress,
                },
              }
            : prev.goalDetailsById,
        };
      });
      if (hasLoadedGoals) {
        await fetchGoals(lastGoalsParams, { force: true });
      }
      return updated;
    });

  const archiveGoal = (goalId: number) =>
    runMutation("archiveGoal", async (epoch) => {
      const archived = await getClient().archiveSavingsGoal(goalId);
      if (epoch !== sessionEpoch) return archived;

      setState((prev) => {
        const existingDetail = prev.goalDetailsById[goalId];
        return {
          ...prev,
          goals: upsertGoalInList(prev.goals, archived),
          goalDetailsById: existingDetail
            ? {
                ...prev.goalDetailsById,
                [goalId]: {
                  ...existingDetail,
                  goal: archived.goal,
                  progress: archived.progress,
                },
              }
            : prev.goalDetailsById,
        };
      });
      if (hasLoadedGoals) {
        await fetchGoals(lastGoalsParams, { force: true });
      }
      return archived;
    });

  const deleteGoal = (goalId: number) =>
    runMutation("deleteGoal", async (epoch) => {
      const res = await getClient().deleteSavingsGoal(goalId);
      if (epoch !== sessionEpoch) return res;

      setState((prev) => {
        const nextDetails = { ...prev.goalDetailsById };
        delete nextDetails[goalId];
        return {
          ...prev,
          goals: prev.goals.filter((item) => item.goal.id !== goalId),
          goalDetailsById: nextDetails,
        };
      });
      return res;
    });

  const addGoalContribution = (
    goalId: number,
    payload: CreateSavingsGoalContributionRequest
  ) =>
    runMutation("addContribution", async (epoch) => {
      const result = await getClient().createSavingsGoalContribution(
        goalId,
        payload
      );
      if (epoch !== sessionEpoch) return result;

      if (result.transaction !== null) {
        await deps.refreshTransactions();
      }
      if (epoch !== sessionEpoch) return result;

      setState((prev) => ({
        ...prev,
        goals: updateGoalProgressInList(prev.goals, goalId, result.progress),
      }));

      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedGoals) {
        refreshTasks.push(fetchGoals(lastGoalsParams, { force: true }));
      }
      if (state.goalDetailsById[goalId]) {
        refreshTasks.push(fetchGoalDetail(goalId, { force: true }));
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }

      return result;
    });

  const reverseGoalContribution = (
    goalId: number,
    contributionId: number,
    payload: ReverseSavingsGoalContributionRequest = {}
  ) =>
    runMutation("reverseContribution", async (epoch) => {
      const result = await getClient().reverseSavingsGoalContribution(
        goalId,
        contributionId,
        payload
      );
      if (epoch !== sessionEpoch) return result;

      if (result.compensating_transaction !== null) {
        await deps.refreshTransactions();
      }
      if (epoch !== sessionEpoch) return result;

      setState((prev) => ({
        ...prev,
        goals: updateGoalProgressInList(prev.goals, goalId, result.progress),
      }));

      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedGoals) {
        refreshTasks.push(fetchGoals(lastGoalsParams, { force: true }));
      }
      if (state.goalDetailsById[goalId]) {
        refreshTasks.push(fetchGoalDetail(goalId, { force: true }));
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }

      return result;
    });

  const createUpcomingExpense = (payload: CreateUpcomingExpenseRequest) =>
    runMutation("createUpcomingExpense", async (epoch) => {
      const created = await getClient().createUpcomingExpense(payload);
      if (epoch !== sessionEpoch) return created;

      setState((prev) => ({
        ...prev,
        upcomingExpenses: upsertUpcomingExpenseInList(
          prev.upcomingExpenses,
          created
        ),
      }));
      if (hasLoadedUpcomingExpenses) {
        await fetchUpcomingExpenses(lastUpcomingExpensesParams, { force: true });
      }
      return created;
    });

  const updateUpcomingExpense = (
    expenseId: number,
    payload: UpdateUpcomingExpenseRequest,
    method: "PUT" | "PATCH" = "PUT"
  ) =>
    runMutation("updateUpcomingExpense", async (epoch) => {
      const updated = await getClient().updateUpcomingExpense(
        expenseId,
        payload,
        method
      );
      if (epoch !== sessionEpoch) return updated;

      setState((prev) => ({
        ...prev,
        upcomingExpenses: upsertUpcomingExpenseInList(
          prev.upcomingExpenses,
          updated
        ),
      }));
      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedUpcomingExpenses) {
        refreshTasks.push(
          fetchUpcomingExpenses(lastUpcomingExpensesParams, { force: true })
        );
      }
      if (
        updated.recurrence_rule_id !== null &&
        state.recurringRuleDetailsById[updated.recurrence_rule_id]
      ) {
        refreshTasks.push(
          fetchRecurringRuleDetail(updated.recurrence_rule_id, { force: true })
        );
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }
      return updated;
    });

  const syncAfterUpcomingSettlement = async (
    result: SettleUpcomingExpenseResult
  ) => {
    setState((prev) => {
      let nextExpenses = upsertUpcomingExpenseInList(
        prev.upcomingExpenses,
        result.occurrence
      );
      if (result.next_occurrence) {
        nextExpenses = upsertUpcomingExpenseInList(
          nextExpenses,
          result.next_occurrence
        );
      }
      const nextRules = result.rule
        ? upsertRecurringRuleInList(prev.recurringRules, result.rule)
        : prev.recurringRules;
      return {
        ...prev,
        upcomingExpenses: nextExpenses,
        recurringRules: nextRules,
      };
    });

    const refreshTasks: Promise<unknown>[] = [];
    if (hasLoadedUpcomingExpenses) {
      refreshTasks.push(
        fetchUpcomingExpenses(lastUpcomingExpensesParams, { force: true })
      );
    }
    if (result.rule && hasLoadedRecurringRules) {
      refreshTasks.push(
        fetchRecurringRules(lastRecurringRulesParams, { force: true })
      );
    }
    if (
      result.rule &&
      state.recurringRuleDetailsById[result.rule.id]
    ) {
      refreshTasks.push(
        fetchRecurringRuleDetail(result.rule.id, { force: true })
      );
    }
    if (refreshTasks.length > 0) {
      await Promise.all(refreshTasks);
    }
  };

  const payUpcomingExpense = (
    expenseId: number,
    payload: PayUpcomingExpenseRequest = {}
  ) =>
    runMutation("payUpcomingExpense", async (epoch) => {
      const result = await getClient().payUpcomingExpense(expenseId, payload);
      if (epoch !== sessionEpoch) return result;

      if (result.creates_financial_transaction || result.transaction !== null) {
        await deps.refreshTransactions();
      }
      if (epoch !== sessionEpoch) return result;

      await syncAfterUpcomingSettlement(result);
      return result;
    });

  const skipUpcomingExpense = (expenseId: number) =>
    runMutation("skipUpcomingExpense", async (epoch) => {
      const result = await getClient().skipUpcomingExpense(expenseId);
      if (epoch !== sessionEpoch) return result;

      // Skip does not create a financial transaction; never refresh cash flow unnecessarily.
      await syncAfterUpcomingSettlement(result);
      return result;
    });

  const cancelUpcomingExpense = (expenseId: number) =>
    runMutation("cancelUpcomingExpense", async (epoch) => {
      const cancelled = await getClient().cancelUpcomingExpense(expenseId);
      if (epoch !== sessionEpoch) return cancelled;

      setState((prev) => ({
        ...prev,
        upcomingExpenses: upsertUpcomingExpenseInList(
          prev.upcomingExpenses,
          cancelled
        ),
      }));

      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedUpcomingExpenses) {
        refreshTasks.push(
          fetchUpcomingExpenses(lastUpcomingExpensesParams, { force: true })
        );
      }
      if (
        cancelled.recurrence_rule_id !== null &&
        state.recurringRuleDetailsById[cancelled.recurrence_rule_id]
      ) {
        refreshTasks.push(
          fetchRecurringRuleDetail(cancelled.recurrence_rule_id, { force: true })
        );
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }
      return cancelled;
    });

  const createRecurringRule = (payload: CreateRecurringExpenseRuleRequest) =>
    runMutation("createRecurringRule", async (epoch) => {
      const created = await getClient().createRecurringExpense(payload);
      if (epoch !== sessionEpoch) return created;

      setState((prev) => ({
        ...prev,
        recurringRules: upsertRecurringRuleInList(
          prev.recurringRules,
          created.rule
        ),
        upcomingExpenses: created.initial_occurrence
          ? upsertUpcomingExpenseInList(
              prev.upcomingExpenses,
              created.initial_occurrence
            )
          : prev.upcomingExpenses,
      }));

      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedRecurringRules) {
        refreshTasks.push(
          fetchRecurringRules(lastRecurringRulesParams, { force: true })
        );
      }
      if (created.initial_occurrence && hasLoadedUpcomingExpenses) {
        refreshTasks.push(
          fetchUpcomingExpenses(lastUpcomingExpensesParams, { force: true })
        );
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }
      return created;
    });

  const updateRecurringRule = (
    ruleId: number,
    payload: UpdateRecurringExpenseRuleRequest,
    method: "PUT" | "PATCH" = "PUT"
  ) =>
    runMutation("updateRecurringRule", async (epoch) => {
      const updated = await getClient().updateRecurringExpense(
        ruleId,
        payload,
        method
      );
      if (epoch !== sessionEpoch) return updated;

      setState((prev) => ({
        ...prev,
        recurringRules: upsertRecurringRuleInList(prev.recurringRules, updated),
      }));
      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedRecurringRules) {
        refreshTasks.push(
          fetchRecurringRules(lastRecurringRulesParams, { force: true })
        );
      }
      if (state.recurringRuleDetailsById[ruleId]) {
        refreshTasks.push(fetchRecurringRuleDetail(ruleId, { force: true }));
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }
      return updated;
    });

  const pauseRecurringRule = (ruleId: number) =>
    runMutation("pauseRecurringRule", async (epoch) => {
      const paused = await getClient().pauseRecurringExpense(ruleId);
      if (epoch !== sessionEpoch) return paused;

      setState((prev) => ({
        ...prev,
        recurringRules: upsertRecurringRuleInList(prev.recurringRules, paused),
      }));
      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedRecurringRules) {
        refreshTasks.push(
          fetchRecurringRules(lastRecurringRulesParams, { force: true })
        );
      }
      if (state.recurringRuleDetailsById[ruleId]) {
        refreshTasks.push(fetchRecurringRuleDetail(ruleId, { force: true }));
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }
      return paused;
    });

  const resumeRecurringRule = (
    ruleId: number,
    payload: ResumeRecurringExpenseRuleRequest = {}
  ) =>
    runMutation("resumeRecurringRule", async (epoch) => {
      const resumed = await getClient().resumeRecurringExpense(ruleId, payload);
      if (epoch !== sessionEpoch) return resumed;

      setState((prev) => ({
        ...prev,
        recurringRules: upsertRecurringRuleInList(
          prev.recurringRules,
          resumed.rule
        ),
        upcomingExpenses: resumed.occurrence
          ? upsertUpcomingExpenseInList(
              prev.upcomingExpenses,
              resumed.occurrence
            )
          : prev.upcomingExpenses,
      }));
      const refreshTasks: Promise<unknown>[] = [];
      if (hasLoadedRecurringRules) {
        refreshTasks.push(
          fetchRecurringRules(lastRecurringRulesParams, { force: true })
        );
      }
      if (state.recurringRuleDetailsById[ruleId]) {
        refreshTasks.push(fetchRecurringRuleDetail(ruleId, { force: true }));
      }
      if (resumed.occurrence_created && hasLoadedUpcomingExpenses) {
        refreshTasks.push(
          fetchUpcomingExpenses(lastUpcomingExpensesParams, { force: true })
        );
      }
      if (refreshTasks.length > 0) {
        await Promise.all(refreshTasks);
      }
      return resumed;
    });

  // Explicit FX safety helpers (delegating to TransactionContext rates without fallback to 1)
  const getVerifiedExchangeRate = (
    fromCurrency: string,
    toCurrency: string
  ): number | null => {
    const from = normalizeSupportedCurrencyCode(fromCurrency);
    const to = normalizeSupportedCurrencyCode(toCurrency);
    if (!from || !to) {
      return null;
    }
    if (from === to) {
      return 1;
    }
    const resolved = resolveCurrencyRate(from, to, {
      getRate: deps.getExchangeRate,
    });
    if (!resolved.available || resolved.rate === null) {
      return null;
    }
    return resolved.rate;
  };

  const convertAmountSafely = (
    amount: number,
    fromCurrency: string,
    toCurrency: string
  ): ConvertedAmountResult =>
    convertGoalCurrencyAmount(amount, fromCurrency, toCurrency, {
      getRate: getVerifiedExchangeRate,
    });

  const summarizeGoalsInDisplayCurrency = (
    options: {
      displayCurrency?: SupportedCurrency;
      includeArchivedInTotals?: boolean;
    } = {}
  ): SavingsGoalsCurrencySummary =>
    summarizeGoalsListWithRates(state.goals, {
      displayCurrency: options.displayCurrency,
      includeArchivedInTotals: options.includeArchivedInTotals,
      getRate: getVerifiedExchangeRate,
    });

  const summarizeUpcomingCommitments = (params: {
    monthKey: string;
    includeOverdue?: boolean;
    referenceDate?: string;
    displayCurrency?: SupportedCurrency;
  }): MonthlyCommitmentsSummary =>
    calculateMonthlyCommitments(state.upcomingExpenses, {
      monthKey: params.monthKey,
      includeOverdue: params.includeOverdue,
      referenceDate: params.referenceDate,
      displayCurrency: params.displayCurrency,
      getRate: getVerifiedExchangeRate,
    });

  const ensureExchangeRates = (baseCurrencies: ReadonlyArray<string>) =>
    deps.ensureExchangeRates(baseCurrencies);

  const clearErrors = () => {
    setState((prev) => ({
      ...prev,
      errors: {
        goals: null,
        goalsSummary: null,
        upcomingExpenses: null,
        monthlyCommitments: null,
        recurringRules: null,
        goalDetails: {},
        recurringRuleDetails: {},
      },
    }));
  };

  return {
    getState,
    subscribe,
    syncDependencies,
    syncUserIdentitySilent,
    setUserIdentity,
    fetchGoals,
    fetchGoalsSummary,
    fetchGoalDetail,
    fetchUpcomingExpenses,
    fetchMonthlyCommitments,
    fetchRecurringRules,
    fetchRecurringRuleDetail,
    createGoal,
    updateGoal,
    archiveGoal,
    deleteGoal,
    addGoalContribution,
    reverseGoalContribution,
    createUpcomingExpense,
    updateUpcomingExpense,
    payUpcomingExpense,
    skipUpcomingExpense,
    cancelUpcomingExpense,
    createRecurringRule,
    updateRecurringRule,
    pauseRecurringRule,
    resumeRecurringRule,
    ensureExchangeRates,
    getVerifiedExchangeRate,
    convertAmountSafely,
    summarizeGoalsInDisplayCurrency,
    summarizeUpcomingCommitments,
    clearErrors,
  };
}

const Stage4Context = createContext<Stage4ContextValue | undefined>(undefined);

export const Stage4Provider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const {
    refreshTransactions,
    getExchangeRate,
    ensureExchangeRates,
    ratesVersion,
  } = useTransactions();

  const userIdentityKey = normalizeAuthUserKey(user);

  const controllerRef = useRef<ReturnType<typeof createStage4Controller> | null>(
    null
  );
  if (!controllerRef.current) {
    controllerRef.current = createStage4Controller({
      refreshTransactions,
      getExchangeRate,
      ensureExchangeRates,
    });
  }
  const controller = controllerRef.current;

  controller.syncDependencies({
    refreshTransactions,
    getExchangeRate,
    ensureExchangeRates,
  });

  // Reset internal session synchronously if auth user changed so child effects in this commit see the new session epoch.
  controller.syncUserIdentitySilent(userIdentityKey);

  const [snapshot, setSnapshot] = useState<Stage4State>(() =>
    controller.getState()
  );

  useEffect(() => {
    setSnapshot(controller.getState());
    return controller.subscribe(() => {
      setSnapshot(controller.getState());
    });
  }, [controller]);

  useEffect(() => {
    controller.setUserIdentity(userIdentityKey);
    setSnapshot(controller.getState());
  }, [controller, userIdentityKey]);

  const effectiveState =
    snapshot.sessionUserKey === userIdentityKey
      ? snapshot
      : createInitialStage4State(userIdentityKey);

  const fetchGoals = useCallback(
    (params?: SavingsGoalListParams, options?: Stage4FetchOptions) =>
      controller.fetchGoals(params, options),
    [controller]
  );

  const fetchGoalsSummary = useCallback(
    (params?: SavingsGoalSummaryParams, options?: Stage4FetchOptions) =>
      controller.fetchGoalsSummary(params, options),
    [controller]
  );

  const fetchGoalDetail = useCallback(
    (goalId: number, options?: Stage4FetchOptions) =>
      controller.fetchGoalDetail(goalId, options),
    [controller]
  );

  const fetchUpcomingExpenses = useCallback(
    (params?: UpcomingExpenseListParams, options?: Stage4FetchOptions) =>
      controller.fetchUpcomingExpenses(params, options),
    [controller]
  );

  const fetchMonthlyCommitments = useCallback(
    (params: MonthlyCommitmentsParams, options?: Stage4FetchOptions) =>
      controller.fetchMonthlyCommitments(params, options),
    [controller]
  );

  const fetchRecurringRules = useCallback(
    (params?: RecurringExpenseListParams, options?: Stage4FetchOptions) =>
      controller.fetchRecurringRules(params, options),
    [controller]
  );

  const fetchRecurringRuleDetail = useCallback(
    (ruleId: number, options?: Stage4FetchOptions) =>
      controller.fetchRecurringRuleDetail(ruleId, options),
    [controller]
  );

  const createGoal = useCallback(
    (payload: CreateSavingsGoalRequest) => controller.createGoal(payload),
    [controller]
  );

  const updateGoal = useCallback(
    (
      goalId: number,
      payload: UpdateSavingsGoalRequest,
      method: "PUT" | "PATCH" = "PUT"
    ) => controller.updateGoal(goalId, payload, method),
    [controller]
  );

  const archiveGoal = useCallback(
    (goalId: number) => controller.archiveGoal(goalId),
    [controller]
  );

  const deleteGoal = useCallback(
    (goalId: number) => controller.deleteGoal(goalId),
    [controller]
  );

  const addGoalContribution = useCallback(
    (goalId: number, payload: CreateSavingsGoalContributionRequest) =>
      controller.addGoalContribution(goalId, payload),
    [controller]
  );

  const reverseGoalContribution = useCallback(
    (
      goalId: number,
      contributionId: number,
      payload?: ReverseSavingsGoalContributionRequest
    ) => controller.reverseGoalContribution(goalId, contributionId, payload),
    [controller]
  );

  const createUpcomingExpense = useCallback(
    (payload: CreateUpcomingExpenseRequest) =>
      controller.createUpcomingExpense(payload),
    [controller]
  );

  const updateUpcomingExpense = useCallback(
    (
      expenseId: number,
      payload: UpdateUpcomingExpenseRequest,
      method: "PUT" | "PATCH" = "PUT"
    ) => controller.updateUpcomingExpense(expenseId, payload, method),
    [controller]
  );

  const payUpcomingExpense = useCallback(
    (expenseId: number, payload?: PayUpcomingExpenseRequest) =>
      controller.payUpcomingExpense(expenseId, payload),
    [controller]
  );

  const skipUpcomingExpense = useCallback(
    (expenseId: number) => controller.skipUpcomingExpense(expenseId),
    [controller]
  );

  const cancelUpcomingExpense = useCallback(
    (expenseId: number) => controller.cancelUpcomingExpense(expenseId),
    [controller]
  );

  const createRecurringRule = useCallback(
    (payload: CreateRecurringExpenseRuleRequest) =>
      controller.createRecurringRule(payload),
    [controller]
  );

  const updateRecurringRule = useCallback(
    (
      ruleId: number,
      payload: UpdateRecurringExpenseRuleRequest,
      method: "PUT" | "PATCH" = "PUT"
    ) => controller.updateRecurringRule(ruleId, payload, method),
    [controller]
  );

  const pauseRecurringRule = useCallback(
    (ruleId: number) => controller.pauseRecurringRule(ruleId),
    [controller]
  );

  const resumeRecurringRule = useCallback(
    (ruleId: number, payload?: ResumeRecurringExpenseRuleRequest) =>
      controller.resumeRecurringRule(ruleId, payload),
    [controller]
  );

  const ensureStage4ExchangeRates = useCallback(
    (baseCurrencies: ReadonlyArray<string>) =>
      controller.ensureExchangeRates(baseCurrencies),
    [controller]
  );

  const getVerifiedExchangeRate = useCallback(
    (fromCurrency: string, toCurrency: string) => {
      void ratesVersion;
      return controller.getVerifiedExchangeRate(fromCurrency, toCurrency);
    },
    [controller, ratesVersion]
  );

  const convertAmountSafely = useCallback(
    (amount: number, fromCurrency: string, toCurrency: string) => {
      void ratesVersion;
      return controller.convertAmountSafely(amount, fromCurrency, toCurrency);
    },
    [controller, ratesVersion]
  );

  const summarizeGoalsInDisplayCurrency = useCallback(
    (options?: {
      displayCurrency?: SupportedCurrency;
      includeArchivedInTotals?: boolean;
    }) => {
      void ratesVersion;
      return controller.summarizeGoalsInDisplayCurrency(options);
    },
    [controller, ratesVersion]
  );

  const summarizeUpcomingCommitments = useCallback(
    (params: {
      monthKey: string;
      includeOverdue?: boolean;
      referenceDate?: string;
      displayCurrency?: SupportedCurrency;
    }) => {
      void ratesVersion;
      return controller.summarizeUpcomingCommitments(params);
    },
    [controller, ratesVersion]
  );

  const clearErrors = useCallback(() => controller.clearErrors(), [controller]);

  const value = useMemo<Stage4ContextValue>(
    () => ({
      ...effectiveState,
      ratesVersion,
      fetchGoals,
      fetchGoalsSummary,
      fetchGoalDetail,
      fetchUpcomingExpenses,
      fetchMonthlyCommitments,
      fetchRecurringRules,
      fetchRecurringRuleDetail,
      createGoal,
      updateGoal,
      archiveGoal,
      deleteGoal,
      addGoalContribution,
      reverseGoalContribution,
      createUpcomingExpense,
      updateUpcomingExpense,
      payUpcomingExpense,
      skipUpcomingExpense,
      cancelUpcomingExpense,
      createRecurringRule,
      updateRecurringRule,
      pauseRecurringRule,
      resumeRecurringRule,
      ensureExchangeRates: ensureStage4ExchangeRates,
      getVerifiedExchangeRate,
      convertAmountSafely,
      summarizeGoalsInDisplayCurrency,
      summarizeUpcomingCommitments,
      clearErrors,
    }),
    [
      effectiveState,
      ratesVersion,
      fetchGoals,
      fetchGoalsSummary,
      fetchGoalDetail,
      fetchUpcomingExpenses,
      fetchMonthlyCommitments,
      fetchRecurringRules,
      fetchRecurringRuleDetail,
      createGoal,
      updateGoal,
      archiveGoal,
      deleteGoal,
      addGoalContribution,
      reverseGoalContribution,
      createUpcomingExpense,
      updateUpcomingExpense,
      payUpcomingExpense,
      skipUpcomingExpense,
      cancelUpcomingExpense,
      createRecurringRule,
      updateRecurringRule,
      pauseRecurringRule,
      resumeRecurringRule,
      ensureStage4ExchangeRates,
      getVerifiedExchangeRate,
      convertAmountSafely,
      summarizeGoalsInDisplayCurrency,
      summarizeUpcomingCommitments,
      clearErrors,
    ]
  );

  return (
    <Stage4Context.Provider value={value}>{children}</Stage4Context.Provider>
  );
};

export const useStage4 = (): Stage4ContextValue => {
  const context = useContext(Stage4Context);
  if (context === undefined) {
    throw new Error("useStage4 must be used within a Stage4Provider");
  }
  return context;
};
