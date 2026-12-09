import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { SupportedCurrency, UpcomingExpense } from "../../types/index.js";
import { useStage4 } from "../../context/Stage4Context.js";
import {
  CreateUpcomingExpenseRequest,
  PayUpcomingExpenseRequest,
  UpdateUpcomingExpenseRequest,
} from "../../services/api.js";
import { PayUpcomingExpenseModal } from "./PayUpcomingExpenseModal.js";
import { UpcomingExpenseCard } from "./UpcomingExpenseCard.js";
import { UpcomingExpenseFormModal } from "./UpcomingExpenseFormModal.js";
import {
  UpcomingExpenseFilter,
  annotateUpcomingExpensesWithDueStatus,
  classifyStage4UiCondition,
  classifyUpcomingExpenseActionError,
  computeUpcomingExpenseFilterCounts,
  filterAndSortUpcomingExpenses,
  formatGoalMoney,
  getLocalTodayIsoDate,
  reconcileMonthlyCommitmentsOverview,
  toStage4Currency,
} from "./stage4UiUtils.js";

interface UpcomingExpensesSectionProps {
  displayCurrency: SupportedCurrency;
}

const FILTER_TABS: ReadonlyArray<{ id: UpcomingExpenseFilter; label: string }> =
  [
    { id: "all", label: "All" },
    { id: "pending", label: "Pending / Due" },
    { id: "overdue", label: "Overdue" },
    { id: "paid", label: "Paid" },
    { id: "skipped", label: "Skipped" },
    { id: "cancelled", label: "Cancelled" },
  ];

