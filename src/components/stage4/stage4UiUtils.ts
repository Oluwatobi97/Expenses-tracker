import {
  CreateSavingsGoalContributionRequest,
  CreateSavingsGoalRequest,
  MonthlyCommitmentsSummary,
  SavingsGoal,
  SavingsGoalContributionEntryType,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalStatus,
  SavingsGoalsCurrencySummary,
  SupportedCurrency,
  UpcomingExpense,
  UpcomingExpenseDueStatusResult,
  UpcomingExpenseStatus,
  UpdateSavingsGoalRequest,
  RecurrenceFrequency,
  RecurringExpenseRule,
  defaultCategories,
} from "../../types/index.js";
import {
  Stage4AvailabilityState,
  Stage4ResourceError,
} from "../../context/Stage4Context.js";
import {
  ApiError,
  CreateUpcomingExpenseRequest,
  PayUpcomingExpenseRequest,
  SavingsGoalWithProgress,
  UpdateUpcomingExpenseRequest,
  CreateRecurringExpenseRuleRequest,
  UpdateRecurringExpenseRuleRequest,
} from "../../services/api.js";
import { fromMinorUnits, toMinorUnits } from "../../utils/financial.js";
import {
  MAX_FX_RATE_18_8,
  MAX_NUMERIC_14_2,
  computeRoundedNgnEquivalent,
  normalizeFxRate,
} from "../../utils/fxConversion.js";
import {
  parseCanonicalGoalDate,
  validateGoalWithdrawal,
} from "../../utils/savingsGoals.js";
import {
  calculateUpcomingExpenseDueStatus,
  parseStrictCanonicalDate,
} from "../../utils/upcomingExpenses.js";

export const SUPPORTED_STAGE4_CURRENCIES: ReadonlyArray<{
  code: SupportedCurrency;
  label: string;
  symbol: string;
}> = [
  { code: "NGN", label: "Nigerian Naira", symbol: "₦" },
  { code: "USD", label: "US Dollar", symbol: "$" },
  { code: "EUR", label: "Euro", symbol: "€" },
  { code: "GBP", label: "British Pound", symbol: "£" },
];

export const STAGE4_GOAL_CATEGORIES: ReadonlyArray<string> = [
  "Emergency Fund",
  "Retirement",
  "Vacation Fund",
  "Housing",
  "Education",
  "Investments",
  "Health & Wellness",
  "Business Reserve",
];

const DEFAULT_EXPENSE_CATEGORY_NAMES = defaultCategories
  .filter((cat) => cat.type === "expense")
  .map((cat) => cat.name);

export const STAGE4_EXPENSE_CATEGORIES: ReadonlyArray<string> = Array.from(
  new Set([
    ...DEFAULT_EXPENSE_CATEGORY_NAMES,
    "Subscriptions",
    "Healthcare",
    "Insurance",
    "Education",
    "Debt Payment",
    "Taxes & Fees",
    "Uncategorized",
  ])
);

const CURRENCY_SET = new Set<string>(
  SUPPORTED_STAGE4_CURRENCIES.map((item) => item.code)
);

export type GoalsAndBillsTab =
  | "savings-goals"
  | "upcoming-expenses"
  | "recurring-bills";

export type GoalStatusFilter = "all" | SavingsGoalStatus;

export interface SavingsGoalsOverviewMetrics {
  totalVisibleGoals: number;
  nonArchivedGoalsCount: number;
  activeGoalsCount: number;
  completedGoalsCount: number;
  archivedGoalsCount: number;
  displayCurrency: SupportedCurrency;
  hasMultipleCurrencies: boolean;
  conversionUnavailable: boolean;
  totalTargetConverted: number | null;
  totalCurrentConverted: number | null;
  totalRemainingConverted: number | null;
  overallProgressPercentage: number | null;
}

export type Stage4UiCondition =
  | "none"
  | "auth_expired"
  | "schema_not_ready"
  | "disabled"
  | "error";

export function toStage4Currency(
  raw: string | undefined | null,
  fallback: SupportedCurrency = "NGN"
): SupportedCurrency {
  if (typeof raw !== "string") {
    return fallback;
  }
  const upper = raw.trim().toUpperCase();
  return CURRENCY_SET.has(upper) ? (upper as SupportedCurrency) : fallback;
}

export function getCurrencySymbol(currencyCode: string): string {
  const code = toStage4Currency(currencyCode);
  return (
    SUPPORTED_STAGE4_CURRENCIES.find((item) => item.code === code)?.symbol ??
    code
  );
}

