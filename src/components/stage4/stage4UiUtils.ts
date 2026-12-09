import {
  CreateSavingsGoalContributionRequest,
  CreateSavingsGoalRequest,
  SavingsGoal,
  SavingsGoalContributionEntryType,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalStatus,
  SavingsGoalsCurrencySummary,
  SupportedCurrency,
  UpdateSavingsGoalRequest,
} from "../../types/index.js";
import {
  Stage4AvailabilityState,
  Stage4ResourceError,
} from "../../context/Stage4Context.js";
import { SavingsGoalWithProgress } from "../../services/api.js";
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
