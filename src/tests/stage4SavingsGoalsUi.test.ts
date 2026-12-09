import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider } from "../context/AuthContext.js";
import { ThemeProvider } from "../context/ThemeContext.js";
import { TransactionProvider } from "../context/TransactionContext.js";
import { Stage4Provider } from "../context/Stage4Context.js";
import { SavingsGoalWithProgress } from "../services/api.js";
import { GoalsAndBillsPage } from "../components/GoalsAndBillsPage.js";
import Navbar from "../components/Navbar.js";
import { SavingsGoalCard } from "../components/stage4/SavingsGoalCard.js";
import {
  canDeleteGoalFromCard,
  canMutateGoalContributions,
  canReverseContributionEntry,
  classifyStage4UiCondition,
  computeSavingsGoalsOverviewMetrics,
  filterAndSortSavingsGoals,
  formatGoalDate,
  formatGoalMoney,
  validateContributionFormInput,
  validateGoalFormInput,
} from "../components/stage4/stage4UiUtils.js";
import {
  SavingsGoal,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalProgressResult,
  SavingsGoalsCurrencySummary,
} from "../types/index.js";

const originalFetch = globalThis.fetch;
const originalLocalStorage = (globalThis as { localStorage?: Storage })
  .localStorage;
const originalWindow = (globalThis as { window?: unknown }).window;

