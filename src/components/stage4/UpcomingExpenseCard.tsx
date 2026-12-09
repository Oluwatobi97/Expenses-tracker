import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Clock,
  CreditCard,
  Pencil,
  Repeat,
  SkipForward,
} from "lucide-react";
import { SupportedCurrency, UpcomingExpense } from "../../types/index.js";
import {
  UpcomingExpenseDueStatusResult,
} from "../../types/index.js";
import {
  formatGoalDate,
  formatGoalMoney,
  formatUpcomingExpenseDueTimingLabel,
  formatUpcomingExpenseStatusLabel,
  toStage4Currency,
} from "./stage4UiUtils.js";

interface UpcomingExpenseCardProps {
  expense: UpcomingExpense;
  dueStatus: UpcomingExpenseDueStatusResult;
  displayCurrency: SupportedCurrency;
  convertedDisplayAmount: number | null;
  isBusy: boolean;
  isSettlingThisItem: boolean;
  onPay: (expense: UpcomingExpense) => void;
  onEdit: (expense: UpcomingExpense) => void;
  onSkip: (expense: UpcomingExpense) => void;
  onCancel: (expense: UpcomingExpense) => void;
}

export function UpcomingExpenseCard({
  expense,
  dueStatus,
  displayCurrency,
  convertedDisplayAmount,
  isBusy,
  isSettlingThisItem,
  onPay,
  onEdit,
  onSkip,
  onCancel,
}: UpcomingExpenseCardProps) {
  const isPending = expense.status === "pending";
  const nativeCurrency = toStage4Currency(expense.currency, "NGN");
  const showConvertedEstimate =
    isPending &&
    nativeCurrency !== displayCurrency &&
    convertedDisplayAmount !== null;
  const actionsDisabled = isBusy || isSettlingThisItem;

  const timingLabel = formatUpcomingExpenseDueTimingLabel(expense, dueStatus);
  const statusLabel = formatUpcomingExpenseStatusLabel(expense.status);

  let statusColorClass = "text-gray-600 dark:text-gray-300";
  let StatusIcon = Clock;

  if (expense.status === "paid") {
    statusColorClass = "text-emerald-700 dark:text-emerald-400";
    StatusIcon = CheckCircle2;
  } else if (expense.status === "skipped") {
    statusColorClass = "text-amber-700 dark:text-amber-400";
    StatusIcon = SkipForward;
  } else if (expense.status === "cancelled") {
    statusColorClass = "text-gray-500 dark:text-gray-400";
    StatusIcon = Ban;
  } else if (dueStatus.is_overdue) {
    statusColorClass = "text-rose-700 dark:text-rose-400";
    StatusIcon = AlertCircle;
  } else if (dueStatus.is_due_today || dueStatus.is_due_soon) {
    statusColorClass = "text-amber-700 dark:text-amber-400";
    StatusIcon = Clock;
  } else {
    statusColorClass = "text-cyan-700 dark:text-cyan-400";
    StatusIcon = Clock;
  }

  return (
    <article
      aria-label={`Upcoming expense ${expense.title}`}
      className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5 flex flex-col justify-between gap-4 transition-colors hover:border-gray-300 dark:hover:border-gray-700"
    >
      <div className="space-y-3.5">
        {/* Title & unboxed inline metadata */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white truncate">
              {expense.title}
            </h3>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span>{expense.category}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Due {formatGoalDate(expense.due_date)}
              </span>
              {expense.recurrence_rule_id !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-cyan-700 dark:text-cyan-400 font-medium">
                    <Repeat className="w-3 h-3 shrink-0" aria-hidden="true" />
                    Recurring
                  </span>
                </>
              )}
            </p>
          </div>
          <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
            {nativeCurrency}
          </span>
        </div>

        {/* Amount & explicit timing state */}
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums tracking-tight">
              {formatGoalMoney(expense.amount, nativeCurrency)}
            </p>
            <span
              className={`inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap ${statusColorClass}`}
            >
              <StatusIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {statusLabel}
            </span>
          </div>

          <p className={`mt-1 text-xs font-medium ${statusColorClass}`}>
            {timingLabel}
          </p>

          {showConvertedEstimate && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
              Approx. {formatGoalMoney(convertedDisplayAmount, displayCurrency)} at
              current cached rate
            </p>
          )}

          {isPending &&
            nativeCurrency !== displayCurrency &&
            convertedDisplayAmount === null && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                {displayCurrency} estimate unavailable (no verified rate)
              </p>
            )}
        </div>

        {/* Settlement / advisory context */}
        {expense.status === "paid" &&
          expense.paid_amount_ngn !== null &&
          expense.paid_amount_ngn !== undefined && (
            <p className="text-xs text-gray-600 dark:text-gray-300 tabular-nums">
              Recorded in cash flow:{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {formatGoalMoney(expense.paid_amount_ngn, "NGN")}
              </span>
              {nativeCurrency !== "NGN" && expense.paid_fx_rate_to_ngn
                ? ` (@ ${expense.paid_fx_rate_to_ngn} NGN/${nativeCurrency})`
                : ""}
            </p>
          )}

        {isPending && (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Advisory commitment — does not reduce Safe-to-Spend until paid.
          </p>
        )}

        {expense.notes && (
          <p className="text-xs text-gray-600 dark:text-gray-300 line-clamp-2 leading-relaxed">
            {expense.notes}
          </p>
        )}
      </div>

      {/* Actions: Pay / Edit / Skip / Cancel strictly for pending expenses */}
      {isPending ? (
        <div className="pt-3 border-t border-gray-100 dark:border-gray-800 flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={actionsDisabled}
              aria-label={`Pay ${expense.title}`}
              onClick={() => onPay(expense)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-medium whitespace-nowrap transition-colors"
            >
              <CreditCard className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {isSettlingThisItem ? "Settling..." : "Pay"}
            </button>
            <button
              type="button"
              disabled={actionsDisabled}
              aria-label={`Edit ${expense.title}`}
              onClick={() => onEdit(expense)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-cadence-elevated hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed text-gray-700 dark:text-gray-200 text-xs font-medium whitespace-nowrap transition-colors"
            >
              <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Edit
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={actionsDisabled}
              aria-label={`Skip ${expense.title}`}
              onClick={() => onSkip(expense)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
            >
              <SkipForward className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Skip
            </button>
            <button
              type="button"
              disabled={actionsDisabled}
              aria-label={`Cancel ${expense.title}`}
              onClick={() => onCancel(expense)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
            >
              <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="pt-3 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500 dark:text-gray-400">
          Settled ({statusLabel.toLowerCase()}) — no further actions required.
        </div>
      )}
    </article>
  );
}