export function formatGoalMoney(
  amount: number | null | undefined,
  currencyCode: string
): string {
  if (
    amount === null ||
    amount === undefined ||
    typeof amount !== "number" ||
    !Number.isFinite(amount)
  ) {
    return "Unavailable";
  }

  const normalized =
    typeof currencyCode === "string" ? currencyCode.trim().toUpperCase() : "";
  if (!CURRENCY_SET.has(normalized)) {
    return "Unavailable";
  }

  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: normalized as SupportedCurrency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatGoalDate(dateInput: string | null | undefined): string {
  const parsed = parseCanonicalGoalDate(dateInput);
  if (!parsed) {
    return "—";
  }
  const monthLabel = MONTH_ABBR[parsed.month - 1] ?? "";
  return `${String(parsed.day).padStart(2, "0")} ${monthLabel} ${parsed.year}`;
}

export function getLocalTodayIsoDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatGoalStatusLabel(status: SavingsGoalStatus): string {
  switch (status) {
    case "active":
      return "Active";
    case "completed":
      return "Completed";
    case "archived":
      return "Archived";
    default:
      return "Unknown";
  }
}

export function formatContributionTypeLabel(
  entryType: SavingsGoalContributionEntryType
): string {
  switch (entryType) {
    case "deposit":
      return "Deposit";
    case "withdrawal":
      return "Withdrawal";
    case "reversal":
      return "Reversal";
    default:
      return "Entry";
  }
}

const STATUS_SORT_ORDER: Record<SavingsGoalStatus, number> = {
  active: 0,
  completed: 1,
  archived: 2,
};

export function filterAndSortSavingsGoals(
  goals: ReadonlyArray<SavingsGoalWithProgress>,
  filter: GoalStatusFilter
): SavingsGoalWithProgress[] {
  const filtered =
    filter === "all"
      ? [...goals]
      : goals.filter((item) => item.goal.status === filter);

  return filtered.sort((a, b) => {
    const statusDiff =
      (STATUS_SORT_ORDER[a.goal.status] ?? 9) -
      (STATUS_SORT_ORDER[b.goal.status] ?? 9);
    if (statusDiff !== 0) {
      return statusDiff;
    }
    return b.goal.id - a.goal.id;
  });
}

export function computeSavingsGoalsOverviewMetrics(
  goals: ReadonlyArray<SavingsGoalWithProgress>,
  summary: SavingsGoalsCurrencySummary | null,
  displayCurrency: SupportedCurrency
): SavingsGoalsOverviewMetrics {
  let activeGoalsCount = 0;
  let completedGoalsCount = 0;
  let archivedGoalsCount = 0;

  for (const item of goals) {
    if (item.goal.status === "active") activeGoalsCount += 1;
    else if (item.goal.status === "completed") completedGoalsCount += 1;
    else if (item.goal.status === "archived") archivedGoalsCount += 1;
  }

  const nonArchivedGoalsCount = activeGoalsCount + completedGoalsCount;

  if (!summary) {
    return {
      totalVisibleGoals: goals.length,
      nonArchivedGoalsCount,
      activeGoalsCount,
      completedGoalsCount,
      archivedGoalsCount,
      displayCurrency,
      hasMultipleCurrencies: false,
      conversionUnavailable: nonArchivedGoalsCount > 0,
      totalTargetConverted: nonArchivedGoalsCount === 0 ? 0 : null,
      totalCurrentConverted: nonArchivedGoalsCount === 0 ? 0 : null,
      totalRemainingConverted: nonArchivedGoalsCount === 0 ? 0 : null,
      overallProgressPercentage: nonArchivedGoalsCount === 0 ? 0 : null,
    };
  }

  const conversionUnavailable = Boolean(summary.conversion_unavailable);
  const totalTargetConverted =
    !conversionUnavailable && summary.total_target_converted !== null
      ? summary.total_target_converted
      : null;
  const totalCurrentConverted =
    !conversionUnavailable && summary.total_current_converted !== null
      ? summary.total_current_converted
      : null;
  const totalRemainingConverted =
    !conversionUnavailable && summary.total_remaining_converted !== null
      ? summary.total_remaining_converted
      : null;

  let overallProgressPercentage: number | null = null;
  if (
    !conversionUnavailable &&
    totalTargetConverted !== null &&
    totalCurrentConverted !== null
  ) {
    if (totalTargetConverted > 0) {
      const targetMinor = toMinorUnits(totalTargetConverted);
      const currentMinor = toMinorUnits(totalCurrentConverted);
      if (targetMinor > 0) {
        overallProgressPercentage =
          Math.round((currentMinor / targetMinor) * 100 * 100) / 100;
      }
    } else if (nonArchivedGoalsCount === 0) {
      overallProgressPercentage = 0;
    }
  }

  return {
    totalVisibleGoals: goals.length,
    nonArchivedGoalsCount,
    activeGoalsCount,
    completedGoalsCount,
    archivedGoalsCount,
    displayCurrency: summary.display_currency ?? displayCurrency,
    hasMultipleCurrencies: summary.has_multiple_currencies,
    conversionUnavailable,
    totalTargetConverted,
    totalCurrentConverted,
    totalRemainingConverted,
    overallProgressPercentage,
  };
}

export function canMutateGoalContributions(goal: Pick<SavingsGoal, "status">): boolean {
  return goal.status === "active";
}

export function canDeleteGoalFromCard(
  item: Pick<SavingsGoalWithProgress, "progress">
): boolean {
  return item.progress.contribution_count === 0;
}

export function canReverseContributionEntry(
  entry: Pick<SavingsGoalContributionLedgerEntry, "entry_type" | "is_reversed">,
  goalStatus: SavingsGoalStatus
): boolean {
  if (goalStatus === "archived") {
    return false;
  }
  if (entry.entry_type === "reversal") {
    return false;
  }
  return entry.is_reversed !== true;
}

export function classifyStage4UiCondition(
  error: Stage4ResourceError | null,
  availability: Stage4AvailabilityState
): Stage4UiCondition {
  if (error?.status === 401) {
    return "auth_expired";
  }
  if (
    availability.status === "schema_not_ready" ||
    error?.errorCode === "stage4_schema_not_ready" ||
    error?.status === 503
  ) {
    return "schema_not_ready";
  }
  if (availability.status === "disabled") {
    return "disabled";
  }
  if (error) {
    return "error";
  }
  return "none";
}

export interface GoalFormDraft {
  name: string;
  category: string;
  customCategory?: string;
  targetAmount: string;
  currency: SupportedCurrency;
  targetDate: string;
  notes: string;
  status: SavingsGoalStatus;
}

export interface GoalFormValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  createPayload?: CreateSavingsGoalRequest;
  updatePayload?: UpdateSavingsGoalRequest;
}

export function validateGoalFormInput(
  draft: GoalFormDraft,
  options: {
    mode: "create" | "edit";
    hasExistingContributions?: boolean;
    originalCurrency?: string;
  }
): GoalFormValidationResult {
  const errors: Record<string, string> = {};

  const trimmedName = draft.name.trim();
  if (!trimmedName) {
    errors.name = "Goal name is required.";
  } else if (trimmedName.length > 120) {
    errors.name = "Goal name cannot exceed 120 characters.";
  }

  const resolvedCategory = (
    draft.category === "__custom__" ? draft.customCategory ?? "" : draft.category
  ).trim();
  if (resolvedCategory.length > 100) {
    errors.category = "Category cannot exceed 100 characters.";
  }

  const rawTarget = draft.targetAmount.trim();
  const numericTarget = rawTarget === "" ? NaN : Number(rawTarget);
  if (
    !rawTarget ||
    !Number.isFinite(numericTarget) ||
    numericTarget <= 0 ||
    toMinorUnits(numericTarget) <= 0
  ) {
    errors.targetAmount = "Target amount must be greater than zero.";
  } else if (numericTarget > MAX_NUMERIC_14_2) {
    errors.targetAmount = `Target amount cannot exceed ${MAX_NUMERIC_14_2.toLocaleString("en-NG")}.`;
  }

  if (!CURRENCY_SET.has(draft.currency)) {
    errors.currency = "Currency must be NGN, USD, EUR, or GBP.";
  } else if (
    options.mode === "edit" &&
    options.hasExistingContributions &&
    options.originalCurrency &&
    draft.currency !== options.originalCurrency.toUpperCase()
  ) {
    errors.currency =
      "Currency cannot be changed once contributions have been recorded.";
  }

  const trimmedDate = draft.targetDate.trim();
  if (trimmedDate && !parseCanonicalGoalDate(trimmedDate)) {
    errors.targetDate = "Enter a valid target date (YYYY-MM-DD).";
  }

  const trimmedNotes = draft.notes.trim();
  if (trimmedNotes.length > 2000) {
    errors.notes = "Notes cannot exceed 2000 characters.";
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  const normalizedTarget = fromMinorUnits(toMinorUnits(numericTarget));
  const categoryValue = resolvedCategory || "Emergency Fund";
  const targetDateValue = trimmedDate ? trimmedDate : null;
  const notesValue = trimmedNotes ? trimmedNotes : null;

  if (options.mode === "create") {
    return {
      valid: true,
      errors: {},
      createPayload: {
        name: trimmedName,
        category: categoryValue,
        target_amount: normalizedTarget,
        currency: draft.currency,
        target_date: targetDateValue,
        notes: notesValue,
      },
    };
  }

  const updatePayload: UpdateSavingsGoalRequest = {
    name: trimmedName,
    category: categoryValue,
    target_amount: normalizedTarget,
    target_date: targetDateValue,
    status: draft.status,
    notes: notesValue,
  };

  if (!options.hasExistingContributions) {
    updatePayload.currency = draft.currency;
  }

  return {
    valid: true,
    errors: {},
    updatePayload,
  };
}

export const FX_SOURCE_API_VERIFIED = "exchangerate_api_verified";
export const FX_SOURCE_USER_CONFIRMED = "user_confirmed_rate";

export interface ConfirmedFxRateSnapshot {
  currency: SupportedCurrency;
  fxRateToNgn: number;
  fxSource: string;
}

export interface FxRateConfirmationState {
  fxRateToNgn: string;
  fxSource: string;
  confirmedSnapshot: ConfirmedFxRateSnapshot | null;
}

export function formatVerifiedLiveRateInput(
  rate: number | null | undefined
): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate) || rate <= 0) {
    return "";
  }
  try {
    const rounded6 = Number(rate.toFixed(6));
    if (Number.isFinite(rounded6) && rounded6 > 0) {
      return String(normalizeFxRate(rounded6));
    }
    return String(normalizeFxRate(rate));
  } catch {
    return "";
  }
}