export function UpcomingExpensesSection({
  displayCurrency,
}: UpcomingExpensesSectionProps) {
  const {
    availability,
    upcomingExpenses,
    monthlyCommitments,
    loading,
    errors,
    mutating,
    fetchUpcomingExpenses,
    fetchMonthlyCommitments,
    createUpcomingExpense,
    updateUpcomingExpense,
    payUpcomingExpense,
    skipUpcomingExpense,
    cancelUpcomingExpense,
    ensureExchangeRates,
    getVerifiedExchangeRate,
    convertAmountSafely,
    summarizeUpcomingCommitments,
  } = useStage4();

  const [statusFilter, setStatusFilter] =
    useState<UpcomingExpenseFilter>("all");
  const [includeOverdueInSummary, setIncludeOverdueInSummary] = useState(true);
  const [hasLoadedExpensesOnce, setHasLoadedExpensesOnce] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [formModalState, setFormModalState] = useState<{
    isOpen: boolean;
    mode: "create" | "edit";
    expense: UpcomingExpense | null;
  }>({
    isOpen: false,
    mode: "create",
    expense: null,
  });

  const [payTarget, setPayTarget] = useState<UpcomingExpense | null>(null);
  const [settlementConfirmState, setSettlementConfirmState] = useState<{
    action: "skip" | "cancel";
    expense: UpcomingExpense;
  } | null>(null);
  const [settlementConfirmError, setSettlementConfirmError] = useState<
    string | null
  >(null);

  // Per-expense synchronous guard to prevent duplicate payment/skip/cancel submissions
  const inFlightActionIdsRef = useRef<Set<number>>(new Set());
  const [settlingExpenseIds, setSettlingExpenseIds] = useState<number[]>([]);

  const todayIso = getLocalTodayIsoDate();
  const currentMonthKey = todayIso.slice(0, 7);

  const loadUpcomingData = useCallback(
    async (force = false) => {
      const expensesResult = await fetchUpcomingExpenses(undefined, { force });
      if (expensesResult !== null) {
        setHasLoadedExpensesOnce(true);
      }
      await fetchMonthlyCommitments(
        {
          month: currentMonthKey,
          include_overdue: includeOverdueInSummary,
          reference_date: todayIso,
          display_currency: displayCurrency,
        },
        { force }
      );
    },
    [
      fetchUpcomingExpenses,
      fetchMonthlyCommitments,
      currentMonthKey,
      includeOverdueInSummary,
      todayIso,
      displayCurrency,
    ]
  );

  useEffect(() => {
    void loadUpcomingData(false);
  }, [loadUpcomingData]);

  // Ensure live FX rates are loaded for all pending currencies != displayCurrency
  const distinctPendingCurrenciesKey = useMemo(() => {
    const set = new Set<string>();
    for (const expense of upcomingExpenses) {
      if (expense.status === "pending" && expense.currency) {
        set.add(expense.currency.trim().toUpperCase());
      }
    }
    return Array.from(set).sort().join(",");
  }, [upcomingExpenses]);

  useEffect(() => {
    if (!distinctPendingCurrenciesKey) return;
    const needed = distinctPendingCurrenciesKey
      .split(",")
      .filter((code) => code && code !== displayCurrency);
    if (needed.length === 0) return;
    void ensureExchangeRates(needed);
  }, [distinctPendingCurrenciesKey, displayCurrency, ensureExchangeRates]);

  const refreshCommitmentsOnly = useCallback(async () => {
    await fetchMonthlyCommitments(
      {
        month: currentMonthKey,
        include_overdue: includeOverdueInSummary,
        reference_date: todayIso,
        display_currency: displayCurrency,
      },
      { force: true }
    );
  }, [
    fetchMonthlyCommitments,
    currentMonthKey,
    includeOverdueInSummary,
    todayIso,
    displayCurrency,
  ]);

  const annotatedExpenses = useMemo(
    () => annotateUpcomingExpensesWithDueStatus(upcomingExpenses, todayIso),
    [upcomingExpenses, todayIso]
  );

  const filterCounts = useMemo(
    () => computeUpcomingExpenseFilterCounts(annotatedExpenses),
    [annotatedExpenses]
  );

  const filteredExpenses = useMemo(
    () =>
      filterAndSortUpcomingExpenses(upcomingExpenses, statusFilter, todayIso),
    [upcomingExpenses, statusFilter, todayIso]
  );

  const clientCommitments = useMemo(() => {
    void upcomingExpenses;
    return summarizeUpcomingCommitments({
      monthKey: currentMonthKey,
      includeOverdue: includeOverdueInSummary,
      referenceDate: todayIso,
      displayCurrency,
    });
  }, [
    summarizeUpcomingCommitments,
    upcomingExpenses,
    currentMonthKey,
    includeOverdueInSummary,
    todayIso,
    displayCurrency,
  ]);

  const overview = useMemo(
    () =>
      reconcileMonthlyCommitmentsOverview({
        expenses: upcomingExpenses,
        serverCommitments: monthlyCommitments,
        clientCommitments,
        displayCurrency,
        referenceDate: todayIso,
        hasLoadedExpenses: hasLoadedExpensesOnce || upcomingExpenses.length > 0,
      }),
    [
      upcomingExpenses,
      monthlyCommitments,
      clientCommitments,
      displayCurrency,
      todayIso,
      hasLoadedExpensesOnce,
    ]
  );

  const uiCondition = classifyStage4UiCondition(
    errors.upcomingExpenses,
    availability
  );

  const isAnyMutationRunning =
    mutating.createUpcomingExpense ||
    mutating.updateUpcomingExpense ||
    mutating.payUpcomingExpense ||
    mutating.skipUpcomingExpense ||
    mutating.cancelUpcomingExpense ||
    settlingExpenseIds.length > 0;

  const markItemInFlight = (expenseId: number) => {
    inFlightActionIdsRef.current.add(expenseId);
    setSettlingExpenseIds((prev) =>
      prev.includes(expenseId) ? prev : [...prev, expenseId]
    );
  };

  const clearItemInFlight = (expenseId: number) => {
    inFlightActionIdsRef.current.delete(expenseId);
    setSettlingExpenseIds((prev) => prev.filter((id) => id !== expenseId));
  };

  const handleCreateExpense = async (payload: CreateUpcomingExpenseRequest) => {
    const created = await createUpcomingExpense(payload);
    await refreshCommitmentsOnly();
    setFeedbackBanner({
      type: "success",
      message: `Added upcoming expense "${created.title}".`,
    });
  };

  const handleUpdateExpense = async (
    expenseId: number,
    payload: UpdateUpcomingExpenseRequest
  ) => {
    const updated = await updateUpcomingExpense(expenseId, payload, "PUT");
    await refreshCommitmentsOnly();
    setFeedbackBanner({
      type: "success",
      message: `Updated upcoming expense "${updated.title}".`,
    });
  };

  const handleSubmitPayment = async (
    expenseId: number,
    payload: PayUpcomingExpenseRequest
  ) => {
    if (inFlightActionIdsRef.current.has(expenseId)) {
      return;
    }
    markItemInFlight(expenseId);
    try {
      const result = await payUpcomingExpense(expenseId, payload);
      await fetchUpcomingExpenses(undefined, { force: true });
      await refreshCommitmentsOnly();
      const settledNgn = result.occurrence.paid_amount_ngn;
      setFeedbackBanner({
        type: "success",
        message: `Paid "${result.occurrence.title}"${
          settledNgn !== null && settledNgn !== undefined
            ? ` and recorded ${formatGoalMoney(settledNgn, "NGN")} in cash flow`
            : ""
        }.${
          result.next_occurrence
            ? ` Next recurring bill scheduled for ${result.next_occurrence.due_date}.`
            : ""
        }`,
      });
    } finally {
      clearItemInFlight(expenseId);
    }
  };

  const handleConfirmSettlementAction = async () => {
    if (!settlementConfirmState) return;
    const { action, expense } = settlementConfirmState;
    if (inFlightActionIdsRef.current.has(expense.id) || isAnyMutationRunning) {
      return;
    }

    markItemInFlight(expense.id);
    setSettlementConfirmError(null);

    try {
      if (action === "skip") {
        const result = await skipUpcomingExpense(expense.id);
        await fetchUpcomingExpenses(undefined, { force: true });
        await refreshCommitmentsOnly();
        setSettlementConfirmState(null);
        setFeedbackBanner({
          type: "success",
          message: `Skipped "${result.occurrence.title}" without recording cash flow.${
            result.next_occurrence
              ? ` Next recurring bill scheduled for ${result.next_occurrence.due_date}.`
              : ""
          }`,
        });
      } else {
        const cancelled = await cancelUpcomingExpense(expense.id);
        await fetchUpcomingExpenses(undefined, { force: true });
        await refreshCommitmentsOnly();
        setSettlementConfirmState(null);
        setFeedbackBanner({
          type: "success",
          message: `Cancelled "${cancelled.title}". Safe-to-Spend remains unchanged.`,
        });
      }
    } catch (err) {
      const classified = classifyUpcomingExpenseActionError(
        err,
        action === "skip"
          ? "Failed to skip upcoming expense."
          : "Failed to cancel upcoming expense."
      );
      if (classified.shouldRefreshExpenses) {
        await fetchUpcomingExpenses(undefined, { force: true });
        await refreshCommitmentsOnly();
      }
      setSettlementConfirmError(classified.message);
      setFeedbackBanner({
        type: "error",
        message: classified.message,
      });
    } finally {
      clearItemInFlight(expense.id);
    }
  };

  const handleRetryRates = async () => {
    const currencies = distinctPendingCurrenciesKey
      ? distinctPendingCurrenciesKey.split(",").filter(Boolean)
      : [];
    if (currencies.length > 0) {
      await ensureExchangeRates(currencies);
    }
    await refreshCommitmentsOnly();
  };

  const showInitialLoading =
    loading.upcomingExpenses && upcomingExpenses.length === 0;
  const blockedFromExpenses =
    uiCondition === "auth_expired" ||
    uiCondition === "schema_not_ready" ||
    uiCondition === "disabled";

  return (
    <div className="space-y-6">
      {/* Feedback Banner */}
      {feedbackBanner && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 p-4 rounded-xl border text-sm ${
            feedbackBanner.type === "success"
              ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
              : "bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200"
          }`}
        >
          <div className="flex items-center gap-2.5">
            {feedbackBanner.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{feedbackBanner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Auth Expired State */}
      {uiCondition === "auth_expired" && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-sm font-semibold">Session expired</h2>
              <p className="text-xs mt-1 text-rose-800 dark:text-rose-300">
                Your authentication session has expired. Sign in again to access
                and manage your upcoming expenses.
              </p>
            </div>
          </div>
          <Link
            to="/login"
            className="inline-flex items-center justify-center px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium shrink-0"
          >
            Sign in
          </Link>
        </div>
      )}

      {/* Schema Not Ready State (503) */}
      {uiCondition === "schema_not_ready" && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-sm font-semibold">
                Upcoming Expenses database setup required
              </h2>
              <p className="text-xs mt-1 text-amber-800 dark:text-amber-300">
                {availability.reason ||
                  errors.upcomingExpenses?.message ||
                  "Stage 4 database migrations have not been applied yet."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadUpcomingData(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Disabled / 404 Collection State */}
      {uiCondition === "disabled" && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-2xl bg-gray-100 dark:bg-cadence-surface border border-gray-300 dark:border-gray-700 text-gray-800 dark:text-gray-200"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold">
                Upcoming Expenses currently unavailable
              </h2>
              <p className="text-xs mt-1 text-gray-600 dark:text-gray-400">
                {availability.reason ||
                  "Stage 4 Upcoming Expenses API routes are unavailable on this server."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadUpcomingData(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-xs font-medium shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Generic API Failure State */}
      {uiCondition === "error" && errors.upcomingExpenses && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-sm"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle
              className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400"
              aria-hidden="true"
            />
            <span>{errors.upcomingExpenses.message}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadUpcomingData(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Non-fatal Commitments Summary Error */}
      {!blockedFromExpenses &&
        uiCondition !== "error" &&
        errors.monthlyCommitments && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs"
          >
            <span>
              Server commitments check failed ({errors.monthlyCommitments.message}).
              Live client totals remain calculated from loaded expenses.
            </span>
            <button
              type="button"
              onClick={() => void refreshCommitmentsOnly()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium shrink-0"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              Retry Summary
            </button>
          </div>
        )}

      {/* Missing FX Rate Warning (Never assume 1:1) */}
      {!blockedFromExpenses &&
        overview.totalsByCurrency.length > 0 &&
        overview.conversionUnavailable && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-sm"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5"
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold">
                  Combined {displayCurrency} commitment total unavailable — missing
                  exchange rate
                </p>
                <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
                  Pending bills exist in another currency and live FX rates into{" "}
                  {displayCurrency} could not be verified. Exact native-currency
                  totals are preserved below.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleRetryRates()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Retry Rates
            </button>
          </div>
        )}

      {/* Upcoming Commitments Overview Strip */}
      {!blockedFromExpenses && (
        <section aria-label="Upcoming expenses overview" className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {/* Pending Count */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                Pending Bills
              </span>
              <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                {showInitialLoading ? "—" : overview.pendingCount}
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {overview.dueSoonCount} due within 7 days
              </p>
            </div>

            {/* Overdue Count */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                Overdue Bills
              </span>
              <p
                className={`mt-2 text-2xl font-bold tabular-nums ${
                  overview.overdueCount > 0
                    ? "text-rose-700 dark:text-rose-400"
                    : "text-gray-900 dark:text-white"
                }`}
              >
                {showInitialLoading ? "—" : overview.overdueCount}
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {overview.overdueCount > 0
                  ? "Sorted first for immediate review"
                  : "No overdue scheduled bills"}
              </p>
            </div>

            {/* Monthly Commitments */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                  {overview.monthKey} Commitments ({displayCurrency})
                </span>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-gray-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeOverdueInSummary}
                    onChange={(e) => setIncludeOverdueInSummary(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-gray-300 text-cyan-600 focus:ring-cyan-500"
                  />
                  + Overdue
                </label>
              </div>
              <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                {showInitialLoading
                  ? "—"
                  : overview.conversionUnavailable
                    ? "Unavailable"
                    : formatGoalMoney(
                        overview.convertedTotalAmount,
                        displayCurrency
                      )}
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {overview.commitmentExpenseCount} pending in scope
              </p>
            </div>

            {/* Safe-to-Spend Isolation */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                Safe-to-Spend Impact
              </span>
              <p className="mt-2 text-lg font-bold text-cyan-700 dark:text-cyan-400">
                Advisory Until Paid
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Only paying a bill creates an NGN cash-flow expense.
              </p>
            </div>
          </div>

          {/* Per-currency Breakdown when multiple currencies exist or FX unavailable */}
          {overview.totalsByCurrency.length > 0 &&
            (overview.hasMultipleCurrencies ||
              overview.conversionUnavailable) && (
              <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl px-5 py-3.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
                <span className="font-semibold text-gray-700 dark:text-gray-200">
                  Commitments by currency:
                </span>
                {overview.totalsByCurrency.map((bucket) => (
                  <span
                    key={bucket.currency}
                    className="text-gray-600 dark:text-gray-300 tabular-nums"
                  >
                    <strong className="text-gray-900 dark:text-white">
                      {bucket.currency}
                    </strong>{" "}
                    ({bucket.expense_count}):{" "}
                    {formatGoalMoney(bucket.total_amount, bucket.currency)}
                    {bucket.overdue_count > 0
                      ? ` (${formatGoalMoney(
                          bucket.overdue_pending_amount,
                          bucket.currency
                        )} overdue)`
                      : ""}
                  </span>
                ))}
              </div>
            )}
        </section>
      )}

      {/* Filter Toolbar & Create CTA */}
      {!blockedFromExpenses && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div
            role="group"
            aria-label="Filter upcoming expenses by status"
            className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-gray-100 dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 self-start"
          >
            {FILTER_TABS.map((tab) => {
              const selected = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                    selected
                      ? "bg-white dark:bg-cadence-elevated text-gray-900 dark:text-white shadow-sm"
                      : "text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white"
                  }`}
                >
                  {tab.label}{" "}
                  <span className="text-gray-400 dark:text-gray-500 tabular-nums">
                    ({filterCounts[tab.id]})
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={isAnyMutationRunning}
            onClick={() =>
              setFormModalState({ isOpen: true, mode: "create", expense: null })
            }
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
            Add Upcoming Expense
          </button>
        </div>
      )}

      {/* Initial Loading Skeletons */}
      {showInitialLoading && !blockedFromExpenses && (
        <div
          aria-label="Loading upcoming expenses"
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5"
        >
          {[1, 2, 3].map((slot) => (
            <div
              key={slot}
              className="h-56 rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 p-5 animate-pulse space-y-4"
            >
              <div className="h-4 w-1/2 rounded bg-gray-200 dark:bg-gray-800" />
              <div className="h-7 w-2/3 rounded bg-gray-200 dark:bg-gray-800" />
              <div className="h-3 w-3/4 rounded bg-gray-200 dark:bg-gray-800" />
              <div className="h-9 w-full rounded bg-gray-100 dark:bg-gray-800/70" />
            </div>
          ))}
        </div>
      )}

      {/* Empty States */}
      {!showInitialLoading &&
        !blockedFromExpenses &&
        !errors.upcomingExpenses &&
        upcomingExpenses.length === 0 && (
          <div className="bg-white dark:bg-cadence-surface border border-dashed border-gray-300 dark:border-gray-700 rounded-2xl p-10 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-cyan-50 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400 flex items-center justify-center mx-auto">
              <CalendarClock className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="max-w-md mx-auto space-y-1.5">
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                No upcoming expenses scheduled
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                Add upcoming bills or planned outlays in NGN, USD, EUR, or GBP
                to track due dates without impacting Safe-to-Spend until paid.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setFormModalState({
                  isOpen: true,
                  mode: "create",
                  expense: null,
                })
              }
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-sm font-medium transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Schedule your first expense
            </button>
          </div>
        )}

      {!showInitialLoading &&
        !blockedFromExpenses &&
        upcomingExpenses.length > 0 &&
        filteredExpenses.length === 0 && (
          <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl p-8 text-center space-y-3">
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
              No {statusFilter} upcoming expenses found.
            </p>
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className="px-3.5 py-2 rounded-xl border border-gray-300 dark:border-gray-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800"
            >
              Show all expenses
            </button>
          </div>
        )}

      {/* Expenses Grid */}
      {!showInitialLoading &&
        !blockedFromExpenses &&
        filteredExpenses.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {filteredExpenses.map(({ expense, dueStatus }) => {
              const nativeCurrency = toStage4Currency(expense.currency, "NGN");
              const converted =
                nativeCurrency === displayCurrency
                  ? expense.amount
                  : convertAmountSafely(
                      expense.amount,
                      nativeCurrency,
                      displayCurrency
                    ).amount;
              return (
                <UpcomingExpenseCard
                  key={expense.id}
                  expense={expense}
                  dueStatus={dueStatus}
                  displayCurrency={displayCurrency}
                  convertedDisplayAmount={converted}
                  isBusy={isAnyMutationRunning}
                  isSettlingThisItem={settlingExpenseIds.includes(expense.id)}
                  onPay={(target) => setPayTarget(target)}
                  onEdit={(target) =>
                    setFormModalState({
                      isOpen: true,
                      mode: "edit",
                      expense: target,
                    })
                  }
                  onSkip={(target) => {
                    setSettlementConfirmError(null);
                    setSettlementConfirmState({
                      action: "skip",
                      expense: target,
                    });
                  }}
                  onCancel={(target) => {
                    setSettlementConfirmError(null);
                    setSettlementConfirmState({
                      action: "cancel",
                      expense: target,
                    });
                  }}
                />
              );
            })}
          </div>
        )}

      {/* Create / Edit Upcoming Expense Modal */}
      <UpcomingExpenseFormModal
        isOpen={formModalState.isOpen}
        mode={formModalState.mode}
        initialExpense={formModalState.expense}
        defaultCurrency={displayCurrency}
        isSaving={
          mutating.createUpcomingExpense || mutating.updateUpcomingExpense
        }
        onClose={() =>
          setFormModalState({ isOpen: false, mode: "create", expense: null })
        }
        onCreate={handleCreateExpense}
        onUpdate={handleUpdateExpense}
      />

      {/* Payment Confirmation & FX Snapshot Modal */}
      <PayUpcomingExpenseModal
        isOpen={payTarget !== null}
        expense={payTarget}
        isSubmitting={mutating.payUpcomingExpense}
        getVerifiedExchangeRate={getVerifiedExchangeRate}
        ensureExchangeRates={ensureExchangeRates}
        onClose={() => setPayTarget(null)}
        onSubmitPayment={handleSubmitPayment}
        onRefreshAfterConflict={async () => {
          await fetchUpcomingExpenses(undefined, { force: true });
          await refreshCommitmentsOnly();
        }}
      />

      {/* Skip / Cancel Confirmation Dialog */}
      {settlementConfirmState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="settlement-confirm-title"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h2
                id="settlement-confirm-title"
                className="text-base font-semibold text-gray-900 dark:text-white"
              >
                {settlementConfirmState.action === "skip"
                  ? `Skip "${settlementConfirmState.expense.title}"?`
                  : `Cancel "${settlementConfirmState.expense.title}"?`}
              </h2>
              <button
                type="button"
                disabled={isAnyMutationRunning}
                onClick={() => setSettlementConfirmState(null)}
                aria-label="Close confirmation dialog"
                className="p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
              {settlementConfirmState.action === "skip"
                ? settlementConfirmState.expense.recurrence_rule_id !== null
                  ? "Skipping marks this occurrence as skipped without recording a cash-flow transaction and advances the recurring bill to its next scheduled date."
                  : "Skipping marks this upcoming expense as skipped without recording a cash-flow transaction or altering Safe-to-Spend."
                : settlementConfirmState.expense.recurrence_rule_id !== null
                  ? "Cancelling marks only this occurrence as cancelled without modifying the parent recurring schedule or Safe-to-Spend."
                  : "Cancelling marks this upcoming expense as cancelled without recording a cash-flow transaction or altering Safe-to-Spend."}
            </p>

            {settlementConfirmError && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200"
              >
                {settlementConfirmError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isAnyMutationRunning}
                onClick={() => setSettlementConfirmState(null)}
                className="px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800"
              >
                Keep Pending
              </button>
              <button
                type="button"
                disabled={isAnyMutationRunning}
                onClick={() => void handleConfirmSettlementAction()}
                className={`px-4 py-2 rounded-xl text-white text-xs font-medium disabled:opacity-50 ${
                  settlementConfirmState.action === "skip"
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-rose-600 hover:bg-rose-700"
                }`}
              >
                {isAnyMutationRunning
                  ? settlementConfirmState.action === "skip"
                    ? "Skipping..."
                    : "Cancelling..."
                  : settlementConfirmState.action === "skip"
                    ? "Confirm Skip"
                    : "Confirm Cancel"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
