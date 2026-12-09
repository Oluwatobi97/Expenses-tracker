import {
  Calendar,
  Clock,
  Edit2,
  FileText,
  PauseCircle,
  PlayCircle,
  Repeat,
} from "lucide-react";
import { RecurringExpenseRule, SupportedCurrency } from "../../types/index.js";
import {
  formatGoalDate,
  formatGoalMoney,
  formatRecurrenceFrequencyLabel,
  formatRecurringRuleStatusLabel,
  toStage4Currency,
} from "./stage4UiUtils.js";

interface RecurringRuleCardProps {
  rule: RecurringExpenseRule;
  displayCurrency: SupportedCurrency;
  convertedDisplayAmount: number | null;
  isBusy: boolean;
  onViewDetails: (rule: RecurringExpenseRule) => void;
  onEdit: (rule: RecurringExpenseRule) => void;
  onPause: (rule: RecurringExpenseRule) => void;
  onResume: (rule: RecurringExpenseRule) => void;
}

export function RecurringRuleCard({
  rule,
  displayCurrency,
  convertedDisplayAmount,
  isBusy,
  onViewDetails,
  onEdit,
  onPause,
  onResume,
}: RecurringRuleCardProps) {
  const nativeCurrency = toStage4Currency(rule.currency, "NGN");
  const frequencyLabel = formatRecurrenceFrequencyLabel(
    rule.frequency,
    rule.interval_count
  );
  const statusLabel = formatRecurringRuleStatusLabel(rule);
  const showConverted =
    nativeCurrency !== displayCurrency && convertedDisplayAmount !== null;

  return (
    <article
      aria-label={`Recurring rule ${rule.title}`}
      className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5 flex flex-col justify-between gap-4 transition-colors hover:border-gray-300 dark:hover:border-gray-700"
    >
      <div className="space-y-3.5">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white truncate">
              {rule.title}
            </h3>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span>{rule.category}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 font-medium text-cyan-700 dark:text-cyan-400">
                <Repeat className="w-3 h-3 shrink-0" aria-hidden="true" />
                {frequencyLabel}
              </span>
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 ${
              rule.is_active
                ? "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 border border-emerald-200/50 dark:border-emerald-800/50"
                : "bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 border border-gray-200 dark:border-gray-700"
            }`}
          >
            {rule.is_active ? (
              <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
            ) : (
              <PauseCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
            )}
            {statusLabel}
          </span>
        </div>

        {/* Amount & Next Due */}
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums tracking-tight">
              {formatGoalMoney(rule.amount, nativeCurrency)}
            </p>
            <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 tabular-nums">
              {nativeCurrency}
            </span>
          </div>

          <p className="mt-1 text-xs font-medium text-gray-600 dark:text-gray-300 flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-gray-400 shrink-0" aria-hidden="true" />
            <span>Next due: {formatGoalDate(rule.next_due_date)}</span>
          </p>

          {rule.end_date && (
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              Ends on {formatGoalDate(rule.end_date)}
            </p>
          )}

          {showConverted && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
              Approx. {formatGoalMoney(convertedDisplayAmount, displayCurrency)} at
              current rate
            </p>
          )}
        </div>

        {rule.notes && (
          <p className="text-xs text-gray-600 dark:text-gray-300 line-clamp-2 leading-relaxed">
            {rule.notes}
          </p>
        )}
      </div>

      {/* Actions */}
      <div className="pt-3 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => onViewDetails(rule)}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-cadence-elevated hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed text-gray-700 dark:text-gray-200 text-xs font-medium transition-colors"
        >
          <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Occurrences
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onEdit(rule)}
            aria-label={`Edit rule ${rule.title}`}
            className="p-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-cadence-elevated hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed text-gray-700 dark:text-gray-200 transition-colors"
          >
            <Edit2 className="w-4 h-4" aria-hidden="true" />
          </button>

          {rule.is_active ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onPause(rule)}
              aria-label={`Pause rule ${rule.title}`}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-700 dark:text-amber-400 border border-amber-200/50 dark:border-amber-800/50 text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <PauseCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Pause
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onResume(rule)}
              aria-label={`Resume rule ${rule.title}`}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-sm"
            >
              <PlayCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Resume
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