export function parseNormalizedContributionFxRate(rawRate: string): number | null {
  const trimmed = rawRate.trim();
  if (!trimmed) {
    return null;
  }
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > MAX_FX_RATE_18_8) {
    return null;
  }
  try {
    return normalizeFxRate(numeric);
  } catch {
    return null;
  }
}

export function getNormalizedVerifiedLiveRate(
  verifiedLiveRate: number | null | undefined
): number | null {
  const formatted = formatVerifiedLiveRateInput(verifiedLiveRate);
  if (!formatted) {
    return null;
  }
  return parseNormalizedContributionFxRate(formatted);
}

export function isLiveVerifiedRateMatch(
  rateInput: string,
  verifiedLiveRate: number | null | undefined
): boolean {
  const normalizedLive = getNormalizedVerifiedLiveRate(verifiedLiveRate);
  if (normalizedLive === null) {
    return false;
  }
  const currentNormalized = parseNormalizedContributionFxRate(rateInput);
  return currentNormalized !== null && currentNormalized === normalizedLive;
}

export function createConfirmedFxRateSnapshot(
  rateInput: string,
  sourceInput: string,
  currency: SupportedCurrency
): ConfirmedFxRateSnapshot | null {
  if (currency === "NGN") {
    return {
      currency: "NGN",
      fxRateToNgn: 1,
      fxSource: "identity_ngn",
    };
  }
  const normalizedRate = parseNormalizedContributionFxRate(rateInput);
  const trimmedSource = sourceInput.trim();
  if (
    normalizedRate === null ||
    !trimmedSource ||
    trimmedSource === "identity_ngn" ||
    trimmedSource.length > 100
  ) {
    return null;
  }
  return {
    currency,
    fxRateToNgn: normalizedRate,
    fxSource: trimmedSource,
  };
}

export function doesConfirmedFxSnapshotMatch(
  snapshot: ConfirmedFxRateSnapshot | null | undefined,
  rateInput: string,
  sourceInput: string,
  currency: SupportedCurrency
): boolean {
  if (!snapshot || currency === "NGN" || snapshot.currency !== currency) {
    return false;
  }
  const currentNormalized = parseNormalizedContributionFxRate(rateInput);
  if (currentNormalized === null) {
    return false;
  }
  const currentSource = sourceInput.trim();
  if (
    !currentSource ||
    currentSource === "identity_ngn" ||
    currentSource.length > 100
  ) {
    return false;
  }
  return (
    snapshot.fxRateToNgn === currentNormalized &&
    snapshot.fxSource === currentSource
  );
}

export function initFxRateConfirmationState(
  goalCurrency: SupportedCurrency,
  verifiedLiveRate: number | null
): FxRateConfirmationState {
  if (goalCurrency === "NGN") {
    return {
      fxRateToNgn: "1",
      fxSource: "identity_ngn",
      confirmedSnapshot: null,
    };
  }
  const formattedLive = formatVerifiedLiveRateInput(verifiedLiveRate);
  if (formattedLive) {
    return {
      fxRateToNgn: formattedLive,
      fxSource: FX_SOURCE_API_VERIFIED,
      confirmedSnapshot: null,
    };
  }
  return {
    fxRateToNgn: "",
    fxSource: FX_SOURCE_USER_CONFIRMED,
    confirmedSnapshot: null,
  };
}

export function applyFxRateEdit(
  state: FxRateConfirmationState,
  nextRateInput: string,
  verifiedLiveRate: number | null
): FxRateConfirmationState {
  const matchesLive = isLiveVerifiedRateMatch(nextRateInput, verifiedLiveRate);
  const nextSource =
    state.fxSource === FX_SOURCE_API_VERIFIED && !matchesLive
      ? FX_SOURCE_USER_CONFIRMED
      : state.fxSource;

  return {
    fxRateToNgn: nextRateInput,
    fxSource: nextSource,
    confirmedSnapshot: null,
  };
}

export function applyFxSourceEdit(
  state: FxRateConfirmationState,
  nextSourceInput: string,
  verifiedLiveRate: number | null
): FxRateConfirmationState {
  const trimmedNext = nextSourceInput.trim();
  const nextSource =
    trimmedNext === FX_SOURCE_API_VERIFIED &&
    !isLiveVerifiedRateMatch(state.fxRateToNgn, verifiedLiveRate)
      ? FX_SOURCE_USER_CONFIRMED
      : nextSourceInput;

  return {
    fxRateToNgn: state.fxRateToNgn,
    fxSource: nextSource,
    confirmedSnapshot: null,
  };
}

export function applyFxConfirmationToggle(
  state: FxRateConfirmationState,
  checked: boolean,
  goalCurrency: SupportedCurrency
): FxRateConfirmationState {
  if (!checked || goalCurrency === "NGN") {
    return {
      ...state,
      confirmedSnapshot: null,
    };
  }
  return {
    ...state,
    confirmedSnapshot: createConfirmedFxRateSnapshot(
      state.fxRateToNgn,
      state.fxSource,
      goalCurrency
    ),
  };
}

export function applyFxRateRetryResult(
  state: FxRateConfirmationState,
  goalCurrency: SupportedCurrency,
  fetchedLiveRate: number | null
): FxRateConfirmationState {
  if (goalCurrency === "NGN") {
    return state;
  }

  const nextRateInput = formatVerifiedLiveRateInput(fetchedLiveRate);
  if (!nextRateInput) {
    if (state.fxSource.trim() === FX_SOURCE_API_VERIFIED) {
      return {
        fxRateToNgn: state.fxRateToNgn,
        fxSource: FX_SOURCE_USER_CONFIRMED,
        confirmedSnapshot: null,
      };
    }
    return state;
  }

  const nextNormalized = parseNormalizedContributionFxRate(nextRateInput);
  const currentNormalized = parseNormalizedContributionFxRate(state.fxRateToNgn);
  const nextSource = FX_SOURCE_API_VERIFIED;
  const rateUnchanged =
    nextNormalized !== null &&
    currentNormalized !== null &&
    nextNormalized === currentNormalized;
  const sourceUnchanged = state.fxSource.trim() === nextSource;

  const preservedSnapshot =
    rateUnchanged &&
    sourceUnchanged &&
    doesConfirmedFxSnapshotMatch(
      state.confirmedSnapshot,
      nextRateInput,
      nextSource,
      goalCurrency
    )
      ? state.confirmedSnapshot
      : null;

  return {
    fxRateToNgn: nextRateInput,
    fxSource: nextSource,
    confirmedSnapshot: preservedSnapshot,
  };
}

