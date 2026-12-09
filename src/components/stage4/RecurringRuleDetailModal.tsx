import { X, Calendar, CheckCircle2, Clock, SkipForward, Ban } from "lucide-react";
import { RecurringExpenseRule, SupportedCurrency } from "../../types/index.js";
import { RecurringExpenseRuleDetail } from "../../services/api.js";
import {
  formatGoalDate,
  formatGoalMoney,
  formatRecurrenceFrequencyLabel,
  formatRecurringRuleStatusLabel,
  toStage4Currency,
} from "./stage4UiUtils.js";

interface RecurringRuleDetailModalProps {
  isOpen: boolean;
  rule: RecurringExpenseRule | null;
  detail: RecurringExpenseRuleDetail | null;
  isLoading: boolean;
  displayCurrency: SupportedCurrency;
  onClose: () => void;
  onEdit: (rule: RecurringExpenseRule) => void;
}

export function RecurringRuleDetailModal({
  isOpen,
  rule,
  detail,
  isLoading,
  displayCurrency: _displayCurrency,
  onClose,
  onEdit,
}: RecurringRuleDetailModalProps) {
  if (!isOpen || !rule) return null;

  const nativeCurrency = toStage4Currency(rule.currency, "NGN");
  const frequencyLabel = formatRecurrenceFrequencyLabel(
    rule.frequency,
    rule.interval_count
  );
  const statusLabel = formatRecurringRuleStatusLabel(rule);
  const occurrences = detail?.occurrences ?? [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="recurring-detail-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto"
    >
      <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-3xl shadow-2xl w-full max-w-2xl overflow-hidden my-8">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-gray-100 dark:border-gray-800">
          <div>
            <h2
              id="recurring-detail-modal-title"
              className="text-lg font-bold text-gray-900 dark:text-white"
            >
              Recurring Bill Details
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Rule #{rule.id} · {rule.category}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6 max-h-[80vh] overflow-y-auto">
          {/* Summary Card */}
          <div className="bg-gray-50 dark:bg-cadence-elevated border border-gray-200 dark:border-gray-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-gray-900 dark:text-white">
                  {rule.title}
                </h3>
                <p className="mt-1 text-xs text-gray-600 dark:text-gray-300 flex items-center gap-1.5 font-medium">
                  <span className="text-cyan-600 dark:text-cyan-400">{frequencyLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>Next due: {formatGoalDate(rule.next_due_date)}</span>
                </p>
              </div>
              <div className="text-right">
                <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                  {formatGoalMoney(rule.amount, nativeCurrency)}
                </p>
                <span
                  className={`inline-block mt-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                    rule.is_active
                      ? "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400"
                      : "bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300"
                  }`}
                >
                  {statusLabel}
                </span>
              </div>
            </div>

            {rule.notes && (
              <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed pt-2 border-t border-gray-200 dark:border-gray-700">
                {rule.notes}
              </p>
            )}

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit(rule);
                }}
                className="px-3.5 py-1.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-surface text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
              >
                Edit Rule Settings
              </button>
            </div>
          </div>

          {/* Occurrences Section */}
          <div className="space-y-3">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white flex items-center justify-between">
              <span>Linked Upcoming Occurrences</span>
              <span className="text-xs font-normal text-gray-500 dark:text-gray-400 tabular-nums">
                {occurrences.length} total
              </span>
            </h4>

            {isLoading ? (
              <div className="py-8 text-center text-xs text-gray-500 dark:text-gray-400">
                Loading occurrences...
              </div>
            ) : occurrences.length === 0 ? (
              <div className="py-8 text-center bg-gray-50 dark:bg-cadence-elevated border border-dashed border-gray-200 dark:border-gray-800 rounded-2xl text-xs text-gray-500 dark:text-gray-400">
                No upcoming expense occurrences have been generated for this rule yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {occurrences.map((occ) => {
                  const isPaid = occ.status === "paid";
                  const isSkipped = occ.status === "skipped";
                  const isCancelled = occ.status === "cancelled";

                  let StatusIcon = Clock;
                  let statusColor = "text-cyan-600 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-950/50";
                  if (isPaid) {
                    StatusIcon = CheckCircle2;
                    statusColor = "text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50";
                  } else if (isSkipped) {
                    StatusIcon = SkipForward;
                    statusColor = "text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50";
                  } else if (isCancelled) {
                    StatusIcon = Ban;
                    statusColor = "text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800";
                  }

                  return (
                    <div
                      key={occ.id}
                      className="flex items-center justify-between p-3.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-cadence-surface text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${statusColor}`}
                        >
                          <StatusIcon className="w-4 h-4" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-gray-900 dark:text-white truncate">
                            {occ.title}
                          </p>
                          <p className="text-gray-500 dark:text-gray-400 flex items-center gap-1 mt-0.5">
                            <Calendar className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span className="tabular-nums">Due {formatGoalDate(occ.due_date)}</span>
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <p className="font-bold text-gray-900 dark:text-white tabular-nums">
                          {formatGoalMoney(occ.amount, nativeCurrency)}
                        </p>
                        <span
                          className={`inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider ${statusColor}`}
                        >
                          {occ.status}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-gray-50 dark:bg-cadence-elevated border-t border-gray-100 dark:border-gray-800 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-gray-900 dark:bg-white text-white dark:text-gray-900 text-xs font-semibold hover:opacity-90 transition-opacity"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
