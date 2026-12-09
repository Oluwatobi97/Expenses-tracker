import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowUpRight,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import {
  SavingsGoalContributionLedgerEntry,
  SavingsGoalStatus,
} from "../../types/index.js";
import { Stage4ResourceError } from "../../context/Stage4Context.js";
import {
  GoalContributionsOverview,
  ReverseSavingsGoalContributionRequest,
  SavingsGoalWithProgress,
} from "../../services/api.js";
import { calculateSuggestedMonthlyContribution } from "../../utils/savingsGoals.js";
import {
  canMutateGoalContributions,
  canReverseContributionEntry,
  formatContributionTypeLabel,
  formatGoalDate,
  formatGoalMoney,
  formatGoalStatusLabel,
  getLocalTodayIsoDate,
} from "./stage4UiUtils.js";

interface GoalDetailModalProps {
  isOpen: boolean;
  goalItem: SavingsGoalWithProgress | null;
  detail: GoalContributionsOverview | null;
  isLoading: boolean;
  error: Stage4ResourceError | null;
  isMutating: boolean;
  disableEscapeClose?: boolean;
  onClose: () => void;
  onRetryDetail: (goalId: number) => void;
  onOpenContribute: (item: SavingsGoalWithProgress) => void;
  onOpenWithdraw: (item: SavingsGoalWithProgress) => void;
  onOpenEdit: (item: SavingsGoalWithProgress) => void;
  onArchiveGoal: (item: SavingsGoalWithProgress) => void;
  onReverseContribution: (
    goalId: number,
    contributionId: number,
    payload?: ReverseSavingsGoalContributionRequest
  ) => Promise<void>;
}

function getLedgerTransactionLinkSummary(
  entry: SavingsGoalContributionLedgerEntry
): string {
  if (entry.entry_type === "reversal") {
    const parts: string[] = [];
    if (entry.reversed_contribution_id) {
      parts.push(`Reverses #${entry.reversed_contribution_id}`);
    }
    if (entry.reversal_transaction_id) {
      const txLabel =
        entry.reversal_tx_type === "income"
          ? "Compensating Income"
          : entry.reversal_tx_type === "savings"
            ? "Compensating Savings"
            : "Compensating";
      parts.push(`${txLabel} Tx #${entry.reversal_transaction_id}`);
    } else {
      parts.push("Goal-only reversal");
    }
    return parts.join(" · ");
  }

  if (entry.linked_transaction_id) {
    const txLabel =
      entry.linked_tx_type === "savings"
        ? "Linked Savings"
        : entry.linked_tx_type === "income"
          ? "Linked Income"
          : "Linked";
    return `${txLabel} Tx #${entry.linked_transaction_id}`;
  }

  return "Goal-only ledger entry";
}

function getTypeStyle(
  entryType: SavingsGoalContributionLedgerEntry["entry_type"]
): string {
  switch (entryType) {
    case "deposit":
      return "text-emerald-700 dark:text-emerald-400";
    case "withdrawal":
      return "text-amber-700 dark:text-amber-400";
    case "reversal":
      return "text-rose-700 dark:text-rose-400";
    default:
      return "text-gray-700 dark:text-gray-300";
  }
}