export function applyRecordTransactionToggle(
  state: FxRateConfirmationState,
  checked: boolean
): FxRateConfirmationState {
  if (checked) {
    return state;
  }
  return {
    ...state,
    confirmedSnapshot: null,
  };
}

export interface ContributionFormDraft {
  entryType: "deposit" | "withdrawal";
  amount: string;
  occurredOn: string;
  note: string;
  recordTransaction: boolean;
  confirmFxConversion: boolean;
  fxRateToNgn: string;
  fxSource: string;
  confirmedFxSnapshot?: ConfirmedFxRateSnapshot | null;
}

export interface ContributionFormValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  previewNgnAmount: number | null;
  payload?: CreateSavingsGoalContributionRequest;
}

export function validateContributionFormInput(
  draft: ContributionFormDraft,
  context: {
    goalCurrency: SupportedCurrency;
    goalStatus: SavingsGoalStatus;
    currentBalance: number;
    verifiedLiveRate?: number | null;
  }
): ContributionFormValidationResult {
  const errors: Record<string, string> = {};

  if (context.goalStatus === "archived") {
    errors.general = "Cannot record deposits or withdrawals on an archived goal.";
    return { valid: false, errors, previewNgnAmount: null };
  }
  if (context.goalStatus === "completed") {
    errors.general =
      "Cannot record deposits or withdrawals on a completed goal; reopen it first.";
    return { valid: false, errors, previewNgnAmount: null };
  }

  const rawAmount = draft.amount.trim();
  const numericAmount = rawAmount === "" ? NaN : Number(rawAmount);
  if (
    !rawAmount ||
    !Number.isFinite(numericAmount) ||
    numericAmount <= 0 ||
    toMinorUnits(numericAmount) <= 0
  ) {
    errors.amount = "Amount must be greater than zero.";
  } else if (numericAmount > MAX_NUMERIC_14_2) {
    errors.amount = `Amount cannot exceed ${MAX_NUMERIC_14_2.toLocaleString("en-NG")}.`;
  } else if (draft.entryType === "withdrawal") {
    const withdrawalCheck = validateGoalWithdrawal(
      numericAmount,
      context.currentBalance,
      { goalStatus: context.goalStatus }
    );
    if (!withdrawalCheck.valid && withdrawalCheck.error) {
      errors.amount = withdrawalCheck.error;
    }
  }

  const trimmedDate = draft.occurredOn.trim();
  if (trimmedDate && !parseCanonicalGoalDate(trimmedDate)) {
    errors.occurredOn = "Date must be a valid YYYY-MM-DD calendar date.";
  }

  const trimmedNote = draft.note.trim();
  if (trimmedNote.length > 2000) {
    errors.note = "Note cannot exceed 2000 characters.";
  }

  let previewNgnAmount: number | null = null;
  let normalizedRate: number | undefined;
  let trimmedSource: string | undefined;

  if (draft.recordTransaction && context.goalCurrency !== "NGN") {
    const rawRate = draft.fxRateToNgn.trim();
    const numericRate = rawRate === "" ? NaN : Number(rawRate);
    if (
      !rawRate ||
      !Number.isFinite(numericRate) ||
      numericRate <= 0 ||
      numericRate > MAX_FX_RATE_18_8
    ) {
      errors.fxRateToNgn =
        "Enter a verified positive exchange rate to NGN before recording cash flow.";
    } else {
      try {
        normalizedRate = normalizeFxRate(numericRate);
        if (!errors.amount) {
          const normalizedAmt = fromMinorUnits(toMinorUnits(numericAmount));
          previewNgnAmount = computeRoundedNgnEquivalent(
            normalizedAmt,
            normalizedRate
          );
          if (previewNgnAmount <= 0) {
            errors.fxRateToNgn =
              "Converted NGN amount rounds to 0.00; increase the amount or check the exchange rate.";
          }
        }
      } catch (err) {
        errors.fxRateToNgn =
          err instanceof Error ? err.message : "Invalid exchange rate.";
      }
    }

    trimmedSource = draft.fxSource.trim();
    if (!trimmedSource) {
      errors.fxSource = "Provide the exchange rate source.";
    } else if (trimmedSource === "identity_ngn") {
      errors.fxSource = "Foreign currency rates cannot use 'identity_ngn'.";
    } else if (trimmedSource.length > 100) {
      errors.fxSource = "Exchange rate source cannot exceed 100 characters.";
    } else if (
      context.verifiedLiveRate !== undefined &&
      trimmedSource === FX_SOURCE_API_VERIFIED &&
      !isLiveVerifiedRateMatch(draft.fxRateToNgn, context.verifiedLiveRate)
    ) {
      errors.fxSource =
        "Live API source can only be used when the rate matches the verified live exchange rate.";
    }

    if (!draft.confirmFxConversion) {
      errors.confirmFxConversion =
        "Confirm the NGN conversion rate before recording this cash-flow transaction.";
    } else if (draft.confirmedFxSnapshot !== undefined) {
      if (
        !draft.confirmedFxSnapshot ||
        !doesConfirmedFxSnapshotMatch(
          draft.confirmedFxSnapshot,
          draft.fxRateToNgn,
          draft.fxSource,
          context.goalCurrency
        )
      ) {
        errors.confirmFxConversion =
          "Exchange rate or source changed since confirmation. Re-confirm the current NGN conversion rate before submitting.";
      }
    }
  } else if (
    draft.recordTransaction &&
    context.goalCurrency === "NGN" &&
    !errors.amount
  ) {
    previewNgnAmount = fromMinorUnits(toMinorUnits(numericAmount));
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors, previewNgnAmount };
  }

  const normalizedAmount = fromMinorUnits(toMinorUnits(numericAmount));
  const payload: CreateSavingsGoalContributionRequest = {
    entry_type: draft.entryType,
    amount: normalizedAmount,
    currency: context.goalCurrency,
    occurred_on: trimmedDate || undefined,
    note: trimmedNote || null,
    record_transaction: draft.recordTransaction,
  };

  if (draft.recordTransaction) {
    if (context.goalCurrency === "NGN") {
      payload.confirm_fx_conversion = true;
      payload.fx_rate_to_ngn = 1;
      payload.fx_source = "identity_ngn";
      payload.converted_amount_ngn = normalizedAmount;
    } else if (
      normalizedRate !== undefined &&
      trimmedSource &&
      previewNgnAmount !== null
    ) {
      const confirmedRate =
        draft.confirmedFxSnapshot?.fxRateToNgn ?? normalizedRate;
      const confirmedSource =
        draft.confirmedFxSnapshot?.fxSource ?? trimmedSource;
      payload.confirm_fx_conversion = true;
      payload.fx_rate_to_ngn = confirmedRate;
      payload.fx_source = confirmedSource;
      payload.converted_amount_ngn = computeRoundedNgnEquivalent(
        normalizedAmount,
        confirmedRate
      );
    }
  }

  return {
    valid: true,
    errors: {},
    previewNgnAmount,
    payload,
  };
}

