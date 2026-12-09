import {
  Archive,
  ArrowUpRight,
  Eye,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { SavingsGoalWithProgress } from "../../services/api.js";
import {
  canDeleteGoalFromCard,
  canMutateGoalContributions,
  formatGoalDate,
  formatGoalMoney,
  formatGoalStatusLabel,
} from "./stage4UiUtils.js";

interface SavingsGoalCardProps {
  item: SavingsGoalWithProgress;
  isBusy: boolean;
  onViewDetails: (item: SavingsGoalWithProgress) => void;
  onContribute: (item: SavingsGoalWithProgress) => void;
  onWithdraw: (item: SavingsGoalWithProgress) => void;
  onEdit: (item: SavingsGoalWithProgress) => void;
  onArchive: (item: SavingsGoalWithProgress) => void;
  onRequestDelete: (item: SavingsGoalWithProgress) => void;
}

export function SavingsGoalCard({
  item,
  isBusy,
  onViewDetails,
  onContribute,
  onWithdraw,
  onEdit,
  onArchive,
  onRequestDelete,
}: SavingsGoalCardProps) {
  const { goal, progress } = item;
  const canMutateContrib = canMutateGoalContributions(goal);
  const canWithdraw =
    canMutateContrib && progress.available && progress.current_amount > 0;
  const canDelete = canDeleteGoalFromCard(item);
  const canArchive = goal.status !== "archived";

  const rawPercent =
    progress.available && progress.progress_percentage !== null
      ? progress.progress_percentage
      : 0;
  const barWidth = Math.max(0, Math.min(100, rawPercent));

  const statusTextColor =
    goal.status === "active"
      ? "text-emerald-700 dark:text-emerald-400"
      : goal.status === "completed"
        ? "text-cyan-700 dark:text-cyan-400"
        : "text-gray-500 dark:text-gray-400";

  const barColor =
    goal.status === "archived"
      ? "bg-gray-400 dark:bg-gray-600"
      : progress.is_goal_reached || goal.status === "completed"
        ? "bg-emerald-500"
        : "bg-gradient-to-r from-cyan-500 to-teal-500";

  return (
    <article
      aria-label={`Savings goal ${goal.name}`}
      className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5 flex flex-col justify-between gap-4 transition-colors hover:border-gray-300 dark:hover:border-gray-700"
    >
      <div className="space-y-4">
        {/* Title & unboxed inline metadata */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white truncate">
              {goal.name}
            </h3>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span>{goal.category}</span>
              <span aria-hidden="true">·</span>
              <span className={`font-medium ${statusTextColor}`}>
                {formatGoalStatusLabel(goal.status)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {goal.target_date
                  ? `Target ${formatGoalDate(goal.target_date)}`
                  : "No target date"}
              </span>
            </p>
          </div>
          <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
            {goal.currency}
          </span>
        </div>

        {/* Saved vs Target */}
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums tracking-tight">
              {progress.available
                ? formatGoalMoney(progress.current_amount, goal.currency)
                : "Unavailable"}
            </p>
            <span className="text-xs font-medium text-gray-600 dark:text-gray-300 tabular-nums">
              {progress.available && progress.progress_percentage !== null
                ? `${progress.progress_percentage.toFixed(1)}%`
                : "—"}
            </span>
          </div>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums flex flex-wrap items-center justify-between gap-2">
            <span>
              of {formatGoalMoney(goal.target_amount, goal.currency)} target
            </span>
            {progress.available && (
              <span>
                {progress.is_goal_reached
                  ? "Target reached"
                  : `${formatGoalMoney(progress.remaining_to_target, goal.currency)} left`}
              </span>
            )}
          </p>

          {/* Progress Bar */}
          <div
            role="progressbar"
            aria-label={`${goal.name} progress`}
            aria-valuenow={Math.round(barWidth)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-2.5 h-2 w-full rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden"
          >
            <div
              className={`h-full rounded-full transition-all duration-300 ${barColor}`}
              style={{ width: `${barWidth}%` }}
            />
          </div>
        </div>

        {/* Optional Notes */}
        {goal.notes && (
          <p className="text-xs text-gray-600 dark:text-gray-300 line-clamp-2 leading-relaxed">
            {goal.notes}
          </p>
        )}

        {/* Explicit State Guidance for Completed / Archived */}
        {goal.status === "completed" && (
          <p className="text-xs text-cyan-700 dark:text-cyan-300">
            Completed goal. Reopen via Edit to record deposits or withdrawals.
          </p>
        )}
        {goal.status === "archived" && (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Archived goal. Contribution history remains read-only.
          </p>
        )}
      </div>

      {/* Actions */}
      <div className="pt-3 border-t border-gray-100 dark:border-gray-800 flex flex-col gap-2">
        {canMutateContrib && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={isBusy}
              aria-label={`Contribute to ${goal.name}`}
              onClick={() => onContribute(item)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Contribute
            </button>
            <button
              type="button"
              disabled={isBusy || !canWithdraw}
              aria-label={`Withdraw from ${goal.name}`}
              title={
                !canWithdraw
                  ? "No saved balance available to withdraw"
                  : undefined
              }
              onClick={() => onWithdraw(item)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-cadence-elevated hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-45 disabled:cursor-not-allowed text-gray-700 dark:text-gray-200 text-xs font-medium whitespace-nowrap transition-colors"
            >
              <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Withdraw
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <button
            type="button"
            disabled={isBusy}
            aria-label={`View details for ${goal.name}`}
            onClick={() => onViewDetails(item)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:bg-cyan-50 dark:hover:bg-cyan-950/40 whitespace-nowrap transition-colors"
          >
            <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Details
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isBusy}
              aria-label={`Edit ${goal.name}`}
              onClick={() => onEdit(item)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 whitespace-nowrap transition-colors"
            >
              <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Edit
            </button>

            {canArchive && (
              <button
                type="button"
                disabled={isBusy}
                aria-label={`Archive ${goal.name}`}
                onClick={() => onArchive(item)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30 whitespace-nowrap transition-colors"
              >
                <Archive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Archive
              </button>
            )}

            {canDelete && (
              <button
                type="button"
                disabled={isBusy}
                aria-label={`Delete ${goal.name}`}
                title="Delete goal"
                onClick={() => onRequestDelete(item)}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 whitespace-nowrap transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
