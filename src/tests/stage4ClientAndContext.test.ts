import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { ApiError, api } from "../services/api.js";
import {
  Stage4ApiClient,
  Stage4Provider,
  createStage4Controller,
  normalizeAuthUserKey,
  useStage4,
} from "../context/Stage4Context.js";
import { AuthProvider } from "../context/AuthContext.js";
import { TransactionProvider } from "../context/TransactionContext.js";
import {
  RecurringExpenseRule,
  SavingsGoal,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalProgressResult,
  SavingsGoalsCurrencySummary,
  MonthlyCommitmentsSummary,
  UpcomingExpense,
} from "../types/index.js";

const originalFetch = globalThis.fetch;
const originalLocalStorage = (globalThis as { localStorage?: Storage })
  .localStorage;

function createMockStorage(token: string | null): Storage {
  const store = new Map<string, string>();
  if (token) {
    store.set(
      "user",
      JSON.stringify({ id: 1, email: "user@example.com", token })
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
    category: "Emergency",
    target_amount: 100000,
    currency: "NGN",
    target_date: "2027-06-30",
    status: "active",
    notes: null,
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
    target_amount: 100000,
    current_amount: 25000,
    total_deposits: 25000,
    total_withdrawals: 0,
    remaining_to_target: 75000,
    progress_percentage: 25,
    is_goal_reached: false,
    contribution_count: 1,
    is_archived: false,
    unavailable_reason: null,
    ...overrides,
  };
}

function makeContribution(
  overrides: Partial<SavingsGoalContributionLedgerEntry> = {}
): SavingsGoalContributionLedgerEntry {
  return {
    id: 10,
    goal_id: 1,
    user_id: 1,
    entry_type: "deposit",
    amount: 25000,
    currency: "NGN",
    occurred_on: "2026-12-05",
    note: "Monthly deposit",
    linked_transaction_id: null,
    linked_tx_type: null,
    reversed_contribution_id: null,
    reversed_entry_type: null,
    reversal_transaction_id: null,
    reversal_tx_type: null,
    fx_rate_to_ngn: null,
    converted_amount_ngn: null,
    fx_source: null,
    fx_captured_at: null,
    created_at: "2026-12-05T10:00:00.000Z",
    is_reversed: false,
    ...overrides,
  };
}

function makeUpcomingExpense(
  overrides: Partial<UpcomingExpense> = {}
): UpcomingExpense {
  return {
    id: 50,
    user_id: 1,
    recurrence_rule_id: null,
    title: "Internet Bill",
    category: "Utilities",
    amount: 20000,
    currency: "NGN",
    due_date: "2026-12-20",
    status: "pending",
    linked_transaction_id: null,
    linked_tx_type: null,
    paid_fx_rate_to_ngn: null,
    paid_amount_ngn: null,
    fx_source: null,
    fx_captured_at: null,
    paid_at: null,
    notes: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRecurringRule(
  overrides: Partial<RecurringExpenseRule> = {}
): RecurringExpenseRule {
  return {
    id: 9,
    user_id: 1,
    title: "Rent",
    category: "Housing",
    amount: 150000,
    currency: "NGN",
    frequency: "monthly",
    interval_count: 1,
    anchor_day: 1,
    next_due_date: "2027-01-01",
    end_date: null,
    is_active: true,
    notes: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function createStubApiClient(
  overrides: Partial<Stage4ApiClient> = {}
): Stage4ApiClient {
  const goal = makeGoal();
  const progress = makeProgress(goal.id);
  const contribution = makeContribution();
  const expense = makeUpcomingExpense();
  const rule = makeRecurringRule();

  const summary: SavingsGoalsCurrencySummary = {
    by_currency: [
      {
        currency: "NGN",
        goal_count: 1,
        active_goal_count: 1,
        completed_goal_count: 0,
        archived_goal_count: 0,
        total_target: 100000,
        total_current: 25000,
        total_remaining: 75000,
      },
    ],
    has_multiple_currencies: false,
    display_currency: null,
    total_target_converted: null,
    total_current_converted: null,
    total_remaining_converted: null,
    conversion_unavailable: false,
    unavailable_reason: null,
  };

  const commitments: MonthlyCommitmentsSummary = {
    available: true,
    month_key: "2026-12",
    include_overdue: false,
    totals_by_currency: [
      {
        currency: "NGN",
        total_amount: 20000,
        current_month_pending_amount: 20000,
        overdue_pending_amount: 0,
        expense_count: 1,
        current_month_count: 1,
        overdue_count: 0,
      },
    ],
    has_multiple_currencies: false,
    display_currency: null,
    converted_total_amount: null,
    conversion_unavailable: false,
    conversion_unavailable_reason: null,
    excluded_invalid_date_count: 0,
    unavailable_reason: null,
  };

  return {
    getSavingsGoals: async () => [{ goal, progress }],
    getSavingsGoalsSummary: async () => summary,
    createSavingsGoal: async () => ({ goal, progress }),
    getSavingsGoal: async () => ({
      goal,
      contributions: [contribution],
      balance: {
        available: true,
        current_amount: 25000,
        total_deposits: 25000,
        total_withdrawals: 0,
        contribution_count: 1,
        deposit_count: 1,
        withdrawal_count: 0,
        unavailable_reason: null,
      },
      progress,
    }),
    updateSavingsGoal: async () => ({ goal, progress }),
    archiveSavingsGoal: async () => ({
      goal: { ...goal, status: "archived" },
      progress: { ...progress, is_archived: true },
    }),
    deleteSavingsGoal: async () => ({ message: "Savings goal deleted" }),
    getSavingsGoalContributions: async () => ({
      goal,
      contributions: [contribution],
      balance: {
        available: true,
        current_amount: 25000,
        total_deposits: 25000,
        total_withdrawals: 0,
        contribution_count: 1,
        deposit_count: 1,
        withdrawal_count: 0,
        unavailable_reason: null,
      },
      progress,
    }),
    createSavingsGoalContribution: async () => ({
      contribution,
      transaction: null,
      progress,
    }),
    reverseSavingsGoalContribution: async () => ({
      reversal: makeContribution({
        id: 11,
        entry_type: "reversal",
        reversed_contribution_id: 10,
        reversed_entry_type: "deposit",
      }),
      reversed_contribution: { ...contribution, is_reversed: true },
      compensating_transaction: null,
      progress: makeProgress(1, { current_amount: 0, remaining_to_target: 100000 }),
    }),
    getUpcomingExpenses: async () => [expense],
    getUpcomingExpenseCommitments: async () => commitments,
    createUpcomingExpense: async () => expense,
    getUpcomingExpense: async () => expense,
    updateUpcomingExpense: async () => expense,
    payUpcomingExpense: async () => ({
      action: "paid",
      occurrence: { ...expense, status: "paid", linked_transaction_id: 700 },
      transaction: {
        id: 700,
        user_id: 1,
        type: "expense",
        amount: 20000,
        date: "2026-12-20",
        description: "Internet Bill",
        category: "Utilities",
      },
      rule: null,
      next_occurrence: null,
      reached_end_date: false,
      creates_financial_transaction: true,
      affects_safe_to_spend: true,
    }),
    skipUpcomingExpense: async () => ({
      action: "skipped",
      occurrence: { ...expense, status: "skipped" },
      transaction: null,
      rule: null,
      next_occurrence: null,
      reached_end_date: false,
      creates_financial_transaction: false,
      affects_safe_to_spend: false,
    }),
    cancelUpcomingExpense: async () => ({
      ...expense,
      status: "cancelled",
    }),
    getRecurringExpenses: async () => [rule],
    createRecurringExpense: async () => ({
      rule,
      initial_occurrence: expense,
    }),
    getRecurringExpense: async () => ({
      rule,
      occurrences: [expense],
    }),
    updateRecurringExpense: async () => rule,
    pauseRecurringExpense: async () => ({ ...rule, is_active: false }),
    resumeRecurringExpense: async () => ({
      rule: { ...rule, is_active: true },
      occurrence: expense,
      occurrence_created: true,
    }),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Stage 4D Checkpoint 2 — API client & Stage4Context foundation", () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage =
      createMockStorage("stage4-jwt-token");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage =
        originalLocalStorage;
    }
  });

  describe("Stage 4 API client methods & ApiError parsing", () => {
    it("covers all Savings Goals endpoints with query params, auth headers, and payload shapes", async () => {
      const requests: Array<{ url: string; init?: RequestInit }> = [];
      const goal = makeGoal();
      const progress = makeProgress(1);
      const contribution = makeContribution();

      globalThis.fetch = (async (
        input: RequestInfo | URL,
        init?: RequestInit
      ) => {
        const url = String(input);
        requests.push({ url, init });

        if (url === "/api/savings-goals" && init?.method === "GET") {
          return new Response(
            JSON.stringify({ goals: [{ goal, progress }] }),
            { status: 200 }
          );
        }
        if (url.startsWith("/api/savings-goals?") && init?.method === "GET") {
          return new Response(
            JSON.stringify({ goals: [{ goal, progress }] }),
            { status: 200 }
          );
        }
        if (url.startsWith("/api/savings-goals/summary")) {
          return new Response(
            JSON.stringify({
              summary: {
                by_currency: [],
                has_multiple_currencies: false,
                display_currency: "USD",
                total_target_converted: 0,
                total_current_converted: 0,
                total_remaining_converted: 0,
                conversion_unavailable: false,
                unavailable_reason: null,
              },
            }),
            { status: 200 }
          );
        }
        if (url === "/api/savings-goals" && init?.method === "POST") {
          return new Response(JSON.stringify({ goal, progress }), {
            status: 201,
          });
        }
        if (
          url === "/api/savings-goals/1" &&
          (init?.method === "GET" ||
            init?.method === "PUT" ||
            init?.method === "PATCH")
        ) {
          if (init?.method === "GET") {
            return new Response(
              JSON.stringify({
                goal,
                contributions: [contribution],
                balance: {
                  available: true,
                  current_amount: 25000,
                  total_deposits: 25000,
                  total_withdrawals: 0,
                  contribution_count: 1,
                  deposit_count: 1,
                  withdrawal_count: 0,
                  unavailable_reason: null,
                },
                progress,
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ goal, progress }), {
            status: 200,
          });
        }
        if (url === "/api/savings-goals/1/archive" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              goal: { ...goal, status: "archived" },
              progress: { ...progress, is_archived: true },
            }),
            { status: 200 }
          );
        }
        if (url === "/api/savings-goals/1" && init?.method === "DELETE") {
          return new Response(
            JSON.stringify({ message: "Savings goal deleted" }),
            { status: 200 }
          );
        }
        if (
          url === "/api/savings-goals/1/contributions" &&
          init?.method === "GET"
        ) {
          return new Response(
            JSON.stringify({
              goal,
              contributions: [contribution],
              balance: {
                available: true,
                current_amount: 25000,
                total_deposits: 25000,
                total_withdrawals: 0,
                contribution_count: 1,
                deposit_count: 1,
                withdrawal_count: 0,
                unavailable_reason: null,
              },
              progress,
            }),
            { status: 200 }
          );
        }
        if (
          url === "/api/savings-goals/1/contributions" &&
          init?.method === "POST"
        ) {
          return new Response(
            JSON.stringify({ contribution, transaction: null, progress }),
            { status: 201 }
          );
        }
        if (
          url === "/api/savings-goals/1/contributions/10/reverse" &&
          init?.method === "POST"
        ) {
          return new Response(
            JSON.stringify({
              reversal: makeContribution({
                id: 11,
                entry_type: "reversal",
                reversed_contribution_id: 10,
                reversed_entry_type: "deposit",
              }),
              reversed_contribution: { ...contribution, is_reversed: true },
              compensating_transaction: null,
              progress,
            }),
            { status: 201 }
          );
        }
        return new Response("Unexpected route", { status: 500 });
      }) as typeof fetch;

      const list1 = await api.getSavingsGoals();
      assert.equal(list1.length, 1);
      assert.equal(requests[0].url, "/api/savings-goals");
      assert.deepEqual(requests[0].init?.headers, {
        Authorization: "Bearer stage4-jwt-token",
      });

      await api.getSavingsGoals({ status: "active", include_archived: true });
      assert.equal(
        requests[1].url,
        "/api/savings-goals?status=active&include_archived=true"
      );

      const summary = await api.getSavingsGoalsSummary({
        display_currency: "USD",
        include_archived: false,
      });
      assert.equal(summary.display_currency, "USD");
      assert.equal(
        requests[2].url,
        "/api/savings-goals/summary?display_currency=USD&include_archived=false"
      );

      const created = await api.createSavingsGoal({
        name: "Emergency Fund",
        target_amount: 100000,
        currency: "NGN",
      });
      assert.equal(created.goal.id, 1);
      assert.equal(requests[3].init?.method, "POST");
      assert.deepEqual(requests[3].init?.headers, {
        "Content-Type": "application/json",
        Authorization: "Bearer stage4-jwt-token",
      });

      const detail = await api.getSavingsGoal(1);
      assert.equal(detail.contributions.length, 1);

      await api.updateSavingsGoal(1, { name: "Updated" });
      assert.equal(requests[5].init?.method, "PUT");

      await api.patchSavingsGoal(1, { notes: "Patched" });
      assert.equal(requests[6].init?.method, "PATCH");

      const archived = await api.archiveSavingsGoal(1);
      assert.equal(archived.goal.status, "archived");
      assert.equal(requests[7].url, "/api/savings-goals/1/archive");

      const deleted = await api.deleteSavingsGoal(1);
      assert.equal(deleted.message, "Savings goal deleted");
      assert.equal(requests[8].init?.method, "DELETE");

      const contribOverview = await api.getSavingsGoalContributions(1);
      assert.equal(contribOverview.balance.current_amount, 25000);

      const contribRes = await api.createSavingsGoalContribution(1, {
        entry_type: "deposit",
        amount: 25000,
        record_transaction: false,
      });
      assert.equal(contribRes.transaction, null);

      const reverseRes = await api.reverseSavingsGoalContribution(1, 10, {
        note: "Typo",
      });
      assert.equal(reverseRes.reversal.entry_type, "reversal");
      assert.equal(
        requests[11].url,
        "/api/savings-goals/1/contributions/10/reverse"
      );
    });

    it("covers Upcoming Expenses and Recurring Expense Rules endpoints accurately", async () => {
      const requests: Array<{ url: string; init?: RequestInit }> = [];
      const expense = makeUpcomingExpense();
      const rule = makeRecurringRule();

      globalThis.fetch = (async (
        input: RequestInfo | URL,
        init?: RequestInit
      ) => {
        const url = String(input);
        requests.push({ url, init });

        if (url.startsWith("/api/upcoming-expenses/commitments")) {
          return new Response(
            JSON.stringify({
              commitments: {
                available: true,
                month_key: "2026-12",
                include_overdue: true,
                totals_by_currency: [],
                has_multiple_currencies: false,
                display_currency: "NGN",
                converted_total_amount: 0,
                conversion_unavailable: false,
                conversion_unavailable_reason: null,
                excluded_invalid_date_count: 0,
                unavailable_reason: null,
              },
            }),
            { status: 200 }
          );
        }
        if (url.startsWith("/api/upcoming-expenses?")) {
          return new Response(
            JSON.stringify({ upcoming_expenses: [expense] }),
            { status: 200 }
          );
        }
        if (url === "/api/upcoming-expenses" && init?.method === "POST") {
          return new Response(JSON.stringify({ upcoming_expense: expense }), {
            status: 201,
          });
        }
        if (url === "/api/upcoming-expenses/50") {
          return new Response(JSON.stringify({ upcoming_expense: expense }), {
            status: 200,
          });
        }
        if (url === "/api/upcoming-expenses/50/pay") {
          return new Response(
            JSON.stringify({
              action: "paid",
              occurrence: { ...expense, status: "paid" },
              transaction: {
                id: 700,
                user_id: 1,
                type: "expense",
                amount: 20000,
                date: "2026-12-20",
                description: "Internet Bill",
                category: "Utilities",
              },
              rule: null,
              next_occurrence: null,
              reached_end_date: false,
              creates_financial_transaction: true,
              affects_safe_to_spend: true,
            }),
            { status: 200 }
          );
        }
        if (url === "/api/upcoming-expenses/50/skip") {
          return new Response(
            JSON.stringify({
              action: "skipped",
              occurrence: { ...expense, status: "skipped" },
              transaction: null,
              rule: null,
              next_occurrence: null,
              reached_end_date: false,
              creates_financial_transaction: false,
              affects_safe_to_spend: false,
            }),
            { status: 200 }
          );
        }
        if (url === "/api/upcoming-expenses/50/cancel") {
          return new Response(
            JSON.stringify({
              upcoming_expense: { ...expense, status: "cancelled" },
            }),
            { status: 200 }
          );
        }
        if (url.startsWith("/api/recurring-expenses?")) {
          return new Response(JSON.stringify({ recurring_rules: [rule] }), {
            status: 200,
          });
        }
        if (url === "/api/recurring-expenses" && init?.method === "POST") {
          return new Response(
            JSON.stringify({ rule, initial_occurrence: expense }),
            { status: 201 }
          );
        }
        if (url === "/api/recurring-expenses/9" && init?.method === "GET") {
          return new Response(
            JSON.stringify({ rule, occurrences: [expense] }),
            { status: 200 }
          );
        }
        if (
          url === "/api/recurring-expenses/9" &&
          (init?.method === "PUT" || init?.method === "PATCH")
        ) {
          return new Response(JSON.stringify({ rule }), { status: 200 });
        }
        if (url === "/api/recurring-expenses/9/pause") {
          return new Response(
            JSON.stringify({ rule: { ...rule, is_active: false } }),
            { status: 200 }
          );
        }
        if (url === "/api/recurring-expenses/9/resume") {
          return new Response(
            JSON.stringify({
              rule: { ...rule, is_active: true },
              occurrence: expense,
              occurrence_created: true,
            }),
            { status: 200 }
          );
        }
        return new Response("Unexpected route", { status: 500 });
      }) as typeof fetch;

      await api.getUpcomingExpenses({
        status: "pending",
        recurrence_rule_id: 9,
      });
      assert.equal(
        requests[0].url,
        "/api/upcoming-expenses?status=pending&recurrence_rule_id=9"
      );

      await api.getUpcomingExpenseCommitments({
        month: "2026-12",
        include_overdue: true,
        reference_date: "2026-12-10",
        display_currency: "NGN",
      });
      assert.equal(
        requests[1].url,
        "/api/upcoming-expenses/commitments?month=2026-12&include_overdue=true&reference_date=2026-12-10&display_currency=NGN"
      );

      await api.createUpcomingExpense({
        title: "Internet Bill",
        amount: 20000,
        due_date: "2026-12-20",
      });
      await api.getUpcomingExpense(50);
      await api.updateUpcomingExpense(50, { amount: 22000 });
      assert.equal(requests[4].init?.method, "PUT");
      await api.patchUpcomingExpense(50, { notes: "Updated note" });
      assert.equal(requests[5].init?.method, "PATCH");

      const paid = await api.payUpcomingExpense(50, {
        confirm_fx_conversion: true,
        fx_rate_to_ngn: 1500,
      });
      assert.equal(paid.creates_financial_transaction, true);
      assert.deepEqual(JSON.parse(String(requests[6].init?.body)), {
        confirm_fx_conversion: true,
        fx_rate_to_ngn: 1500,
      });

      const skipped = await api.skipUpcomingExpense(50);
      assert.equal(skipped.creates_financial_transaction, false);

      const cancelled = await api.cancelUpcomingExpense(50);
      assert.equal(cancelled.status, "cancelled");

      const rules = await api.getRecurringExpenses({ is_active: false });
      assert.equal(rules.length, 1);
      assert.equal(requests[9].url, "/api/recurring-expenses?is_active=false");

      const createdRule = await api.createRecurringExpense({
        title: "Rent",
        amount: 150000,
        frequency: "monthly",
        next_due_date: "2027-01-01",
      });
      assert.equal(createdRule.rule.id, 9);
      assert.equal(createdRule.initial_occurrence?.id, 50);

      const ruleDetail = await api.getRecurringExpense(9);
      assert.equal(ruleDetail.occurrences.length, 1);

      await api.updateRecurringExpense(9, { amount: 160000 });
      assert.equal(requests[12].init?.method, "PUT");
      await api.patchRecurringExpense(9, { title: "Home Rent" });
      assert.equal(requests[13].init?.method, "PATCH");

      const paused = await api.pauseRecurringExpense(9);
      assert.equal(paused.is_active, false);

      const resumed = await api.resumeRecurringExpense(9, {
        next_due_date: "2027-02-01",
      });
      assert.equal(resumed.occurrence_created, true);
    });

    it("parses backend status and error_code into ApiError cleanly without breaking plain-text or HTML fallbacks", async () => {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            error: "Stage 4 schema not migrated",
            error_code: "stage4_schema_not_ready",
          }),
          { status: 503, headers: { "content-type": "application/json" } }
        )) as typeof fetch;

      await assert.rejects(
        () => api.getSavingsGoals(),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 503 &&
          err.errorCode === "stage4_schema_not_ready" &&
          err.message === "Stage 4 schema not migrated"
      );

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            message: "Explicit FX confirmation is required",
            error_code: "fx_confirmation_required",
          }),
          { status: 422, headers: { "content-type": "application/json" } }
        )) as typeof fetch;

      await assert.rejects(
        () => api.payUpcomingExpense(50),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 422 &&
          err.errorCode === "fx_confirmation_required"
      );

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            message: "Currency cannot be modified once contributions exist",
            error_code: "currency_immutable",
          }),
          { status: 409, headers: { "content-type": "application/json" } }
        )) as typeof fetch;

      await assert.rejects(
        () => api.updateSavingsGoal(1, { currency: "USD" }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 409 &&
          err.errorCode === "currency_immutable"
      );

      // 401 Authentication response
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ message: "Authentication token required" }),
          { status: 401, headers: { "content-type": "application/json" } }
        )) as typeof fetch;

      await assert.rejects(
        () => api.getSavingsGoals(),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 401 &&
          err.message === "Authentication token required"
      );

      // 403 Authorization response
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ message: "Access denied" }),
          { status: 403, headers: { "content-type": "application/json" } }
        )) as typeof fetch;

      await assert.rejects(
        () => api.getSavingsGoals(),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 403 &&
          err.message === "Access denied"
      );

      // Plain-text response
      globalThis.fetch = (async () =>
        new Response("Service Temporarily Unavailable", {
          status: 503,
          headers: { "content-type": "text/plain" },
        })) as typeof fetch;

      await assert.rejects(
        () => api.getSavingsGoals(),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 503 &&
          err.message === "Service Temporarily Unavailable"
      );

      // HTML error response
      globalThis.fetch = (async () =>
        new Response("<html><body>500 Internal Error</body></html>", {
          status: 500,
          headers: { "content-type": "text/html" },
        })) as typeof fetch;

      await assert.rejects(
        () => api.getSavingsGoals(),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 500 &&
          err.message === "Failed to fetch savings goals"
      );

      // HTTP 200 with HTML (SPA fallback)
      globalThis.fetch = (async () =>
        new Response("<!DOCTYPE html><html><body>SPA Root</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })) as typeof fetch;

      await assert.rejects(
        () => api.getSavingsGoals(),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 200 &&
          err.message.includes("Unexpected HTML response")
      );

      // Malformed JSON response
      globalThis.fetch = (async () =>
        new Response("{ malformed json }", {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch;

      await assert.rejects(
        () => api.getSavingsGoals(),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 200 &&
          err.message === "Invalid JSON response from server"
      );
    });
  });

  describe("Stage4Context controller — loading, errors, availability, deduplication, stale responses & sessions", () => {
    it("isolates resource loading/errors and handles 503 readiness, 404 disabled vs 404 not_found, and 401", async () => {
      const apiClient = createStubApiClient({
        getUpcomingExpenses: async () => {
          throw new ApiError(
            "Stage 4 database schema is not ready",
            503,
            "stage4_schema_not_ready"
          );
        },
        getRecurringExpenses: async () => {
          throw new ApiError("Endpoint not mounted", 404);
        },
        getSavingsGoal: async () => {
          throw new ApiError("Savings goal not found", 404, "not_found");
        },
        getSavingsGoalsSummary: async () => {
          throw new ApiError("Authentication required", 401);
        },
      });

      const controller = createStage4Controller({
        apiClient,
        refreshTransactions: async () => {},
        getExchangeRate: () => null,
        ensureExchangeRates: async () => {},
      });
      controller.setUserIdentity("1:user@example.com");

      // Healthy collection sets availability to available
      const goals = await controller.fetchGoals();
      assert.equal(goals?.length, 1);
      assert.equal(controller.getState().availability.status, "available");
      assert.equal(controller.getState().errors.goals, null);

      // 503 stage4_schema_not_ready switches availability to schema_not_ready without affecting loaded goals
      const expenses = await controller.fetchUpcomingExpenses();
      assert.equal(expenses, null);
      assert.equal(
        controller.getState().availability.status,
        "schema_not_ready"
      );
      assert.equal(
        controller.getState().availability.errorCode,
        "stage4_schema_not_ready"
      );
      assert.equal(
        controller.getState().errors.upcomingExpenses?.isReadinessError,
        true
      );
      assert.equal(controller.getState().goals.length, 1);

      // 404 on collection endpoint switches availability to disabled
      await controller.fetchRecurringRules();
      assert.equal(controller.getState().availability.status, "disabled");
      assert.equal(
        controller.getState().errors.recurringRules?.isReadinessError,
        true
      );

      // Recover via healthy fetch -> back to available
      await controller.fetchGoals(undefined, { force: true });
      assert.equal(controller.getState().availability.status, "available");

      // 404 with errorCode: "not_found" on :id route must NOT mark Stage 4 disabled
      const missingDetail = await controller.fetchGoalDetail(999);
      assert.equal(missingDetail, null);
      assert.equal(controller.getState().availability.status, "available");
      assert.equal(
        controller.getState().errors.goalDetails[999]?.isReadinessError,
        false
      );
      assert.equal(
        controller.getState().errors.goalDetails[999]?.errorCode,
        "not_found"
      );

      // 401 error records resource error cleanly without marking Stage 4 disabled
      await controller.fetchGoalsSummary();
      assert.equal(controller.getState().availability.status, "available");
      assert.equal(controller.getState().errors.goalsSummary?.status, 401);

      controller.clearErrors();
      assert.equal(controller.getState().errors.goalsSummary, null);
      assert.equal(controller.getState().errors.goalDetails[999], undefined);
    });

    it("deduplicates identical concurrent fetches, distinguishes query params, and protects against stale responses", async () => {
      let callCount = 0;
      const activeDeferred = deferred<
        Array<{ goal: SavingsGoal; progress: SavingsGoalProgressResult }>
      >();
      const archivedDeferred = deferred<
        Array<{ goal: SavingsGoal; progress: SavingsGoalProgressResult }>
      >();

      const apiClient = createStubApiClient({
        getSavingsGoals: async (params) => {
          callCount += 1;
          if (params?.status === "archived") {
            return archivedDeferred.promise;
          }
          return activeDeferred.promise;
        },
      });

      const controller = createStage4Controller({
        apiClient,
        refreshTransactions: async () => {},
        getExchangeRate: () => null,
        ensureExchangeRates: async () => {},
      });
      controller.setUserIdentity("1:user@example.com");

      // Concurrent identical calls deduplicate to 1 API call
      const p1 = controller.fetchGoals({ status: "active" });
      const p2 = controller.fetchGoals({ status: "active" });
      assert.equal(callCount, 1);
      assert.equal(controller.getState().loading.goals, true);

      // Different query params issue a separate request; resolve newer faster than older
      const pArchived = controller.fetchGoals({ status: "archived" });
      assert.equal(callCount, 2);

      const archivedItem = {
        goal: makeGoal({ id: 2, name: "Archived Goal", status: "archived" }),
        progress: makeProgress(2, { is_archived: true }),
      };
      archivedDeferred.resolve([archivedItem]);
      const archivedResult = await pArchived;
      assert.equal(archivedResult?.[0].goal.name, "Archived Goal");
      assert.equal(controller.getState().goals[0].goal.name, "Archived Goal");
      assert.equal(controller.getState().loading.goals, false);

      // Now older slow request resolves: must NOT overwrite newer state
      const activeItem = {
        goal: makeGoal({ id: 1, name: "Old Active Goal" }),
        progress: makeProgress(1),
      };
      activeDeferred.resolve([activeItem]);
      const staleResult = await Promise.all([p1, p2]);
      assert.deepEqual(staleResult, [null, null]);
      assert.equal(controller.getState().goals[0].goal.name, "Archived Goal");

      // Force bypasses cache / in-flight dedup
      const forcePromise = controller.fetchGoals(
        { status: "archived" },
        { force: true }
      );
      assert.equal(callCount, 3);
      await forcePromise;
    });

    it("clears all cached data and ignores in-flight responses on logout or user switch", async () => {
      const aliceDeferred = deferred<
        Array<{ goal: SavingsGoal; progress: SavingsGoalProgressResult }>
      >();
      let requestedForBob = false;

      const apiClient = createStubApiClient({
        getSavingsGoals: async () => {
          if (!requestedForBob) {
            return aliceDeferred.promise;
          }
          return [
            {
              goal: makeGoal({ id: 99, user_id: 2, name: "Bob Goal" }),
              progress: makeProgress(99),
            },
          ];
        },
      });

      const controller = createStage4Controller({
        apiClient,
        refreshTransactions: async () => {},
        getExchangeRate: () => null,
        ensureExchangeRates: async () => {},
      });

      assert.equal(normalizeAuthUserKey({ id: 1, email: "ALICE@test.com " }), "1:alice@test.com");
      assert.equal(normalizeAuthUserKey(null), null);

      // Unauthenticated fetch returns null without calling API
      assert.equal(await controller.fetchGoals(), null);

      controller.setUserIdentity("1:alice@test.com");
      const aliceFetch = controller.fetchGoals();
      assert.equal(controller.getState().loading.goals, true);

      // Switch user synchronously via syncUserIdentitySilent before Alice's fetch settles
      const didReset = controller.syncUserIdentitySilent("2:bob@test.com");
      assert.equal(didReset, true);
      assert.equal(controller.getState().sessionUserKey, "2:bob@test.com");
      assert.equal(controller.getState().loading.goals, false);
      assert.equal(controller.getState().goals.length, 0);

      requestedForBob = true;
      await controller.fetchGoals();
      assert.equal(controller.getState().goals[0].goal.name, "Bob Goal");

      // Alice's delayed response arrives -> must be completely ignored
      aliceDeferred.resolve([
        {
          goal: makeGoal({ id: 1, user_id: 1, name: "Alice Leak" }),
          progress: makeProgress(1),
        },
      ]);
      assert.equal(await aliceFetch, null);
      assert.equal(controller.getState().goals[0].goal.name, "Bob Goal");

      // Logout clears everything
      controller.setUserIdentity(null);
      assert.equal(controller.getState().goals.length, 0);
      assert.equal(controller.getState().availability.status, "unknown");
    });
  });

  describe("Cash-flow synchronization and FX safety", () => {
    it("awaits refreshTransactions ONLY when backend confirms a financial cash-flow transaction was created", async () => {
      const events: string[] = [];
      const refreshGate = deferred<void>();

      const apiClient = createStubApiClient({
        createSavingsGoalContribution: async (_goalId, payload) => {
          const createsTx = Boolean(payload.record_transaction);
          return {
            contribution: makeContribution({
              linked_transaction_id: createsTx ? 501 : null,
              linked_tx_type: createsTx ? "savings" : null,
            }),
            transaction: createsTx
              ? {
                  id: 501,
                  user_id: 1,
                  type: "savings",
                  amount: payload.amount,
                  date: "2026-12-05",
                  description: "Goal contribution",
                  category: "Emergency",
                  is_goal_withdrawal: false,
                  income_classification: null,
                }
              : null,
            progress: makeProgress(1, { current_amount: 50000 }),
          };
        },
        reverseSavingsGoalContribution: async (_goalId, contribId) => {
          const linked = contribId === 20;
          return {
            reversal: makeContribution({
              id: 21,
              entry_type: "reversal",
              reversed_contribution_id: contribId,
            }),
            reversed_contribution: makeContribution({
              id: contribId,
              is_reversed: true,
            }),
            compensating_transaction: linked
              ? {
                  id: 601,
                  user_id: 1,
                  type: "income",
                  amount: 25000,
                  date: "2026-12-06",
                  description: "Reversal",
                  category: "Emergency",
                  is_reversal_compensation: true,
                  income_classification: "reversal_compensation",
                }
              : null,
            progress: makeProgress(1, { current_amount: 0 }),
          };
        },
      });

      const controller = createStage4Controller({
        apiClient,
        refreshTransactions: async () => {
          events.push("refreshTransactions:start");
          await refreshGate.promise;
          events.push("refreshTransactions:done");
        },
        getExchangeRate: () => null,
        ensureExchangeRates: async () => {},
      });
      controller.setUserIdentity("1:user@example.com");

      // 1. Ledger-only contribution -> NO refreshTransactions
      await controller.addGoalContribution(1, {
        entry_type: "deposit",
        amount: 25000,
        record_transaction: false,
      });
      assert.equal(events.length, 0);

      // 2. Skip & Cancel & Pause & Resume -> NO refreshTransactions
      await controller.skipUpcomingExpense(50);
      await controller.cancelUpcomingExpense(50);
      await controller.pauseRecurringRule(9);
      await controller.resumeRecurringRule(9);
      assert.equal(events.length, 0);

      // 3. Ledger-only reversal -> NO refreshTransactions
      await controller.reverseGoalContribution(1, 10);
      assert.equal(events.length, 0);

      // 4. Cash-flow-linked contribution -> MUST await refreshTransactions before resolving
      let resolved = false;
      const linkedContribPromise = controller
        .addGoalContribution(1, {
          entry_type: "deposit",
          amount: 25000,
          record_transaction: true,
        })
        .then((res) => {
          resolved = true;
          events.push("addGoalContribution:resolved");
          return res;
        });

      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual([...events], ["refreshTransactions:start"]);
      assert.equal(resolved, false);

      refreshGate.resolve();
      await linkedContribPromise;
      assert.equal(resolved, true);
      assert.deepEqual([...events], [
        "refreshTransactions:start",
        "refreshTransactions:done",
        "addGoalContribution:resolved",
      ]);

      // 5. Linked reversal & Pay upcoming expense -> BOTH trigger refreshTransactions
      const controller2 = createStage4Controller({
        apiClient,
        refreshTransactions: async () => {
          events.push("refresh2");
        },
        getExchangeRate: () => null,
        ensureExchangeRates: async () => {},
      });
      controller2.setUserIdentity("1:user@example.com");
      await controller2.reverseGoalContribution(1, 20);
      await controller2.payUpcomingExpense(50);
      assert.deepEqual(events.slice(-2), ["refresh2", "refresh2"]);
    });

    it("never converts foreign currencies with fallback rate 1 when FX rates are unavailable, and converts accurately when verified", async () => {
      let rates: Record<string, Record<string, number>> = {};
      const apiClient = createStubApiClient({
        getSavingsGoals: async () => [
          {
            goal: makeGoal({
              id: 1,
              currency: "USD",
              target_amount: 100,
            }),
            progress: makeProgress(1, {
              currency: "USD",
              target_amount: 100,
              current_amount: 40,
              total_deposits: 40,
              remaining_to_target: 60,
            }),
          },
        ],
        getUpcomingExpenses: async () => [
          makeUpcomingExpense({
            id: 50,
            currency: "USD",
            amount: 50,
            due_date: "2026-12-20",
            status: "pending",
          }),
        ],
      });

      const controller = createStage4Controller({
        apiClient,
        refreshTransactions: async () => {},
        getExchangeRate: (from, to) => rates[from]?.[to] ?? null,
        ensureExchangeRates: async () => {},
      });
      controller.setUserIdentity("1:user@example.com");
      await controller.fetchGoals();
      await controller.fetchUpcomingExpenses();

      // Same-currency identity is always 1
      assert.equal(controller.getVerifiedExchangeRate("NGN", "NGN"), 1);
      assert.equal(controller.getVerifiedExchangeRate(" usd ", "USD"), 1);

      // Missing rate returns null / unavailable (NEVER 1)
      assert.equal(controller.getVerifiedExchangeRate("USD", "NGN"), null);
      const unavailableConv = controller.convertAmountSafely(100, "USD", "NGN");
      assert.equal(unavailableConv.available, false);
      assert.equal(unavailableConv.amount, null);
      assert.equal(unavailableConv.unavailable_reason, "missing_exchange_rate");

      const unavailableGoalSummary = controller.summarizeGoalsInDisplayCurrency({
        displayCurrency: "NGN",
      });
      assert.equal(unavailableGoalSummary.conversion_unavailable, true);
      assert.equal(unavailableGoalSummary.total_target_converted, null);

      const unavailableCommitments = controller.summarizeUpcomingCommitments({
        monthKey: "2026-12",
        displayCurrency: "NGN",
      });
      assert.equal(unavailableCommitments.conversion_unavailable, true);
      assert.equal(unavailableCommitments.converted_total_amount, null);

      // Verified rate produces exact conversions
      rates = { USD: { NGN: 1500 } };
      assert.equal(controller.getVerifiedExchangeRate("USD", "NGN"), 1500);
      const validConv = controller.convertAmountSafely(100, "USD", "NGN");
      assert.equal(validConv.available, true);
      assert.equal(validConv.amount, 150000);

      const validGoalSummary = controller.summarizeGoalsInDisplayCurrency({
        displayCurrency: "NGN",
      });
      assert.equal(validGoalSummary.conversion_unavailable, false);
      assert.equal(validGoalSummary.total_target_converted, 150000);
      assert.equal(validGoalSummary.total_current_converted, 60000);
      assert.equal(validGoalSummary.total_remaining_converted, 90000);

      const validCommitments = controller.summarizeUpcomingCommitments({
        monthKey: "2026-12",
        displayCurrency: "NGN",
      });
      assert.equal(validCommitments.conversion_unavailable, false);
      assert.equal(validCommitments.converted_total_amount, 75000);
    });
  });

  describe("Stage4Provider React tree integration", () => {
    it("mounts cleanly inside MemoryRouter + AuthProvider + TransactionProvider and provides Stage4Context", () => {
      let observedStatus = "";
      let observedRate: number | null = null;

      function Stage4Probe() {
        const stage4 = useStage4();
        observedStatus = stage4.availability.status;
        observedRate = stage4.getVerifiedExchangeRate("NGN", "NGN");
        return React.createElement(
          "div",
          null,
          `stage4:${stage4.availability.status}`
        );
      }

      const html = renderToStaticMarkup(
        React.createElement(
          MemoryRouter,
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
                React.createElement(Stage4Probe)
              )
            )
          )
        )
      );

      assert.match(html, /<div>stage4:unknown<\/div>/);
      assert.equal(observedStatus, "unknown");
      assert.equal(observedRate, 1);
    });

    it("throws a clear error when useStage4 is called outside Stage4Provider", () => {
      function InvalidProbe() {
        useStage4();
        return null;
      }

      assert.throws(
        () => renderToStaticMarkup(React.createElement(InvalidProbe)),
        /useStage4 must be used within a Stage4Provider/
      );
    });
  });

  describe("Stage4Context mutations update state & track mutating flags", () => {
    it("updates goals, upcoming expenses, and recurring rules across CRUD/lifecycle mutations and resets mutating flags", async () => {
      const apiClient = createStubApiClient();
      const controller = createStage4Controller({
        apiClient,
        refreshTransactions: async () => {},
        getExchangeRate: () => null,
        ensureExchangeRates: async () => {},
      });
      controller.setUserIdentity("1:user@example.com");

      const createdGoal = await controller.createGoal({
        name: "Emergency Fund",
        target_amount: 100000,
      });
      assert.equal(createdGoal.goal.id, 1);
      assert.equal(controller.getState().goals.length, 1);
      assert.equal(controller.getState().mutating.createGoal, false);

      await controller.fetchGoalDetail(1);
      assert.equal(controller.getState().goalDetailsById[1]?.goal.id, 1);

      await controller.archiveGoal(1);
      assert.equal(controller.getState().goals[0].goal.status, "archived");
      assert.equal(controller.getState().mutating.archiveGoal, false);

      await controller.deleteGoal(1);
      assert.equal(controller.getState().goals.length, 0);
      assert.equal(controller.getState().goalDetailsById[1], undefined);

      await controller.createUpcomingExpense({
        title: "Internet Bill",
        amount: 20000,
        due_date: "2026-12-20",
      });
      assert.equal(controller.getState().upcomingExpenses.length, 1);

      await controller.fetchMonthlyCommitments({ month: "2026-12" });
      assert.equal(controller.getState().monthlyCommitments?.month_key, "2026-12");

      const createdRule = await controller.createRecurringRule({
        title: "Rent",
        amount: 150000,
        frequency: "monthly",
        next_due_date: "2027-01-01",
      });
      assert.equal(createdRule.rule.id, 9);
      assert.equal(controller.getState().recurringRules.length, 1);

      await controller.fetchRecurringRuleDetail(9);
      assert.equal(controller.getState().recurringRuleDetailsById[9]?.rule.id, 9);

      const paused = await controller.pauseRecurringRule(9);
      assert.equal(paused.is_active, false);
      assert.equal(controller.getState().recurringRules[0].is_active, false);

      const resumed = await controller.resumeRecurringRule(9);
      assert.equal(resumed.rule.is_active, true);
      assert.equal(controller.getState().recurringRules[0].is_active, true);
    });
  });
});