// ============================================================================
// Upcoming Expenses UI Helpers & Validation
// ============================================================================

export type UpcomingExpenseFilter =
  | "all"
  | "pending"
  | "overdue"
  | "paid"
  | "skipped"
  | "cancelled";

export interface UpcomingExpenseWithDueStatus {
  expense: UpcomingExpense;
  dueStatus: UpcomingExpenseDueStatusResult;
}

export type UpcomingExpenseFilterCounts = Record<UpcomingExpenseFilter, number>;

export function annotateUpcomingExpensesWithDueStatus(
  expenses: ReadonlyArray<UpcomingExpense>,
  referenceDate: string = getLocalTodayIsoDate()
): UpcomingExpenseWithDueStatus[] {
  return expenses.map((expense) => ({
    expense,
    dueStatus: calculateUpcomingExpenseDueStatus(expense, referenceDate),
  }));
}

export function computeUpcomingExpenseFilterCounts(
  items: ReadonlyArray<UpcomingExpenseWithDueStatus>
): UpcomingExpenseFilterCounts {
  const counts: UpcomingExpenseFilterCounts = {
    all: items.length,
    pending: 0,
    overdue: 0,
    paid: 0,
    skipped: 0,
    cancelled: 0,
  };

  for (const item of items) {
    const status = item.expense.status;
    if (status === "pending") {
      counts.pending += 1;
      if (item.dueStatus.is_overdue) {
        counts.overdue += 1;
      }
    } else if (status === "paid") {
      counts.paid += 1;
    } else if (status === "skipped") {
      counts.skipped += 1;
    } else if (status === "cancelled") {
      counts.cancelled += 1;
    }
  }

  return counts;
}

function getUpcomingExpenseSortPriority(item: UpcomingExpenseWithDueStatus): number {
  const { expense, dueStatus } = item;
  if (expense.status === "pending") {
    if (dueStatus.display_state === "overdue") return 0;
    if (dueStatus.display_state === "due_today") return 1;
    if (dueStatus.display_state === "due_soon") return 2;
    return 3;
  }
  if (expense.status === "paid") return 4;
  if (expense.status === "skipped") return 5;
  return 6;
}

export function filterAndSortUpcomingExpenses(
  expenses: ReadonlyArray<UpcomingExpense>,
  filter: UpcomingExpenseFilter,
  referenceDate: string = getLocalTodayIsoDate()
): UpcomingExpenseWithDueStatus[] {
  const annotated = annotateUpcomingExpensesWithDueStatus(expenses, referenceDate);

  const filtered = annotated.filter((item) => {
    switch (filter) {
      case "all":
        return true;
      case "pending":
        return item.expense.status === "pending";
      case "overdue":
        return item.expense.status === "pending" && item.dueStatus.is_overdue;
      case "paid":
        return item.expense.status === "paid";
      case "skipped":
        return item.expense.status === "skipped";
      case "cancelled":
        return item.expense.status === "cancelled";
      default:
        return true;
    }
  });

  return filtered.sort((a, b) => {
    const priorityDiff =
      getUpcomingExpenseSortPriority(a) - getUpcomingExpenseSortPriority(b);
    if (priorityDiff !== 0) {
      return priorityDiff;
    }

    const aDate = a.expense.due_date || "";
    const bDate = b.expense.due_date || "";
    if (a.expense.status === "pending" && b.expense.status === "pending") {
      const dateCmp = aDate.localeCompare(bDate);
      if (dateCmp !== 0) {
        return dateCmp;
      }
      return a.expense.id - b.expense.id;
    }

    const settledCmp = bDate.localeCompare(aDate);
    if (settledCmp !== 0) {
      return settledCmp;
    }
    return b.expense.id - a.expense.id;
  });
}

export function formatUpcomingExpenseStatusLabel(
  status: UpcomingExpenseStatus
): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "paid":
      return "Paid";
    case "skipped":
      return "Skipped";
    case "cancelled":
      return "Cancelled";
    default:
      return "Unknown";
  }
}

export function formatUpcomingExpenseDueTimingLabel(
  expense: Pick<UpcomingExpense, "status" | "paid_at">,
  dueStatus: UpcomingExpenseDueStatusResult
): string {
  if (expense.status === "paid") {
    if (expense.paid_at) {
      const paidDate = expense.paid_at.slice(0, 10);
      if (parseStrictCanonicalDate(paidDate)) {
        return `Paid ${formatGoalDate(paidDate)}`;
      }
    }
    return "Paid";
  }
  if (expense.status === "skipped") {
    return "Skipped";
  }
  if (expense.status === "cancelled") {
    return "Cancelled";
  }
  if (!dueStatus.available || dueStatus.days_until_due === null) {
    return "Schedule unavailable";
  }
  if (dueStatus.is_overdue) {
    const daysOverdue = Math.abs(dueStatus.days_until_due);
    return daysOverdue === 1 ? "Overdue by 1 day" : `Overdue by ${daysOverdue} days`;
  }
  if (dueStatus.is_due_today) {
    return "Due today";
  }
  if (dueStatus.days_until_due === 1) {
    return "Due tomorrow";
  }
  if (dueStatus.is_due_soon) {
    return `Due in ${dueStatus.days_until_due} days`;
  }
  return `Due in ${dueStatus.days_until_due} days`;
}

export interface UpcomingCommitmentsOverviewMetrics {
  monthKey: string;
  includeOverdue: boolean;
  displayCurrency: SupportedCurrency;
  pendingCount: number;
  overdueCount: number;
  dueSoonCount: number;
  commitmentExpenseCount: number;
  totalsByCurrency: MonthlyCommitmentsSummary["totals_by_currency"];
  hasMultipleCurrencies: boolean;
  convertedTotalAmount: number | null;
  conversionUnavailable: boolean;
  hasMissingLiveRate: boolean;
  serverDataSynced: boolean;
}

