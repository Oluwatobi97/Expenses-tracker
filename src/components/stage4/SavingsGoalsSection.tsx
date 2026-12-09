import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  PiggyBank,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import {
  CreateSavingsGoalContributionRequest,
  CreateSavingsGoalRequest,
  SavingsGoalContributionType,
  SupportedCurrency,
  UpdateSavingsGoalRequest,
} from "../../types/index.js";
import { useStage4 } from "../../context/Stage4Context.js";
import {
  ApiError,
  ReverseSavingsGoalContributionRequest,
  SavingsGoalWithProgress,
} from "../../services/api.js";
import { GoalContributionModal } from "./GoalContributionModal.js";
import { GoalDetailModal } from "./GoalDetailModal.js";
import { SavingsGoalCard } from "./SavingsGoalCard.js";
import { SavingsGoalFormModal } from "./SavingsGoalFormModal.js";
import {
  GoalStatusFilter,
  computeSavingsGoalsOverviewMetrics,
  classifyStage4UiCondition,
  filterAndSortSavingsGoals,
  formatGoalMoney,
} from "./stage4UiUtils.js";

interface SavingsGoalsSectionProps {
  displayCurrency: SupportedCurrency;
}

const FILTER_TABS: ReadonlyArray<{ id: GoalStatusFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "completed", label: "Completed" },
  { id: "archived", label: "Archived" },
];

