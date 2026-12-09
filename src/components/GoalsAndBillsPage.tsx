import { useState } from "react";
import { CalendarClock, PiggyBank, Repeat } from "lucide-react";
import { useTransactions } from "../context/TransactionContext.js";
import { SavingsGoalsSection } from "./stage4/SavingsGoalsSection.js";
import {
  GoalsAndBillsTab,
  SUPPORTED_STAGE4_CURRENCIES,
  toStage4Currency,
} from "./stage4/stage4UiUtils.js";

const PAGE_TABS: ReadonlyArray<{
  id: GoalsAndBillsTab;
  label: string;
  icon: typeof PiggyBank;
}> = [
  { id: "savings-goals", label: "Savings Goals", icon: PiggyBank },
  { id: "upcoming-expenses", label: "Upcoming Expenses", icon: CalendarClock },
  { id: "recurring-bills", label: "Recurring Bills", icon: Repeat },
];

export function GoalsAndBillsPage() {
  const { currency, setCurrency } = useTransactions();
  const displayCurrency = toStage4Currency(currency, "NGN");
  const [activeTab, setActiveTab] = useState<GoalsAndBillsTab>("savings-goals");

  return (
    <main className="min-h-screen bg-gray-50 dark:bg-cadence-bg pt-24 pb-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        {/* Page Header */}
        <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-gray-900 dark:text-white">
              Goals & Bills
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              Track dedicated savings goals, contribution history, and upcoming
              commitments.
            </p>
          </div>

          <div className="flex items-center gap-3 self-start md:self-auto">
            <label htmlFor="goals-bills-currency" className="sr-only">
              Display currency
            </label>
            <select
              id="goals-bills-currency"
              aria-label="Select display currency"
              value={displayCurrency}
              onChange={(e) => setCurrency(e.target.value)}
              className="px-3.5 py-2 rounded-xl bg-white dark:bg-cadence-surface border border-gray-300 dark:border-cadence-border text-sm font-medium text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-cyan-500 shadow-sm"
            >
              {SUPPORTED_STAGE4_CURRENCIES.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.code} — {item.label}
                </option>
              ))}
            </select>
          </div>
        </header>

        {/* Section Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Goals and bills sections"
          className="flex flex-wrap items-center gap-2 border-b border-gray-200 dark:border-gray-800 pb-3"
        >
          {PAGE_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`panel-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-colors ${
                  selected
                    ? "bg-cyan-600 text-white shadow-sm"
                    : "bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-cadence-elevated"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Active Tab Panel */}
        {activeTab === "savings-goals" && (
          <section
            role="tabpanel"
            id="panel-savings-goals"
            aria-labelledby="tab-savings-goals"
          >
            <SavingsGoalsSection displayCurrency={displayCurrency} />
          </section>
        )}

        {activeTab === "upcoming-expenses" && (
          <section
            role="tabpanel"
            id="panel-upcoming-expenses"
            aria-labelledby="tab-upcoming-expenses"
            className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl p-8 sm:p-10 text-center space-y-3"
          >
            <div className="w-12 h-12 rounded-2xl bg-cyan-50 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400 flex items-center justify-center mx-auto">
              <CalendarClock className="w-6 h-6" aria-hidden="true" />
            </div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Upcoming Expenses — Coming in Next Checkpoint
            </h2>
            <p className="max-w-lg mx-auto text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
              This section is reserved for scheduled one-off bills, monthly
              commitments, and settlement tracking. No live upcoming expense
              records are loaded in this checkpoint.
            </p>
            <div>
              <button
                type="button"
                onClick={() => setActiveTab("savings-goals")}
                className="mt-2 inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
              >
                Return to Savings Goals
              </button>
            </div>
          </section>
        )}

        {activeTab === "recurring-bills" && (
          <section
            role="tabpanel"
            id="panel-recurring-bills"
            aria-labelledby="tab-recurring-bills"
            className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl p-8 sm:p-10 text-center space-y-3"
          >
            <div className="w-12 h-12 rounded-2xl bg-cyan-50 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400 flex items-center justify-center mx-auto">
              <Repeat className="w-6 h-6" aria-hidden="true" />
            </div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Recurring Bills — Coming in Next Checkpoint
            </h2>
            <p className="max-w-lg mx-auto text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
              This section is reserved for recurring billing schedules, pause
              and resume controls, and automated occurrence tracking. No
              recurring bill schedules are managed in this checkpoint.
            </p>
            <div>
              <button
                type="button"
                onClick={() => setActiveTab("savings-goals")}
                className="mt-2 inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
              >
                Return to Savings Goals
              </button>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

export default GoalsAndBillsPage;