export function reconcileMonthlyCommitmentsOverview(params: {
  expenses: ReadonlyArray<UpcomingExpense>;
  serverCommitments: MonthlyCommitmentsSummary | null;
  clientCommitments: MonthlyCommitmentsSummary;
  displayCurrency: SupportedCurrency;
  referenceDate: string;
  hasLoadedExpenses: boolean;
}): UpcomingCommitmentsOverviewMetrics {
  const {
    expenses,
    serverCommitments,
    clientCommitments,
    displayCurrency,
    referenceDate,
    hasLoadedExpenses,
  } = params;

  const annotated = annotateUpcomingExpensesWithDueStatus(expenses, referenceDate);
  let pendingCount = 0;
  let overdueCount = 0;
  let dueSoonCount = 0;

  for (const item of annotated) {
    if (item.expense.status !== "pending") continue;
    pendingCount += 1;
    if (item.dueStatus.is_overdue) {
      overdueCount += 1;
    } else if (item.dueStatus.is_due_today || item.dueStatus.is_due_soon) {
      dueSoonCount += 1;
    }
  }

  const useServerBucketsOnly =
    !hasLoadedExpenses && serverCommitments !== null && serverCommitments.available;
  const activeSummary = useServerBucketsOnly
    ? serverCommitments!
    : clientCommitments;

  const totalsByCurrency = activeSummary.available
    ? activeSummary.totals_by_currency
    : [];
  const hasMultipleCurrencies = totalsByCurrency.length > 1;
  const commitmentExpenseCount = totalsByCurrency.reduce(
    (sum, bucket) => sum + bucket.expense_count,
    0
  );

  // Never trust a converted total blindly; require verified FX conversion on the active summary
  // (or matching single currency == displayCurrency).
  let conversionUnavailable = false;
  let convertedTotalAmount: number | null = null;

  if (!activeSummary.available) {
    conversionUnavailable = true;
  } else if (totalsByCurrency.length === 0) {
    conversionUnavailable = false;
    convertedTotalAmount = 0;
  } else {
    const allMatchDisplay = totalsByCurrency.every(
      (bucket) => bucket.currency.trim().toUpperCase() === displayCurrency
    );
    if (allMatchDisplay) {
      const minorSum = totalsByCurrency.reduce(
        (sum, bucket) => sum + toMinorUnits(bucket.total_amount),
        0
      );
      convertedTotalAmount = fromMinorUnits(minorSum);
      conversionUnavailable = false;
    } else if (useServerBucketsOnly) {
      // Server commitments endpoint has no external live FX rates unless verified;
      // never assume conversion when multi-currency.
      if (
        serverCommitments &&
        !serverCommitments.conversion_unavailable &&
        serverCommitments.converted_total_amount !== null &&
        serverCommitments.display_currency === displayCurrency
      ) {
        convertedTotalAmount = serverCommitments.converted_total_amount;
        conversionUnavailable = false;
      } else {
        convertedTotalAmount = null;
        conversionUnavailable = true;
      }
    } else if (
      clientCommitments.conversion_unavailable ||
      clientCommitments.converted_total_amount === null ||
      clientCommitments.display_currency !== displayCurrency
    ) {
      convertedTotalAmount = null;
      conversionUnavailable = true;
    } else {
      convertedTotalAmount = clientCommitments.converted_total_amount;
      conversionUnavailable = false;
    }
  }

  const serverDataSynced = Boolean(
    serverCommitments &&
      serverCommitments.available &&
      serverCommitments.month_key === clientCommitments.month_key &&
      serverCommitments.include_overdue === clientCommitments.include_overdue
  );

  return {
    monthKey: clientCommitments.month_key,
    includeOverdue: clientCommitments.include_overdue,
    displayCurrency,
    pendingCount,
    overdueCount,
    dueSoonCount,
    commitmentExpenseCount,
    totalsByCurrency,
    hasMultipleCurrencies,
    convertedTotalAmount,
    conversionUnavailable,
    hasMissingLiveRate:
      conversionUnavailable &&
      totalsByCurrency.some(
        (b) => b.currency.trim().toUpperCase() !== displayCurrency
      ),
    serverDataSynced,
  };
}

export interface UpcomingExpenseFormDraft {
  title: string;
  category: string;
  customCategory?: string;
  amount: string;
  currency: SupportedCurrency;
  dueDate: string;
  notes: string;
}

export interface UpcomingExpenseFormValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  createPayload?: CreateUpcomingExpenseRequest;
  updatePayload?: UpdateUpcomingExpenseRequest;
}

export function validateUpcomingExpenseFormInput(
  draft: UpcomingExpenseFormDraft,
  options: {
    mode: "create" | "edit";
    expenseStatus?: UpcomingExpenseStatus;
  }
): UpcomingExpenseFormValidationResult {
  const errors: Record<string, string> = {};

  if (
    options.mode === "edit" &&
    options.expenseStatus &&
    options.expenseStatus !== "pending"
  ) {
    errors.general = "Only pending upcoming expenses can be edited.";
    return { valid: false, errors };
  }

  const trimmedTitle = draft.title.trim();
  if (!trimmedTitle) {
    errors.title = "Expense title is required.";
  } else if (trimmedTitle.length > 160) {
    errors.title = "Title cannot exceed 160 characters.";
  }

  const isCustomCategory = draft.category === "__custom__";
  const resolvedCategory = (
    isCustomCategory ? draft.customCategory ?? "" : draft.category
  ).trim();
  if (isCustomCategory && !resolvedCategory) {
    errors.category = "Enter a custom category name.";
  } else if (resolvedCategory.length > 100) {
    errors.category = "Category cannot exceed 100 characters.";
  }

  const rawAmount = draft.amount.trim();
  const numericAmount = rawAmount === "" ? NaN : Number(rawAmount);
  if (
    !rawAmount ||
    !Number.isFinite(numericAmount) ||
    numericAmount <= 0 ||
    toMinorUnits(numericAmount) <= 0
  ) {
    errors.amount = "Amount must be greater than zero.";
  } else if (numericAmount > MAX_NUMERIC_14_2) {
    errors.amount = `Amount cannot exceed ${MAX_NUMERIC_14_2.toLocaleString("en-NG")}.`;
  }

  if (!CURRENCY_SET.has(draft.currency)) {
    errors.currency = "Currency must be NGN, USD, EUR, or GBP.";
  }

  const trimmedDueDate = draft.dueDate.trim();
  if (!trimmedDueDate) {
    errors.dueDate = "Due date is required.";
  } else if (!parseStrictCanonicalDate(trimmedDueDate)) {
    errors.dueDate = "Enter a valid calendar due date (YYYY-MM-DD).";
  }

  const trimmedNotes = draft.notes.trim();
  if (trimmedNotes.length > 2000) {
    errors.notes = "Notes cannot exceed 2000 characters.";
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  const normalizedAmount = fromMinorUnits(toMinorUnits(numericAmount));
  const categoryValue = resolvedCategory || "Uncategorized";
  const notesValue = trimmedNotes ? trimmedNotes : null;

  if (options.mode === "create") {
    return {
      valid: true,
      errors: {},
      createPayload: {
        title: trimmedTitle,
        category: categoryValue,
        amount: normalizedAmount,
        currency: draft.currency,
        due_date: trimmedDueDate,
        notes: notesValue,
      },
    };
  }

  return {
    valid: true,
    errors: {},
    updatePayload: {
      title: trimmedTitle,
      category: categoryValue,
      amount: normalizedAmount,
      currency: draft.currency,
      due_date: trimmedDueDate,
      notes: notesValue,
    },
  };
}

export interface PayUpcomingExpenseFormDraft {
  paymentDate: string;
  confirmFxConversion: boolean;
  fxRateToNgn: string;
  fxSource: string;
  confirmedFxSnapshot?: ConfirmedFxRateSnapshot | null;
}

export interface PayUpcomingExpenseValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  previewNgnAmount: number | null;
  payload?: PayUpcomingExpenseRequest;
}