export function SavingsGoalsSection({
  displayCurrency,
}: SavingsGoalsSectionProps) {
  const {
    availability,
    goals,
    goalDetailsById,
    loading,
    errors,
    mutating,
    fetchGoals,
    fetchGoalsSummary,
    fetchGoalDetail,
    createGoal,
    updateGoal,
    archiveGoal,
    deleteGoal,
    addGoalContribution,
    reverseGoalContribution,
    ensureExchangeRates,
    getVerifiedExchangeRate,
    summarizeGoalsInDisplayCurrency,
  } = useStage4();

  const [statusFilter, setStatusFilter] = useState<GoalStatusFilter>("all");
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Modals state
  const [formModalState, setFormModalState] = useState<{
    isOpen: boolean;
    mode: "create" | "edit";
    goalItem: SavingsGoalWithProgress | null;
  }>({
    isOpen: false,
    mode: "create",
    goalItem: null,
  });

  const [contributionModalState, setContributionModalState] = useState<{
    isOpen: boolean;
    goalItem: SavingsGoalWithProgress | null;
    entryType: SavingsGoalContributionType;
  }>({
    isOpen: false,
    goalItem: null,
    entryType: "deposit",
  });

  const [detailModalGoalId, setDetailModalGoalId] = useState<number | null>(null);

  const [deleteTarget, setDeleteTarget] =
    useState<SavingsGoalWithProgress | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBlockedSuggestArchive, setDeleteBlockedSuggestArchive] =
    useState(false);

  const loadGoalsData = useCallback(
    async (force = false) => {
      await fetchGoals({ include_archived: true }, { force });
      await fetchGoalsSummary(
        { display_currency: displayCurrency, include_archived: false },
        { force }
      );
    },
    [fetchGoals, fetchGoalsSummary, displayCurrency]
  );

  useEffect(() => {
    void loadGoalsData(false);
  }, [loadGoalsData]);

  // Ensure FX rates for all non-archived goal currencies into displayCurrency
  const distinctGoalCurrenciesKey = useMemo(() => {
    const set = new Set<string>();
    for (const item of goals) {
      if (item.goal.status !== "archived" && item.goal.currency) {
        set.add(item.goal.currency.trim().toUpperCase());
      }
    }
    return Array.from(set).sort().join(",");
  }, [goals]);

  useEffect(() => {
    if (!distinctGoalCurrenciesKey) return;
    const currencies = distinctGoalCurrenciesKey
      .split(",")
      .filter((code) => code && code !== displayCurrency);
    if (currencies.length === 0) return;
    void ensureExchangeRates(currencies);
  }, [distinctGoalCurrenciesKey, displayCurrency, ensureExchangeRates]);

  const clientSummary = useMemo(() => {
    void goals;
    return summarizeGoalsInDisplayCurrency({
      displayCurrency,
      includeArchivedInTotals: false,
    });
  }, [summarizeGoalsInDisplayCurrency, goals, displayCurrency]);

  const overview = useMemo(
    () =>
      computeSavingsGoalsOverviewMetrics(goals, clientSummary, displayCurrency),
    [goals, clientSummary, displayCurrency]
  );

  const filteredGoals = useMemo(
    () => filterAndSortSavingsGoals(goals, statusFilter),
    [goals, statusFilter]
  );

  const filterCounts = useMemo<Record<GoalStatusFilter, number>>(
    () => ({
      all: overview.totalVisibleGoals,
      active: overview.activeGoalsCount,
      completed: overview.completedGoalsCount,
      archived: overview.archivedGoalsCount,
    }),
    [overview]
  );

  const uiCondition = classifyStage4UiCondition(errors.goals, availability);

  const detailGoalItem = useMemo(
    () =>
      detailModalGoalId !== null
        ? goals.find((item) => item.goal.id === detailModalGoalId) ?? null
        : null,
    [goals, detailModalGoalId]
  );

  const activeDetailData =
    detailModalGoalId !== null
      ? goalDetailsById[detailModalGoalId] ?? null
      : null;

  const isAnyMutationRunning =
    mutating.createGoal ||
    mutating.updateGoal ||
    mutating.archiveGoal ||
    mutating.deleteGoal ||
    mutating.addContribution ||
    mutating.reverseContribution;

  const handleOpenCreate = () => {
    setFormModalState({ isOpen: true, mode: "create", goalItem: null });
  };

  const handleOpenEdit = (item: SavingsGoalWithProgress) => {
    setFormModalState({ isOpen: true, mode: "edit", goalItem: item });
  };

  const handleOpenContribute = (item: SavingsGoalWithProgress) => {
    setContributionModalState({
      isOpen: true,
      goalItem: item,
      entryType: "deposit",
    });
  };

  const handleOpenWithdraw = (item: SavingsGoalWithProgress) => {
    setContributionModalState({
      isOpen: true,
      goalItem: item,
      entryType: "withdrawal",
    });
  };

  const handleOpenDetails = (item: SavingsGoalWithProgress) => {
    setDetailModalGoalId(item.goal.id);
    void fetchGoalDetail(item.goal.id, { force: true });
  };

  const handleCreateGoal = async (payload: CreateSavingsGoalRequest) => {
    const created = await createGoal(payload);
    await fetchGoalsSummary(
      { display_currency: displayCurrency, include_archived: false },
      { force: true }
    );
    setFeedbackBanner({
      type: "success",
      message: `Created savings goal "${created.goal.name}".`,
    });
  };

  const handleUpdateGoal = async (
    goalId: number,
    payload: UpdateSavingsGoalRequest
  ) => {
    const updated = await updateGoal(goalId, payload, "PUT");
    await fetchGoalsSummary(
      { display_currency: displayCurrency, include_archived: false },
      { force: true }
    );
    setFeedbackBanner({
      type: "success",
      message: `Updated savings goal "${updated.goal.name}".`,
    });
  };

  const handleArchiveGoal = async (item: SavingsGoalWithProgress) => {
    try {
      const archived = await archiveGoal(item.goal.id);
      await fetchGoalsSummary(
        { display_currency: displayCurrency, include_archived: false },
        { force: true }
      );
      setFeedbackBanner({
        type: "success",
        message: `Archived "${archived.goal.name}". History remains intact.`,
      });
    } catch (err) {
      setFeedbackBanner({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : `Failed to archive "${item.goal.name}".`,
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || mutating.deleteGoal) return;
    setDeleteError(null);
    setDeleteBlockedSuggestArchive(false);
    try {
      await deleteGoal(deleteTarget.goal.id);
      await fetchGoalsSummary(
        { display_currency: displayCurrency, include_archived: false },
        { force: true }
      );
      const deletedName = deleteTarget.goal.name;
      setDeleteTarget(null);
      if (detailModalGoalId === deleteTarget.goal.id) {
        setDetailModalGoalId(null);
      }
      setFeedbackBanner({
        type: "success",
        message: `Deleted savings goal "${deletedName}".`,
      });
    } catch (err) {
      if (err instanceof ApiError && err.errorCode === "goal_has_contributions") {
        setDeleteBlockedSuggestArchive(true);
      }
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete savings goal."
      );
    }
  };

  const handleSubmitContribution = async (
    goalId: number,
    payload: CreateSavingsGoalContributionRequest
  ) => {
    const result = await addGoalContribution(goalId, payload);
    await fetchGoalsSummary(
      { display_currency: displayCurrency, include_archived: false },
      { force: true }
    );
    setFeedbackBanner({
      type: "success",
      message:
        payload.entry_type === "deposit"
          ? `Recorded ${formatGoalMoney(result.contribution.amount, result.contribution.currency)} deposit.${
              result.transaction
                ? " Linked cash-flow transaction recorded."
                : ""
            }`
          : `Recorded ${formatGoalMoney(result.contribution.amount, result.contribution.currency)} withdrawal.${
              result.transaction
                ? " Linked cash-flow transaction recorded."
                : ""
            }`,
    });
  };

  const handleReverseContribution = async (
    goalId: number,
    contributionId: number,
    payload?: ReverseSavingsGoalContributionRequest
  ) => {
    const result = await reverseGoalContribution(goalId, contributionId, payload);
    await fetchGoalsSummary(
      { display_currency: displayCurrency, include_archived: false },
      { force: true }
    );
    setFeedbackBanner({
      type: "success",
      message: `Recorded reversal for ${formatGoalMoney(
        result.reversal.amount,
        result.reversal.currency
      )}.${
        result.compensating_transaction
          ? " Compensating cash-flow transaction created."
          : ""
      }`,
    });
  };

  const handleRetryRates = async () => {
    const currencies = distinctGoalCurrenciesKey
      ? distinctGoalCurrenciesKey.split(",").filter(Boolean)
      : [];
    if (currencies.length > 0) {
      await ensureExchangeRates(currencies);
    }
    await fetchGoalsSummary(
      { display_currency: displayCurrency, include_archived: false },
      { force: true }
    );
  };

  const showInitialLoading = loading.goals && goals.length === 0;
  const blockedFromGoals =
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
                and manage your savings goals.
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
                Savings Goals database setup required
              </h2>
              <p className="text-xs mt-1 text-amber-800 dark:text-amber-300">
                {availability.reason ||
                  errors.goals?.message ||
                  "Stage 4 database migrations have not been applied yet."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadGoalsData(true)}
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
                Savings Goals currently unavailable
              </h2>
              <p className="text-xs mt-1 text-gray-600 dark:text-gray-400">
                {availability.reason ||
                  "Stage 4 Savings Goals API routes are unavailable on this server."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadGoalsData(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-xs font-medium shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Generic API Failure State */}
      {uiCondition === "error" && errors.goals && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-sm"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle
              className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400"
              aria-hidden="true"
            />
            <span>{errors.goals.message}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadGoalsData(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Missing FX Rate Warning (Never blend currencies silently) */}
      {!blockedFromGoals &&
        overview.nonArchivedGoalsCount > 0 &&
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
                  Combined {displayCurrency} summary unavailable — missing
                  exchange rate
                </p>
                <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
                  One or more goals use another currency and live conversion rates
                  into {displayCurrency} could not be verified. Per-currency
                  totals remain shown accurately below.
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

      {/* Savings Goals Overview Strip */}
      {!blockedFromGoals && (
        <section aria-label="Savings goals overview" className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {/* Active Goals Count */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                Active Goals
              </span>
              <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                {showInitialLoading ? "—" : overview.activeGoalsCount}
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {overview.completedGoalsCount} completed ·{" "}
                {overview.archivedGoalsCount} archived
              </p>
            </div>

            {/* Total Contributed */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                Total Contributed ({displayCurrency})
              </span>
              <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                {showInitialLoading
                  ? "—"
                  : overview.conversionUnavailable
                    ? "Unavailable"
                    : formatGoalMoney(
                        overview.totalCurrentConverted,
                        overview.displayCurrency
                      )}
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Across active & completed goals
              </p>
            </div>

            {/* Total Target */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                Total Target ({displayCurrency})
              </span>
              <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                {showInitialLoading
                  ? "—"
                  : overview.conversionUnavailable
                    ? "Unavailable"
                    : formatGoalMoney(
                        overview.totalTargetConverted,
                        overview.displayCurrency
                      )}
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {overview.conversionUnavailable ||
                overview.totalRemainingConverted === null
                  ? "Rate required for combined remaining"
                  : `${formatGoalMoney(overview.totalRemainingConverted, overview.displayCurrency)} remaining`}
              </p>
            </div>

            {/* Overall Progress */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5">
              <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                Overall Progress
              </span>
              <p className="mt-2 text-2xl font-bold text-cyan-700 dark:text-cyan-400 tabular-nums">
                {showInitialLoading
                  ? "—"
                  : overview.conversionUnavailable ||
                      overview.overallProgressPercentage === null
                    ? "Unavailable"
                    : `${overview.overallProgressPercentage.toFixed(1)}%`}
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {overview.hasMultipleCurrencies
                  ? "Comparable only with verified FX rates"
                  : "Based on non-archived goals"}
              </p>
            </div>
          </div>

          {/* Per-currency Breakdown when multiple currencies exist or FX unavailable */}
          {clientSummary.by_currency.length > 0 &&
            (clientSummary.has_multiple_currencies ||
              overview.conversionUnavailable) && (
              <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl px-5 py-3.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
                <span className="font-semibold text-gray-700 dark:text-gray-200">
                  By currency:
                </span>
                {clientSummary.by_currency.map((bucket) => (
                  <span
                    key={bucket.currency}
                    className="text-gray-600 dark:text-gray-300 tabular-nums"
                  >
                    <strong className="text-gray-900 dark:text-white">
                      {bucket.currency}
                    </strong>{" "}
                    ({bucket.goal_count}):{" "}
                    {formatGoalMoney(bucket.total_current, bucket.currency)} /{" "}
                    {formatGoalMoney(bucket.total_target, bucket.currency)}
                  </span>
                ))}
              </div>
            )}
        </section>
      )}

      {/* Filter Toolbar & Create CTA */}
      {!blockedFromGoals && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div
            role="group"
            aria-label="Filter savings goals by status"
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
            onClick={handleOpenCreate}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
            New Goal
          </button>
        </div>
      )}

      {/* Initial Loading Skeletons */}
      {showInitialLoading && !blockedFromGoals && (
        <div
          aria-label="Loading savings goals"
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5"
        >
          {[1, 2, 3].map((slot) => (
            <div
              key={slot}
              className="h-56 rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 p-5 animate-pulse space-y-4"
            >
              <div className="h-4 w-1/2 rounded bg-gray-200 dark:bg-gray-800" />
              <div className="h-7 w-2/3 rounded bg-gray-200 dark:bg-gray-800" />
              <div className="h-2 w-full rounded bg-gray-200 dark:bg-gray-800" />
              <div className="h-9 w-full rounded bg-gray-100 dark:bg-gray-800/70" />
            </div>
          ))}
        </div>
      )}

      {/* Empty States */}
      {!showInitialLoading &&
        !blockedFromGoals &&
        !errors.goals &&
        goals.length === 0 && (
          <div className="bg-white dark:bg-cadence-surface border border-dashed border-gray-300 dark:border-gray-700 rounded-2xl p-10 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-cyan-50 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400 flex items-center justify-center mx-auto">
              <PiggyBank className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="max-w-md mx-auto space-y-1.5">
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                No savings goals yet
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                Create a goal to track deposits, optional cash-flow linked
                contributions, and target dates in NGN, USD, EUR, or GBP.
              </p>
            </div>
            <button
              type="button"
              onClick={handleOpenCreate}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-sm font-medium transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Create your first goal
            </button>
          </div>
        )}

      {!showInitialLoading &&
        !blockedFromGoals &&
        goals.length > 0 &&
        filteredGoals.length === 0 && (
          <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl p-8 text-center space-y-3">
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
              No {statusFilter} savings goals found.
            </p>
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className="px-3.5 py-2 rounded-xl border border-gray-300 dark:border-gray-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800"
            >
              Show all goals
            </button>
          </div>
        )}

      {/* Goals Grid */}
      {!showInitialLoading && !blockedFromGoals && filteredGoals.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredGoals.map((item) => (
            <SavingsGoalCard
              key={item.goal.id}
              item={item}
              isBusy={isAnyMutationRunning}
              onViewDetails={handleOpenDetails}
              onContribute={handleOpenContribute}
              onWithdraw={handleOpenWithdraw}
              onEdit={handleOpenEdit}
              onArchive={handleArchiveGoal}
              onRequestDelete={(goalToDelete) => {
                setDeleteError(null);
                setDeleteBlockedSuggestArchive(false);
                setDeleteTarget(goalToDelete);
              }}
            />
          ))}
        </div>
      )}

      {/* Detail & Ledger History Modal */}
      <GoalDetailModal
        isOpen={detailModalGoalId !== null}
        goalItem={detailGoalItem}
        detail={activeDetailData}
        isLoading={
          detailModalGoalId !== null
            ? Boolean(loading.goalDetails[detailModalGoalId])
            : false
        }
        error={
          detailModalGoalId !== null
            ? errors.goalDetails[detailModalGoalId] ?? null
            : null
        }
        isMutating={isAnyMutationRunning}
        disableEscapeClose={
          formModalState.isOpen ||
          contributionModalState.isOpen ||
          deleteTarget !== null
        }
        onClose={() => setDetailModalGoalId(null)}
        onRetryDetail={(goalId) => void fetchGoalDetail(goalId, { force: true })}
        onOpenContribute={(item) => handleOpenContribute(item)}
        onOpenWithdraw={(item) => handleOpenWithdraw(item)}
        onOpenEdit={(item) => handleOpenEdit(item)}
        onArchiveGoal={(item) => void handleArchiveGoal(item)}
        onReverseContribution={handleReverseContribution}
      />

      {/* Create / Edit Goal Modal */}
      <SavingsGoalFormModal
        isOpen={formModalState.isOpen}
        mode={formModalState.mode}
        initialGoal={formModalState.goalItem}
        defaultCurrency={displayCurrency}
        isSaving={mutating.createGoal || mutating.updateGoal}
        onClose={() =>
          setFormModalState({ isOpen: false, mode: "create", goalItem: null })
        }
        onCreate={handleCreateGoal}
        onUpdate={handleUpdateGoal}
      />

      {/* Deposit / Withdrawal Modal */}
      <GoalContributionModal
        isOpen={contributionModalState.isOpen}
        goalItem={contributionModalState.goalItem}
        initialEntryType={contributionModalState.entryType}
        isSubmitting={mutating.addContribution}
        getVerifiedExchangeRate={getVerifiedExchangeRate}
        ensureExchangeRates={ensureExchangeRates}
        onClose={() =>
          setContributionModalState({
            isOpen: false,
            goalItem: null,
            entryType: "deposit",
          })
        }
        onSubmitContribution={handleSubmitContribution}
      />

      {/* Delete Confirmation Modal (only for zero-contribution goals) */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-goal-title"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h2
                id="delete-goal-title"
                className="text-base font-semibold text-gray-900 dark:text-white"
              >
                Delete "{deleteTarget.goal.name}"?
              </h2>
              <button
                type="button"
                disabled={mutating.deleteGoal}
                onClick={() => setDeleteTarget(null)}
                aria-label="Close delete confirmation"
                className="p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
              This permanently removes the savings goal. Goals with recorded
              contribution history cannot be deleted and should be archived
              instead.
            </p>

            {deleteError && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 space-y-2"
              >
                <p>{deleteError}</p>
                {deleteBlockedSuggestArchive && (
                  <button
                    type="button"
                    disabled={mutating.archiveGoal}
                    onClick={async () => {
                      const target = deleteTarget;
                      setDeleteTarget(null);
                      await handleArchiveGoal(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium"
                  >
                    <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                    Archive Goal Instead
                  </button>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={mutating.deleteGoal}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mutating.deleteGoal}
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-medium"
              >
                {mutating.deleteGoal ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