function createMockStorage(withUser = false): Storage {
  const store = new Map<string, string>();
  if (withUser) {
    store.set(
      "user",
      JSON.stringify({
        id: 1,
        email: "user@example.com",
        name: "Test User",
        token: "test-jwt-token",
      })
    );
  }
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeGoal(overrides: Partial<SavingsGoal> = {}): SavingsGoal {
  return {
    id: 1,
    user_id: 1,
    name: "Emergency Fund",
    category: "Emergency Fund",
    target_amount: 500000,
    currency: "NGN",
    target_date: "2027-06-30",
    status: "active",
    notes: "Six months of living expenses",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeProgress(
  goalId: number,
  overrides: Partial<SavingsGoalProgressResult> = {}
): SavingsGoalProgressResult {
  return {
    available: true,
    goal_id: goalId,
    currency: "NGN",
    target_amount: 500000,
    current_amount: 150000,
    total_deposits: 150000,
    total_withdrawals: 0,
    remaining_to_target: 350000,
    progress_percentage: 30,
    is_goal_reached: false,
    contribution_count: 1,
    is_archived: false,
    unavailable_reason: null,
    ...overrides,
  };
}

function makeGoalItem(
  goalOverrides: Partial<SavingsGoal> = {},
  progressOverrides: Partial<SavingsGoalProgressResult> = {}
): SavingsGoalWithProgress {
  const goal = makeGoal(goalOverrides);
  const progress = makeProgress(goal.id, {
    currency: goal.currency,
    target_amount: goal.target_amount,
    is_archived: goal.status === "archived",
    ...progressOverrides,
  });
  return { goal, progress };
}

describe("Stage 4 Savings Goals UI utilities", () => {
  it("formats money and dates safely without throwing on invalid input", () => {
    assert.match(formatGoalMoney(1250.5, "USD"), /1,250\.50/);
    assert.equal(formatGoalMoney(null, "NGN"), "Unavailable");
    assert.equal(formatGoalMoney(Number.NaN, "NGN"), "Unavailable");
    assert.equal(formatGoalMoney(100, "INVALID"), "Unavailable");

    assert.equal(formatGoalDate("2027-06-30"), "30 Jun 2027");
    assert.equal(formatGoalDate(null), "—");
    assert.equal(formatGoalDate("2026-02-30"), "—");
  });

  it("filters and orders goals with active first, completed second, archived last", () => {
    const items = [
      makeGoalItem({ id: 1, name: "Archived One", status: "archived" }),
      makeGoalItem({ id: 2, name: "Completed One", status: "completed" }),
      makeGoalItem({ id: 3, name: "Active Older", status: "active" }),
      makeGoalItem({ id: 4, name: "Active Newer", status: "active" }),
    ];

    const allSorted = filterAndSortSavingsGoals(items, "all");
    assert.deepEqual(
      allSorted.map((x) => x.goal.id),
      [4, 3, 2, 1]
    );

    assert.deepEqual(
      filterAndSortSavingsGoals(items, "active").map((x) => x.goal.id),
      [4, 3]
    );
    assert.deepEqual(
      filterAndSortSavingsGoals(items, "completed").map((x) => x.goal.id),
      [2]
    );
    assert.deepEqual(
      filterAndSortSavingsGoals(items, "archived").map((x) => x.goal.id),
      [1]
    );
  });

  it("never blends unverified foreign-currency totals into overview metrics", () => {
    const goals = [
      makeGoalItem({ id: 1, currency: "NGN", status: "active" }),
      makeGoalItem({ id: 2, currency: "USD", status: "active" }),
    ];

    const unavailableSummary: SavingsGoalsCurrencySummary = {
      by_currency: [
        {
          currency: "NGN",
          goal_count: 1,
          active_goal_count: 1,
          completed_goal_count: 0,
          archived_goal_count: 0,
          total_target: 500000,
          total_current: 150000,
          total_remaining: 350000,
        },
        {
          currency: "USD",
          goal_count: 1,
          active_goal_count: 1,
          completed_goal_count: 0,
          archived_goal_count: 0,
          total_target: 1000,
          total_current: 200,
          total_remaining: 800,
        },
      ],
      has_multiple_currencies: true,
      display_currency: "NGN",
      total_target_converted: null,
      total_current_converted: null,
      total_remaining_converted: null,
      conversion_unavailable: true,
      unavailable_reason: "missing_exchange_rate",
    };

    const blocked = computeSavingsGoalsOverviewMetrics(
      goals,
      unavailableSummary,
      "NGN"
    );
    assert.equal(blocked.conversionUnavailable, true);
    assert.equal(blocked.totalCurrentConverted, null);
    assert.equal(blocked.totalTargetConverted, null);
    assert.equal(blocked.overallProgressPercentage, null);

    const verifiedSummary: SavingsGoalsCurrencySummary = {
      ...unavailableSummary,
      total_target_converted: 2100000,
      total_current_converted: 470000,
      total_remaining_converted: 1630000,
      conversion_unavailable: false,
      unavailable_reason: null,
    };

    const ready = computeSavingsGoalsOverviewMetrics(
      goals,
      verifiedSummary,
      "NGN"
    );
    assert.equal(ready.conversionUnavailable, false);
    assert.equal(ready.totalCurrentConverted, 470000);
    assert.equal(ready.totalTargetConverted, 2100000);
    assert.equal(ready.overallProgressPercentage, 22.38);
  });

  it("enforces lifecycle action guards for contributions, deletes, and reversals", () => {
    const activeZero = makeGoalItem(
      { id: 1, status: "active" },
      { contribution_count: 0, current_amount: 0 }
    );
    const activeFunded = makeGoalItem(
      { id: 2, status: "active" },
      { contribution_count: 2, current_amount: 5000 }
    );
    const completed = makeGoalItem({ id: 3, status: "completed" });
    const archived = makeGoalItem({ id: 4, status: "archived" });

    assert.equal(canMutateGoalContributions(activeZero.goal), true);
    assert.equal(canMutateGoalContributions(completed.goal), false);
    assert.equal(canMutateGoalContributions(archived.goal), false);

    assert.equal(canDeleteGoalFromCard(activeZero), true);
    assert.equal(canDeleteGoalFromCard(activeFunded), false);

    const normalDeposit: Pick<
      SavingsGoalContributionLedgerEntry,
      "entry_type" | "is_reversed"
    > = { entry_type: "deposit", is_reversed: false };
    const alreadyReversed: Pick<
      SavingsGoalContributionLedgerEntry,
      "entry_type" | "is_reversed"
    > = { entry_type: "deposit", is_reversed: true };
    const reversalRow: Pick<
      SavingsGoalContributionLedgerEntry,
      "entry_type" | "is_reversed"
    > = { entry_type: "reversal", is_reversed: false };

    assert.equal(canReverseContributionEntry(normalDeposit, "active"), true);
    assert.equal(canReverseContributionEntry(normalDeposit, "completed"), true);
    assert.equal(canReverseContributionEntry(normalDeposit, "archived"), false);
    assert.equal(canReverseContributionEntry(alreadyReversed, "active"), false);
    assert.equal(canReverseContributionEntry(reversalRow, "active"), false);
  });

  it("classifies auth expiry, schema-not-ready, disabled, and generic API conditions", () => {
    assert.equal(
      classifyStage4UiCondition(
        { message: "Unauthorized", status: 401, isReadinessError: false },
        { status: "unknown", reason: null, errorCode: null }
      ),
      "auth_expired"
    );
    assert.equal(
      classifyStage4UiCondition(
        {
          message: "Schema not ready",
          status: 503,
          errorCode: "stage4_schema_not_ready",
          isReadinessError: true,
        },
        {
          status: "schema_not_ready",
          reason: "Run migrations",
          errorCode: "stage4_schema_not_ready",
        }
      ),
      "schema_not_ready"
    );
    assert.equal(
      classifyStage4UiCondition(null, {
        status: "disabled",
        reason: "Not mounted",
        errorCode: null,
      }),
      "disabled"
    );
  });

  it("validates goal creation and edit forms including currency lock", () => {
    const invalid = validateGoalFormInput(
      {
        name: "   ",
        category: "__custom__",
        customCategory: "",
        targetAmount: "0",
        currency: "NGN",
        targetDate: "2026-02-30",
        notes: "",
        status: "active",
      },
      { mode: "create" }
    );
    assert.equal(invalid.valid, false);
    assert.ok(invalid.errors.name);
    assert.ok(invalid.errors.targetAmount);
    assert.ok(invalid.errors.targetDate);

    const lockedCurrencyEdit = validateGoalFormInput(
      {
        name: "Dollar Reserve",
        category: "Investments",
        targetAmount: "2000",
        currency: "NGN",
        targetDate: "",
        notes: "",
        status: "active",
      },
      {
        mode: "edit",
        hasExistingContributions: true,
        originalCurrency: "USD",
      }
    );
    assert.equal(lockedCurrencyEdit.valid, false);
    assert.ok(lockedCurrencyEdit.errors.currency);

    const reopenCompleted = validateGoalFormInput(
      {
        name: "Reopened Goal",
        category: "Emergency Fund",
        targetAmount: "50000",
        currency: "NGN",
        targetDate: "2027-01-15",
        notes: "Updated note",
        status: "active",
      },
      {
        mode: "edit",
        hasExistingContributions: true,
        originalCurrency: "NGN",
      }
    );
    assert.equal(reopenCompleted.valid, true);
    assert.equal(reopenCompleted.updatePayload?.status, "active");
    assert.equal(reopenCompleted.updatePayload?.currency, undefined);
  });

  it("validates contribution withdrawals and foreign-currency FX confirmation rules", () => {
    const overWithdraw = validateContributionFormInput(
      {
        entryType: "withdrawal",
        amount: "600",
        occurredOn: "2026-12-08",
        note: "",
        recordTransaction: false,
        confirmFxConversion: false,
        fxRateToNgn: "",
        fxSource: "",
      },
      { goalCurrency: "NGN", goalStatus: "active", currentBalance: 500 }
    );
    assert.equal(overWithdraw.valid, false);
    assert.match(overWithdraw.errors.amount, /exceeds/i);

    const completedBlocked = validateContributionFormInput(
      {
        entryType: "deposit",
        amount: "100",
        occurredOn: "2026-12-08",
        note: "",
        recordTransaction: false,
        confirmFxConversion: false,
        fxRateToNgn: "",
        fxSource: "",
      },
      { goalCurrency: "NGN", goalStatus: "completed", currentBalance: 500 }
    );
    assert.equal(completedBlocked.valid, false);
    assert.match(completedBlocked.errors.general, /reopen it first/i);

    const foreignGoalOnly = validateContributionFormInput(
      {
        entryType: "deposit",
        amount: "100",
        occurredOn: "2026-12-08",
        note: "Goal-only USD",
        recordTransaction: false,
        confirmFxConversion: false,
        fxRateToNgn: "",
        fxSource: "",
      },
      { goalCurrency: "USD", goalStatus: "active", currentBalance: 0 }
    );
    assert.equal(foreignGoalOnly.valid, true);
    assert.equal(foreignGoalOnly.payload?.record_transaction, false);

    const foreignCashFlowMissingConfirm = validateContributionFormInput(
      {
        entryType: "deposit",
        amount: "50",
        occurredOn: "2026-12-08",
        note: "",
        recordTransaction: true,
        confirmFxConversion: false,
        fxRateToNgn: "1600",
        fxSource: "identity_ngn",
      },
      { goalCurrency: "USD", goalStatus: "active", currentBalance: 0 }
    );
    assert.equal(foreignCashFlowMissingConfirm.valid, false);
    assert.ok(foreignCashFlowMissingConfirm.errors.fxSource);
    assert.ok(foreignCashFlowMissingConfirm.errors.confirmFxConversion);

    const foreignCashFlowValid = validateContributionFormInput(
      {
        entryType: "deposit",
        amount: "50",
        occurredOn: "2026-12-08",
        note: "Confirmed FX",
        recordTransaction: true,
        confirmFxConversion: true,
        fxRateToNgn: "1600.25",
        fxSource: "exchangerate_api_verified",
      },
      { goalCurrency: "USD", goalStatus: "active", currentBalance: 0 }
    );
    assert.equal(foreignCashFlowValid.valid, true);
    assert.equal(foreignCashFlowValid.payload?.confirm_fx_conversion, true);
    assert.equal(foreignCashFlowValid.payload?.fx_rate_to_ngn, 1600.25);
    assert.equal(foreignCashFlowValid.payload?.converted_amount_ngn, 80012.5);
  });
});

describe("Stage 4 Goals & Bills UI components SSR smoke tests", () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage =
      createMockStorage(true);
    (globalThis as { window?: unknown }).window = {
      scrollY: 0,
      matchMedia: () => ({
        matches: false,
        media: "",
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      }),
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ goals: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage =
        originalLocalStorage;
    }
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("renders GoalsAndBillsPage shell with 3 section tabs and Savings Goals panel", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/goals-bills"] },
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            AuthProvider,
            null,
            React.createElement(
              TransactionProvider,
              null,
              React.createElement(
                Stage4Provider,
                null,
                React.createElement(GoalsAndBillsPage)
              )
            )
          )
        )
      )
    );

    assert.match(html, /Goals &amp; Bills/);
    assert.match(html, /Savings Goals/);
    assert.match(html, /Upcoming Expenses/);
    assert.match(html, /Recurring Bills/);
    assert.match(html, /New Goal/);
    assert.match(html, /role="tablist"/);
  });

  it("renders SavingsGoalCard actions based on goal status and contribution count", () => {
    const activeWithZero = makeGoalItem(
      { id: 10, name: "House Deposit", status: "active" },
      { contribution_count: 0, current_amount: 0 }
    );
    const activeHtml = renderToStaticMarkup(
      React.createElement(SavingsGoalCard, {
        item: activeWithZero,
        isBusy: false,
        onViewDetails: () => {},
        onContribute: () => {},
        onWithdraw: () => {},
        onEdit: () => {},
        onArchive: () => {},
        onRequestDelete: () => {},
      })
    );
    assert.match(activeHtml, /House Deposit/);
    assert.match(activeHtml, /Contribute to House Deposit/);
    assert.match(activeHtml, /Withdraw from House Deposit/);
    assert.match(activeHtml, /Delete House Deposit/);

    const completedWithContrib = makeGoalItem(
      { id: 11, name: "Completed Goal", status: "completed" },
      { contribution_count: 3, current_amount: 500000 }
    );
    const completedHtml = renderToStaticMarkup(
      React.createElement(SavingsGoalCard, {
        item: completedWithContrib,
        isBusy: false,
        onViewDetails: () => {},
        onContribute: () => {},
        onWithdraw: () => {},
        onEdit: () => {},
        onArchive: () => {},
        onRequestDelete: () => {},
      })
    );
    assert.match(completedHtml, /Reopen via Edit/i);
    assert.doesNotMatch(completedHtml, /Contribute to Completed Goal/);
    assert.doesNotMatch(completedHtml, /Delete Completed Goal/);
  });

  it("renders Navbar cleanly and wires Goals & Bills alongside Spending Plan in App and Navbar", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");

    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/goals-bills"] },
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            AuthProvider,
            null,
            React.createElement(Navbar)
          )
        )
      )
    );

    assert.match(html, /Expense Tracker/);

    const navbarSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/Navbar.tsx"),
      "utf8"
    );
    assert.match(navbarSource, /path:\s*"\/budgets"/);
    assert.match(navbarSource, /label:\s*"Spending Plan"/);
    assert.match(navbarSource, /path:\s*"\/goals-bills"/);
    assert.match(navbarSource, /label:\s*"Goals & Bills"/);

    const appSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/App.tsx"),
      "utf8"
    );
    assert.match(appSource, /path="\/budgets"/);
    assert.match(appSource, /path="\/goals-bills"/);
    assert.match(appSource, /<GoalsAndBillsPage\s*\/>/);
  });
});