export function validatePayUpcomingExpenseFormInput(
  draft: PayUpcomingExpenseFormDraft,
  context: {
    expenseAmount: number;
    expenseCurrency: SupportedCurrency;
    expenseStatus: UpcomingExpenseStatus;
    verifiedLiveRate?: number | null;
  }
): PayUpcomingExpenseValidationResult {
  const errors: Record<string, string> = {};

  if (context.expenseStatus !== "pending") {
    errors.general = `This expense is already ${context.expenseStatus} and cannot be paid again.`;
    return { valid: false, errors, previewNgnAmount: null };
  }

  if (
    !Number.isFinite(context.expenseAmount) ||
    context.expenseAmount <= 0 ||
    toMinorUnits(context.expenseAmount) <= 0 ||
    context.expenseAmount > MAX_NUMERIC_14_2
  ) {
    errors.general = "Expense amount is invalid and cannot be paid.";
    return { valid: false, errors, previewNgnAmount: null };
  }

  const normalizedAmount = fromMinorUnits(toMinorUnits(context.expenseAmount));

  const trimmedDate = draft.paymentDate.trim();
  let paidAtIso: string | undefined;
  if (trimmedDate) {
    const parsedDate = parseStrictCanonicalDate(trimmedDate);
    if (!parsedDate) {
      errors.paymentDate = "Enter a valid calendar payment date (YYYY-MM-DD).";
    } else {
      // Noon UTC preserves the chosen calendar date across all local timezones when sliced on server.
      paidAtIso = `${parsedDate.key}T12:00:00.000Z`;
    }
  }

  let previewNgnAmount: number | null = null;
  let normalizedRate: number | undefined;
  let trimmedSource: string | undefined;

  if (context.expenseCurrency === "NGN") {
    previewNgnAmount = normalizedAmount;
  } else {
    const rawRate = draft.fxRateToNgn.trim();
    const numericRate = rawRate === "" ? NaN : Number(rawRate);
    if (
      !rawRate ||
      !Number.isFinite(numericRate) ||
      numericRate <= 0 ||
      numericRate > MAX_FX_RATE_18_8
    ) {
      errors.fxRateToNgn =
        "Enter a positive exchange rate to NGN before paying this expense.";
    } else {
      try {
        normalizedRate = normalizeFxRate(numericRate);
        previewNgnAmount = computeRoundedNgnEquivalent(
          normalizedAmount,
          normalizedRate
        );
        if (previewNgnAmount <= 0) {
          errors.fxRateToNgn =
            "Converted NGN amount rounds to 0.00; check the exchange rate.";
        }
      } catch (err) {
        errors.fxRateToNgn =
          err instanceof Error ? err.message : "Invalid exchange rate.";
      }
    }

    trimmedSource = draft.fxSource.trim();
    if (!trimmedSource) {
      errors.fxSource = "Select an exchange rate source.";
    } else if (
      trimmedSource !== FX_SOURCE_API_VERIFIED &&
      trimmedSource !== FX_SOURCE_USER_CONFIRMED
    ) {
      errors.fxSource =
        "Exchange rate source must be ExchangeRate-API verified or User-confirmed rate.";
    } else if (
      context.verifiedLiveRate !== undefined &&
      trimmedSource === FX_SOURCE_API_VERIFIED &&
      !isLiveVerifiedRateMatch(draft.fxRateToNgn, context.verifiedLiveRate)
    ) {
      errors.fxSource =
        "API-verified source can only be used when the rate matches the verified live exchange rate.";
    }

    if (!draft.confirmFxConversion) {
      errors.confirmFxConversion =
        "Confirm the NGN conversion rate before paying this foreign-currency expense.";
    } else if (draft.confirmedFxSnapshot !== undefined) {
      if (
        !draft.confirmedFxSnapshot ||
        !doesConfirmedFxSnapshotMatch(
          draft.confirmedFxSnapshot,
          draft.fxRateToNgn,
          draft.fxSource,
          context.expenseCurrency
        )
      ) {
        errors.confirmFxConversion =
          "Exchange rate or source changed since confirmation. Re-confirm the current NGN conversion rate before submitting.";
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors, previewNgnAmount };
  }

  if (context.expenseCurrency === "NGN") {
    return {
      valid: true,
      errors: {},
      previewNgnAmount,
      payload: {
        confirm_fx_conversion: true,
        fx_rate_to_ngn: 1,
        fx_source: "identity_ngn",
        converted_amount_ngn: normalizedAmount,
        ...(paidAtIso ? { paid_at: paidAtIso } : {}),
      },
    };
  }

  const confirmedRate = draft.confirmedFxSnapshot?.fxRateToNgn ?? normalizedRate!;
  const confirmedSource = draft.confirmedFxSnapshot?.fxSource ?? trimmedSource!;
  const convertedAmountNgn = computeRoundedNgnEquivalent(
    normalizedAmount,
    confirmedRate
  );

  return {
    valid: true,
    errors: {},
    previewNgnAmount: convertedAmountNgn,
    payload: {
      confirm_fx_conversion: true,
      fx_rate_to_ngn: confirmedRate,
      fx_source: confirmedSource,
      converted_amount_ngn: convertedAmountNgn,
      ...(paidAtIso ? { paid_at: paidAtIso } : {}),
    },
  };
}

export interface ClassifiedUpcomingSettlementError {
  kind:
    | "already_settled"
    | "inactive_rule"
    | "fx_confirmation_required"
    | "auth_expired"
    | "schema_not_ready"
    | "generic";
  message: string;
  shouldRefreshExpenses: boolean;
}

export function classifyUpcomingExpenseActionError(
  err: unknown,
  fallbackMessage: string
): ClassifiedUpcomingSettlementError {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      return {
        kind: "auth_expired",
        message:
          err.message ||
          "Your session has expired. Please sign in again to continue.",
        shouldRefreshExpenses: false,
      };
    }
    if (err.status === 503 || err.errorCode === "stage4_schema_not_ready") {
      return {
        kind: "schema_not_ready",
        message:
          err.message ||
          "Stage 4 database setup is required before modifying upcoming expenses.",
        shouldRefreshExpenses: false,
      };
    }
    if (
      err.status === 409 &&
      err.errorCode === "occurrence_already_settled"
    ) {
      return {
        kind: "already_settled",
        message:
          "This upcoming expense has already been settled. Your list and commitments have been refreshed.",
        shouldRefreshExpenses: true,
      };
    }
    if (err.status === 409 && err.errorCode === "inactive_rule") {
      return {
        kind: "inactive_rule",
        message:
          "The parent recurring bill is currently paused. Resume the recurring bill before paying or skipping this occurrence, or cancel this occurrence instead.",
        shouldRefreshExpenses: true,
      };
    }
    if (err.errorCode === "fx_confirmation_required") {
      return {
        kind: "fx_confirmation_required",
        message: err.message,
        shouldRefreshExpenses: false,
      };
    }
    return {
      kind: "generic",
      message: err.message || fallbackMessage,
      shouldRefreshExpenses: false,
    };
  }

  return {
    kind: "generic",
    message: err instanceof Error ? err.message : fallbackMessage,
    shouldRefreshExpenses: false,
  };
}

// ============================================================================
// Recurring Bills UI Helpers & Validation
// ============================================================================

export type RecurringRuleFilter = "all" | "active" | "paused";