export function GoalDetailModal({
  isOpen,
  goalItem,
  detail,
  isLoading,
  error,
  isMutating,
  disableEscapeClose = false,
  onClose,
  onRetryDetail,
  onOpenContribute,
  onOpenWithdraw,
  onOpenEdit,
  onArchiveGoal,
  onReverseContribution,
}: GoalDetailModalProps) {
  const [reversingEntryId, setReversingEntryId] = useState<number | null>(null);
  const [reversalNote, setReversalNote] = useState("");
  const [reversalDate, setReversalDate] = useState(() => getLocalTodayIsoDate());
  const [reversalError, setReversalError] = useState<string | null>(null);
  const [reversingLocal, setReversingLocal] = useState(false);

  const activeGoal = goalItem?.goal ?? detail?.goal ?? null;
  const activeProgress = goalItem?.progress ?? detail?.progress ?? null;
  const activeBalance = detail?.balance ?? null;
  const activeItem: SavingsGoalWithProgress | null =
    activeGoal && activeProgress
      ? { goal: activeGoal, progress: activeProgress }
      : goalItem;

  useEffect(() => {
    if (!isOpen) {
      setReversingEntryId(null);
      setReversalNote("");
      setReversalDate(getLocalTodayIsoDate());
      setReversalError(null);
      setReversingLocal(false);
    }
  }, [isOpen, activeGoal?.id]);

  const busy = isMutating || reversingLocal;

  useEffect(() => {
    if (!isOpen || disableEscapeClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, disableEscapeClose, busy, onClose]);

  const suggestedMonthly = useMemo(() => {
    if (!activeGoal || !activeProgress || !activeProgress.available) {
      return null;
    }
    return calculateSuggestedMonthlyContribution({
      targetAmount: activeGoal.target_amount,
      currentAmount: activeProgress.current_amount,
      currency: activeGoal.currency,
      targetDate: activeGoal.target_date,
      referenceDate: getLocalTodayIsoDate(),
      status: activeGoal.status,
    });
  }, [activeGoal, activeProgress]);

  if (!isOpen || !activeGoal || !activeProgress || !activeItem) {
    return null;
  }

  const canContrib = canMutateGoalContributions(activeGoal);
  const canWithdraw =
    canContrib && activeProgress.available && activeProgress.current_amount > 0;
  const canArchive = activeGoal.status !== "archived";
  const contributions = detail?.contributions ?? [];

  const handleStartReversal = (entry: SavingsGoalContributionLedgerEntry) => {
    setReversingEntryId(entry.id);
    setReversalNote("");
    setReversalDate(getLocalTodayIsoDate());
    setReversalError(null);
  };

  const handleConfirmReversal = async (event: React.FormEvent) => {
    event.preventDefault();
    if (reversingEntryId === null || busy) return;

    setReversalError(null);
    setReversingLocal(true);
    try {
      await onReverseContribution(activeGoal.id, reversingEntryId, {
        note: reversalNote.trim() || null,
        occurred_on: reversalDate.trim() || undefined,
      });
      setReversingEntryId(null);
      setReversalNote("");
    } catch (err) {
      setReversalError(
        err instanceof Error
          ? err.message
          : "Failed to reverse contribution entry."
      );
    } finally {
      setReversingLocal(false);
    }
  };

  const statusTone = (status: SavingsGoalStatus) =>
    status === "active"
      ? "text-emerald-700 dark:text-emerald-400"
      : status === "completed"
        ? "text-cyan-700 dark:text-cyan-400"
        : "text-gray-500 dark:text-gray-400";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="goal-detail-modal-title"
      className="fixed inset-0 z-[55] flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-3xl rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 shadow-xl overflow-hidden my-auto max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-gray-200 dark:border-gray-800 shrink-0">
          <div className="min-w-0">
            <h2
              id="goal-detail-modal-title"
              className="text-lg font-semibold text-gray-900 dark:text-white truncate"
            >
              {activeGoal.name}
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span>{activeGoal.category}</span>
              <span aria-hidden="true">·</span>
              <span className={`font-medium ${statusTone(activeGoal.status)}`}>
                {formatGoalStatusLabel(activeGoal.status)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {activeGoal.target_date
                  ? `Target ${formatGoalDate(activeGoal.target_date)}`
                  : "No target date"}
              </span>
              <span aria-hidden="true">·</span>
              <span>{activeGoal.currency}</span>
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close goal details"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50 transition-colors shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 space-y-6 overflow-y-auto flex-1">
          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {canContrib && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpenContribute(activeItem)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add Contribution
                </button>
                <button
                  type="button"
                  disabled={busy || !canWithdraw}
                  onClick={() => onOpenWithdraw(activeItem)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-cadence-elevated hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-45 disabled:cursor-not-allowed text-gray-700 dark:text-gray-200 text-xs font-medium whitespace-nowrap transition-colors"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                  Withdraw
                </button>
              </>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => onOpenEdit(activeItem)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50 text-xs font-medium whitespace-nowrap transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              Edit Goal
            </button>
            {canArchive && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onArchiveGoal(activeItem)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-50 text-xs font-medium whitespace-nowrap transition-colors"
              >
                <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                Archive
              </button>
            )}
          </div>

          {/* Balance & Progress Breakdown */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 p-4 rounded-xl bg-gray-50 dark:bg-cadence-elevated/50 border border-gray-200 dark:border-gray-800">
            <div>
              <span className="text-xs text-gray-500 dark:text-gray-400 block">
                Current Saved
              </span>
              <span className="mt-1 text-base font-bold text-gray-900 dark:text-white tabular-nums block">
                {activeProgress.available
                  ? formatGoalMoney(
                      activeProgress.current_amount,
                      activeGoal.currency
                    )
                  : "Unavailable"}
              </span>
            </div>
            <div>
              <span className="text-xs text-gray-500 dark:text-gray-400 block">
                Total Deposited
              </span>
              <span className="mt-1 text-base font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums block">
                {formatGoalMoney(
                  activeBalance?.total_deposits ?? activeProgress.total_deposits,
                  activeGoal.currency
                )}
              </span>
            </div>
            <div>
              <span className="text-xs text-gray-500 dark:text-gray-400 block">
                Total Withdrawn
              </span>
              <span className="mt-1 text-base font-semibold text-amber-700 dark:text-amber-400 tabular-nums block">
                {formatGoalMoney(
                  activeBalance?.total_withdrawals ??
                    activeProgress.total_withdrawals,
                  activeGoal.currency
                )}
              </span>
            </div>
            <div>
              <span className="text-xs text-gray-500 dark:text-gray-400 block">
                Remaining to Target
              </span>
              <span className="mt-1 text-base font-semibold text-gray-900 dark:text-white tabular-nums block">
                {activeProgress.available
                  ? formatGoalMoney(
                      activeProgress.remaining_to_target,
                      activeGoal.currency
                    )
                  : "Unavailable"}
              </span>
            </div>
          </div>

          {/* Monthly Planning Estimate & Notes */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-800 text-xs">
            <div>
              <span className="font-semibold text-gray-800 dark:text-gray-200">
                Suggested monthly pace:{" "}
              </span>
              {suggestedMonthly?.available &&
              suggestedMonthly.suggested_monthly_amount !== null ? (
                <span className="text-cyan-700 dark:text-cyan-300 font-semibold tabular-nums">
                  {formatGoalMoney(
                    suggestedMonthly.suggested_monthly_amount,
                    activeGoal.currency
                  )}{" "}
                  / month ({suggestedMonthly.remaining_months}{" "}
                  {suggestedMonthly.remaining_months === 1 ? "month" : "months"}{" "}
                  remaining)
                </span>
              ) : (
                <span className="text-gray-500 dark:text-gray-400">
                  {suggestedMonthly?.message ?? "Estimate unavailable."}
                </span>
              )}
            </div>
            <span className="text-gray-500 dark:text-gray-400 tabular-nums">
              Target: {formatGoalMoney(activeGoal.target_amount, activeGoal.currency)}
            </span>
          </div>

          {activeGoal.notes && (
            <div className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
              <span className="font-semibold text-gray-800 dark:text-gray-200">
                Notes:{" "}
              </span>
              {activeGoal.notes}
            </div>
          )}

          {/* Contribution Ledger Section */}
          <section aria-label="Contribution history">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                Contribution History
              </h3>
              <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {contributions.length}{" "}
                {contributions.length === 1 ? "entry" : "entries"}
              </span>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{error.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onRetryDetail(activeGoal.id)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-medium shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Retry
                </button>
              </div>
            )}

            {isLoading && contributions.length === 0 && !error && (
              <div className="py-8 text-center text-xs text-gray-500 dark:text-gray-400">
                Loading contribution ledger...
              </div>
            )}

            {!isLoading && !error && contributions.length === 0 && (
              <div className="py-8 px-4 text-center rounded-xl border border-dashed border-gray-300 dark:border-gray-700 text-xs text-gray-500 dark:text-gray-400">
                No deposits, withdrawals, or reversals recorded yet for this goal.
              </div>
            )}

            {contributions.length > 0 && (
              <div className="divide-y divide-gray-200 dark:divide-gray-800 border border-gray-200 dark:border-gray-800 rounded-xl overflow-hidden">
                {contributions.map((entry) => {
                  const canReverse = canReverseContributionEntry(
                    entry,
                    activeGoal.status
                  );
                  const isReversingThis = reversingEntryId === entry.id;
                  const linkText = getLedgerTransactionLinkSummary(entry);

                  return (
                    <div
                      key={entry.id}
                      className="p-4 bg-white dark:bg-cadence-surface space-y-2.5"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <span
                              className={`font-semibold ${getTypeStyle(entry.entry_type)}`}
                            >
                              {formatContributionTypeLabel(entry.entry_type)}
                            </span>
                            <span className="text-gray-400" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-gray-600 dark:text-gray-300 tabular-nums">
                              {formatGoalDate(entry.occurred_on)}
                            </span>
                            {entry.is_reversed && (
                              <>
                                <span className="text-gray-400" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-medium text-rose-600 dark:text-rose-400">
                                  Reversed
                                </span>
                              </>
                            )}
                          </div>

                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            {linkText}
                          </p>

                          {entry.fx_rate_to_ngn !== null &&
                            entry.converted_amount_ngn !== null &&
                            entry.currency !== "NGN" && (
                              <p className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                                FX snapshot: 1 {entry.currency} = ₦
                                {entry.fx_rate_to_ngn} →{" "}
                                {formatGoalMoney(entry.converted_amount_ngn, "NGN")}{" "}
                                ({entry.fx_source ?? "confirmed"})
                              </p>
                            )}

                          {entry.note && (
                            <p className="text-xs text-gray-700 dark:text-gray-300">
                              {entry.note}
                            </p>
                          )}
                        </div>

                        <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                          <span
                            className={`text-sm font-semibold tabular-nums ${
                              entry.is_reversed
                                ? "line-through text-gray-400 dark:text-gray-500"
                                : "text-gray-900 dark:text-white"
                            }`}
                          >
                            {entry.entry_type === "withdrawal" ? "-" : "+"}
                            {formatGoalMoney(entry.amount, entry.currency)}
                          </span>

                          {canReverse && !isReversingThis && (
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={`Reverse ${entry.entry_type} #${entry.id}`}
                              onClick={() => handleStartReversal(entry)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800/60 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50 transition-colors"
                            >
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              Reverse
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Inline Reversal Confirmation */}
                      {isReversingThis && (
                        <form
                          onSubmit={handleConfirmReversal}
                          className="mt-2 p-3.5 rounded-xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-800/60 space-y-3"
                        >
                          <p className="text-xs font-medium text-rose-900 dark:text-rose-200">
                            Append a reversal for{" "}
                            {formatGoalMoney(entry.amount, entry.currency)}?{" "}
                            {entry.linked_transaction_id
                              ? "This will also create a compensating cash-flow transaction."
                              : "This adjusts your goal balance without changing cash-flow."}
                          </p>

                          {reversalError && (
                            <p
                              role="alert"
                              className="text-xs text-rose-700 dark:text-rose-300 font-medium"
                            >
                              {reversalError}
                            </p>
                          )}

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label
                                htmlFor={`reverse-date-${entry.id}`}
                                className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                              >
                                Reversal date
                              </label>
                              <input
                                id={`reverse-date-${entry.id}`}
                                type="date"
                                value={reversalDate}
                                onChange={(e) => setReversalDate(e.target.value)}
                                className="w-full px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-surface text-xs text-gray-900 dark:text-white tabular-nums"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`reverse-note-${entry.id}`}
                                className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                              >
                                Reason / note
                              </label>
                              <input
                                id={`reverse-note-${entry.id}`}
                                type="text"
                                value={reversalNote}
                                onChange={(e) => setReversalNote(e.target.value)}
                                placeholder="Optional reversal note"
                                maxLength={2000}
                                className="w-full px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-surface text-xs text-gray-900 dark:text-white"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setReversingEntryId(null);
                                setReversalError(null);
                              }}
                              className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-gray-800"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={busy}
                              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-medium"
                            >
                              {busy ? "Reversing..." : "Confirm Reversal"}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