export function formatRecurrenceFrequencyLabel(
  frequency: string | undefined | null,
  intervalCount: number = 1
): string {
  if (!frequency) return "Recurring";
  const norm = frequency.trim().toLowerCase();
  const interval = Number.isInteger(intervalCount) && intervalCount > 0 ? intervalCount : 1;

  switch (norm) {
    case "weekly":
      return interval === 1 ? "Weekly" : `Every ${interval} weeks`;
    case "biweekly":
      return interval === 1 ? "Bi-weekly" : `Every ${interval} bi-weeks`;
    case "monthly":
      return interval === 1 ? "Monthly" : `Every ${interval} months`;
    case "quarterly":
      return interval === 1 ? "Quarterly" : `Every ${interval} quarters`;
    case "yearly":
      return interval === 1 ? "Yearly" : `Every ${interval} years`;
    default:
      return frequency;
  }
}

export function formatRecurringRuleStatusLabel(
  rule: Pick<RecurringExpenseRule, "is_active" | "end_date">
): string {
  if (!rule.is_active) {
    return "Paused";
  }
  if (rule.end_date) {
    const today = getLocalTodayIsoDate();
    if (rule.end_date < today) {
      return "Ended";
    }
  }
  return "Active";
}

export function filterAndSortRecurringRules(
  rules: ReadonlyArray<RecurringExpenseRule>,
  filter: RecurringRuleFilter,
  searchQuery: string = ""
): RecurringExpenseRule[] {
  const query = searchQuery.trim().toLowerCase();

  const filtered = rules.filter((rule) => {
    if (filter === "active" && !rule.is_active) return false;
    if (filter === "paused" && rule.is_active) return false;

    if (query) {
      const matchTitle = rule.title.toLowerCase().includes(query);
      const matchCategory = rule.category.toLowerCase().includes(query);
      const matchNotes = rule.notes ? rule.notes.toLowerCase().includes(query) : false;
      if (!matchTitle && !matchCategory && !matchNotes) {
        return false;
      }
    }
    return true;
  });

  return filtered.sort((a, b) => {
    if (a.is_active !== b.is_active) {
      return a.is_active ? -1 : 1;
    }
    const dateCmp = (a.next_due_date || "").localeCompare(b.next_due_date || "");
    if (dateCmp !== 0) {
      return dateCmp;
    }
    return b.id - a.id;
  });
}

export interface RecurringRuleFormDraft {
  title: string;
  category: string;
  customCategory?: string;
  amount: string;
  currency: SupportedCurrency;
  frequency: RecurrenceFrequency;
  intervalCount: string;
  anchorDay: string;
  nextDueDate: string;
  endDate: string;
  notes: string;
  createInitialOccurrence: boolean;
}

export interface RecurringRuleFormValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  createPayload?: CreateRecurringExpenseRuleRequest;
  updatePayload?: UpdateRecurringExpenseRuleRequest;
}

export function validateRecurringRuleFormInput(
  draft: RecurringRuleFormDraft,
  options: { mode: "create" | "edit" }
): RecurringRuleFormValidationResult {
  const errors: Record<string, string> = {};

  const trimmedTitle = draft.title.trim();
  if (!trimmedTitle) {
    errors.title = "Rule title is required.";
  } else if (trimmedTitle.length > 160) {
    errors.title = "Title cannot exceed 160 characters.";
  }

  const isCustomCat = draft.category === "__custom__";
  const resolvedCategory = (
    isCustomCat ? draft.customCategory ?? "" : draft.category
  ).trim();
  if (isCustomCat && !resolvedCategory) {
    errors.category = "Enter a custom category name.";
  } else if (resolvedCategory.length > 100) {
    errors.category = "Category cannot exceed 100 characters.";
  }

  const rawAmount = draft.amount.trim();
  const numericAmount = rawAmount === "" ? NaN : Number(rawAmount);
  if (
    !rawAmount ||
    !Number.isFinite(numericAmount) ||
    numericAmount <= 0 ||
    toMinorUnits(numericAmount) <= 0
  ) {
    errors.amount = "Amount must be greater than zero.";
  } else if (numericAmount > MAX_NUMERIC_14_2) {
    errors.amount = `Amount cannot exceed ${MAX_NUMERIC_14_2.toLocaleString("en-NG")}.`;
  }

  if (!CURRENCY_SET.has(draft.currency)) {
    errors.currency = "Currency must be NGN, USD, EUR, or GBP.";
  }

  const validFrequencies = new Set<RecurrenceFrequency>([
    "weekly",
    "biweekly",
    "monthly",
    "quarterly",
    "yearly",
  ]);
  if (!validFrequencies.has(draft.frequency)) {
    errors.frequency = "Select a valid recurrence frequency.";
  }

  const rawInterval = draft.intervalCount.trim();
  const numericInterval = rawInterval === "" ? 1 : Number(rawInterval);
  if (
    !Number.isInteger(numericInterval) ||
    numericInterval < 1 ||
    numericInterval > 9999
  ) {
    errors.intervalCount = "Interval count must be an integer between 1 and 9999.";
  }

  const trimmedNextDue = draft.nextDueDate.trim();
  if (!trimmedNextDue) {
    errors.nextDueDate = "Next due date is required.";
  } else if (!parseStrictCanonicalDate(trimmedNextDue)) {
    errors.nextDueDate = "Enter a valid calendar date (YYYY-MM-DD).";
  }

  const trimmedEndDate = draft.endDate.trim();
  let endDateValue: string | null = null;
  if (trimmedEndDate) {
    if (!parseStrictCanonicalDate(trimmedEndDate)) {
      errors.endDate = "Enter a valid end date (YYYY-MM-DD).";
    } else {
      endDateValue = trimmedEndDate;
      if (trimmedNextDue && parseStrictCanonicalDate(trimmedNextDue) && trimmedEndDate < trimmedNextDue) {
        errors.endDate = "End date cannot be earlier than the next due date.";
      }
    }
  }

  const rawAnchor = draft.anchorDay.trim();
  let anchorDayValue: number | null = null;
  if (rawAnchor) {
    const numAnchor = Number(rawAnchor);
    if (!Number.isInteger(numAnchor) || numAnchor < 1 || numAnchor > 31) {
      errors.anchorDay = "Anchor day must be an integer between 1 and 31.";
    } else {
      anchorDayValue = numAnchor;
    }
  }

  const trimmedNotes = draft.notes.trim();
  if (trimmedNotes.length > 2000) {
    errors.notes = "Notes cannot exceed 2000 characters.";
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  const normalizedAmount = fromMinorUnits(toMinorUnits(numericAmount));
  const categoryValue = resolvedCategory || "Uncategorized";
  const notesValue = trimmedNotes ? trimmedNotes : null;

  if (options.mode === "create") {
    return {
      valid: true,
      errors: {},
      createPayload: {
        title: trimmedTitle,
        category: categoryValue,
        amount: normalizedAmount,
        currency: draft.currency,
        frequency: draft.frequency,
        interval_count: numericInterval,
        anchor_day: anchorDayValue,
        next_due_date: trimmedNextDue,
        end_date: endDateValue,
        notes: notesValue,
        create_initial_occurrence: draft.createInitialOccurrence,
      },
    };
  }

  return {
    valid: true,
    errors: {},
    updatePayload: {
      title: trimmedTitle,
      category: categoryValue,
      amount: normalizedAmount,
      currency: draft.currency,
      frequency: draft.frequency,
      interval_count: numericInterval,
      anchor_day: anchorDayValue,
      next_due_date: trimmedNextDue,
      end_date: endDateValue,
      notes: notesValue,
    },
  };
}

