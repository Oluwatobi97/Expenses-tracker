process.env.DISABLE_AUTO_LISTEN = "true";

import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { app } from "../server.js";
import { Pool } from "pg";
import pool, {
  createPoolFromEnv,
  isMockDatabasePool,
  resetMockStoreForTesting,
} from "../config/db.config.js";
import { setStage4MetadataProbeForTesting } from "../db/stage4MockQuery.js";
import { createStage4Router } from "../routes/stage4Routes.js";
import { SchemaVerificationResult } from "../db/migrate.js";
import { calculateTotals } from "../utils/financial.js";

/**
 * Stage 4 HTTP API Integration Tests against Express `app` (`src/server.ts`).
 * NOTE: Runs with DATABASE_URL unset, executing queries against the in-memory `mockStore`
 * (`src/config/db.config.ts` + `src/db/stage4MockQuery.ts`). Real PostgreSQL constraints,
 * triggers, and MVCC locks are tested separately against PostgreSQL when DATABASE_URL is configured.
 */

let server: http.Server;
let baseUrl: string;

function signToken(userId: number, email: string): string {
  const secret = process.env.JWT_SECRET || "your_jwt_secret_key_here";
  return jwt.sign({ userId, email }, secret, { expiresIn: "1h" });
}

async function apiRequest(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.token) {
    headers["Authorization"] = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

describe("Stage 4 HTTP API Integration Tests (Mock DB Mode)", () => {
  before(async () => {
    await new Promise<void>((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  beforeEach(() => {
    resetMockStoreForTesting();
  });

  describe("authentication & strict cross-user ownership boundaries", () => {
    it("rejects unauthenticated requests with 401 and isolates resources across users", async () => {
      assert.equal((await apiRequest("/api/savings-goals")).status, 401);
      assert.equal((await apiRequest("/api/upcoming-expenses")).status, 401);
      assert.equal((await apiRequest("/api/recurring-expenses")).status, 401);

      const aliceToken = signToken(10, "alice@example.com");
      const bobToken = signToken(20, "bob@example.com");

      // Create goal for Alice (spoofed user_id must be ignored)
      const createGoal = await apiRequest("/api/savings-goals", {
        method: "POST",
        token: aliceToken,
        body: {
          user_id: 999,
          name: "Alice House Deposit",
          target_amount: 500000,
          currency: "NGN",
        },
      });
      assert.equal(createGoal.status, 201);
      const goalId = createGoal.data.goal.id;
      assert.equal(createGoal.data.goal.user_id, 10);

      // Bob cannot read, update, archive, delete, contribute to, or reverse Alice's goal
      assert.equal(
        (await apiRequest(`/api/savings-goals/${goalId}`, { token: bobToken })).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/savings-goals/${goalId}`, {
            method: "PUT",
            token: bobToken,
            body: { name: "Hijack" },
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/savings-goals/${goalId}/archive`, {
            method: "POST",
            token: bobToken,
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/savings-goals/${goalId}`, {
            method: "DELETE",
            token: bobToken,
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/savings-goals/${goalId}/contributions`, {
            method: "POST",
            token: bobToken,
            body: { entry_type: "deposit", amount: 1000 },
          })
        ).status,
        404
      );

      // Upcoming expenses & recurring rules cross-user isolation
      const aliceExpense = await apiRequest("/api/upcoming-expenses", {
        method: "POST",
        token: aliceToken,
        body: {
          user_id: 20,
          title: "Alice Electric",
          amount: 15000,
          due_date: "2026-11-20",
        },
      });
      assert.equal(aliceExpense.status, 201);
      const expId = aliceExpense.data.upcoming_expense.id;
      assert.equal(aliceExpense.data.upcoming_expense.user_id, 10);

      assert.equal(
        (await apiRequest(`/api/upcoming-expenses/${expId}`, { token: bobToken })).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/upcoming-expenses/${expId}/pay`, {
            method: "POST",
            token: bobToken,
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/upcoming-expenses/${expId}/skip`, {
            method: "POST",
            token: bobToken,
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/upcoming-expenses/${expId}/cancel`, {
            method: "POST",
            token: bobToken,
          })
        ).status,
        404
      );

      const aliceRule = await apiRequest("/api/recurring-expenses", {
        method: "POST",
        token: aliceToken,
        body: {
          title: "Alice Gym",
          amount: 20000,
          frequency: "monthly",
          next_due_date: "2026-11-05",
        },
      });
      assert.equal(aliceRule.status, 201);
      const ruleId = aliceRule.data.rule.id;

      assert.equal(
        (await apiRequest(`/api/recurring-expenses/${ruleId}`, { token: bobToken })).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/recurring-expenses/${ruleId}/pause`, {
            method: "POST",
            token: bobToken,
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(`/api/recurring-expenses/${ruleId}/resume`, {
            method: "POST",
            token: bobToken,
          })
        ).status,
        404
      );
    });
  });

  describe("Savings Goals, Contributions, Reversals & Safe-to-Spend isolation", () => {
    it("supports goal validation, delete-only-without-contributions, archiving, and progress tracking", async () => {
      const token = signToken(11, "sara@example.com");

      // Validation failures
      const badGoal = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: { name: "   ", target_amount: -100 },
      });
      assert.equal(badGoal.status, 400);

      // Empty goal can be created & deleted
      const emptyGoal = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: {
          name: "Temp Goal",
          target_amount: 25000,
          currency: "USD",
          target_date: "2027-01-15",
        },
      });
      assert.equal(emptyGoal.status, 201);
      const delEmpty = await apiRequest(
        `/api/savings-goals/${emptyGoal.data.goal.id}`,
        { method: "DELETE", token }
      );
      assert.equal(delEmpty.status, 200);

      // Goal with contribution history cannot be deleted or have currency changed, must be archived
      const realGoalRes = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: {
          name: "New Laptop",
          category: "Equipment",
          target_amount: 1000,
          currency: "USD",
        },
      });
      assert.equal(realGoalRes.status, 201);
      const goalId = realGoalRes.data.goal.id;

      const depRes = await apiRequest(`/api/savings-goals/${goalId}/contributions`, {
        method: "POST",
        token,
        body: {
          entry_type: "deposit",
          amount: 400,
          occurred_on: "2026-11-10",
          record_transaction: false,
        },
      });
      assert.equal(depRes.status, 201);
      assert.equal(depRes.data.transaction, null);
      assert.equal(depRes.data.progress.current_amount, 400);
      assert.equal(depRes.data.progress.progress_percentage, 40);

      const delWithHistory = await apiRequest(`/api/savings-goals/${goalId}`, {
        method: "DELETE",
        token,
      });
      assert.equal(delWithHistory.status, 409);

      const changeCurrWithHistory = await apiRequest(`/api/savings-goals/${goalId}`, {
        method: "PUT",
        token,
        body: { currency: "NGN" },
      });
      assert.equal(changeCurrWithHistory.status, 409);

      // Archive goal & verify archived goal rejects new contributions
      const archRes = await apiRequest(`/api/savings-goals/${goalId}/archive`, {
        method: "POST",
        token,
      });
      assert.equal(archRes.status, 200);
      assert.equal(archRes.data.goal.status, "archived");

      const contribArchived = await apiRequest(
        `/api/savings-goals/${goalId}/contributions`,
        {
          method: "POST",
          token,
          body: { entry_type: "deposit", amount: 100 },
        }
      );
      assert.equal(contribArchived.status, 422);
    });

    it("enforces withdrawal balance, FX confirmation rules, linked transactions, Safe-to-Spend isolation, and reversal integrity", async () => {
      const token = signToken(12, "david@example.com");

      // Record baseline income of 100,000 NGN
      const incRes = await apiRequest("/api/transactions", {
        method: "POST",
        token,
        body: {
          type: "income",
          amount: 100000,
          date: "2026-11-01",
          description: "Salary",
          category: "Salary",
        },
      });
      assert.equal(incRes.status, 201);

      const usdGoalRes = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: {
          name: "USD Travel Fund",
          target_amount: 500,
          currency: "USD",
        },
      });
      const usdGoalId = usdGoalRes.data.goal.id;

      // Unlinked USD deposit does NOT affect Safe-to-Spend
      const unlinkedUsdDep = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions`,
        {
          method: "POST",
          token,
          body: {
            entry_type: "deposit",
            amount: 100,
            occurred_on: "2026-11-02",
            record_transaction: false,
          },
        }
      );
      assert.equal(unlinkedUsdDep.status, 201);

      let txsAfterUnlinked = await apiRequest("/api/transactions/12", { token });
      assert.equal(calculateTotals(txsAfterUnlinked.data).balance, 100000);

      // Foreign currency linked deposit without confirmation is rejected (422)
      const unconfirmedFx = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions`,
        {
          method: "POST",
          token,
          body: {
            entry_type: "deposit",
            amount: 50,
            record_transaction: true,
            fx_rate_to_ngn: 1600,
            fx_source: "manual_user_confirmed",
          },
        }
      );
      assert.equal(unconfirmedFx.status, 422);
      assert.equal(unconfirmedFx.data.error_code, "fx_confirmation_required");

      // Confirmed foreign currency deposit creates linked 'savings' transaction in NGN (50 * 1600 = 80000)
      const confirmedUsdDep = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions`,
        {
          method: "POST",
          token,
          body: {
            entry_type: "deposit",
            amount: 50,
            occurred_on: "2026-11-03",
            record_transaction: true,
            confirm_fx_conversion: true,
            fx_rate_to_ngn: 1600,
            fx_source: "manual_user_confirmed",
          },
        }
      );
      assert.equal(confirmedUsdDep.status, 201);
      assert.equal(confirmedUsdDep.data.transaction.type, "savings");
      assert.equal(confirmedUsdDep.data.transaction.amount, 80000);
      assert.equal(confirmedUsdDep.data.contribution.converted_amount_ngn, 80000);
      assert.equal(confirmedUsdDep.data.progress.current_amount, 150);

      let txsAfterLinkedDep = await apiRequest("/api/transactions/12", { token });
      assert.equal(calculateTotals(txsAfterLinkedDep.data).savings, 80000);
      assert.equal(calculateTotals(txsAfterLinkedDep.data).balance, 20000);

      // Withdrawal exceeding balance rejected
      const overWithdraw = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions`,
        {
          method: "POST",
          token,
          body: {
            entry_type: "withdrawal",
            amount: 150.01,
          },
        }
      );
      assert.equal(overWithdraw.status, 422);
      assert.equal(overWithdraw.data.error_code, "insufficient_balance");

      // Valid linked withdrawal restores NGN cash flow via 'income' transaction
      const validWithdraw = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions`,
        {
          method: "POST",
          token,
          body: {
            entry_type: "withdrawal",
            amount: 120,
            occurred_on: "2026-11-04",
            record_transaction: true,
            confirm_fx_conversion: true,
            fx_rate_to_ngn: 1600,
            fx_source: "manual_user_confirmed",
          },
        }
      );
      assert.equal(validWithdraw.status, 201);
      assert.equal(validWithdraw.data.transaction.type, "income");
      assert.equal(validWithdraw.data.progress.current_amount, 30);

      // Reversing deposit 1 (100 USD) when current balance is 30 USD would leave balance negative (-70 USD) -> rejected!
      const invalidDepositRev = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions/${unlinkedUsdDep.data.contribution.id}/reverse`,
        {
          method: "POST",
          token,
          body: { note: "Should fail due to insufficient remaining balance" },
        }
      );
      assert.equal(invalidDepositRev.status, 422);
      assert.equal(invalidDepositRev.data.error_code, "insufficient_balance");

      // Reversing the withdrawal (120 USD) succeeds and restores balance to 150 USD
      const revWithdraw = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions/${validWithdraw.data.contribution.id}/reverse`,
        {
          method: "POST",
          token,
          body: { note: "Cancelled withdrawal" },
        }
      );
      assert.equal(revWithdraw.status, 201);
      assert.equal(revWithdraw.data.reversal.entry_type, "reversal");
      assert.equal(revWithdraw.data.reversal.linked_transaction_id, null);
      assert.equal(revWithdraw.data.compensating_transaction.type, "savings");
      assert.equal(revWithdraw.data.compensating_transaction.amount, 192000);
      assert.equal(
        revWithdraw.data.reversal.reversal_transaction_id,
        revWithdraw.data.compensating_transaction.id
      );
      assert.equal(revWithdraw.data.reversal.reversal_tx_type, "savings");
      assert.equal(revWithdraw.data.progress.current_amount, 150);

      // Duplicate reversal on same entry rejected (409)
      const dupRev = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions/${validWithdraw.data.contribution.id}/reverse`,
        { method: "POST", token, body: {} }
      );
      assert.equal(dupRev.status, 409);

      // Reversal of a reversal rejected (422)
      const revChain = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions/${revWithdraw.data.reversal.id}/reverse`,
        { method: "POST", token, body: {} }
      );
      assert.equal(revChain.status, 422);

      // History reflects all append-only rows and is_reversed flags
      const history = await apiRequest(
        `/api/savings-goals/${usdGoalId}/contributions`,
        { token }
      );
      assert.equal(history.status, 200);
      assert.equal(history.data.contributions.length, 4);
      const revFlags = history.data.contributions.map((c: any) => ({
        id: c.id,
        entry_type: c.entry_type,
        is_reversed: c.is_reversed,
      }));
      assert.equal(revFlags[2].is_reversed, true);
      assert.equal(revFlags[3].entry_type, "reversal");
    });
  });

  describe("Upcoming Expenses & Recurring Rules lifecycle", () => {
    it("supports one-off upcoming expenses CRUD, pay with FX snapshot, skip, cancel, and unpaid edit guard", async () => {
      const token = signToken(13, "maya@example.com");

      // Baseline income 200,000 NGN
      await apiRequest("/api/transactions", {
        method: "POST",
        token,
        body: {
          type: "income",
          amount: 200000,
          date: "2026-11-01",
          description: "Income",
          category: "Salary",
        },
      });

      const created = await apiRequest("/api/upcoming-expenses", {
        method: "POST",
        token,
        body: {
          title: "Cloud Hosting",
          category: "utilities",
          amount: 25,
          currency: "USD",
          due_date: "2026-11-20",
        },
      });
      assert.equal(created.status, 201);
      const expId = created.data.upcoming_expense.id;
      assert.equal(created.data.upcoming_expense.category, "Utilities");

      // Edit pending expense
      const edited = await apiRequest(`/api/upcoming-expenses/${expId}`, {
        method: "PUT",
        token,
        body: { amount: 30, title: "Cloud Hosting Pro" },
      });
      assert.equal(edited.status, 200);
      assert.equal(edited.data.upcoming_expense.amount, 30);

      // Pay USD expense requires FX confirmation
      const unconfirmedPay = await apiRequest(`/api/upcoming-expenses/${expId}/pay`, {
        method: "POST",
        token,
        body: { fx_rate_to_ngn: 1600 },
      });
      assert.equal(unconfirmedPay.status, 422);

      // Pay with confirmed FX creates 'expense' transaction (30 * 1600 = 48,000 NGN)
      const paidPay = await apiRequest(`/api/upcoming-expenses/${expId}/pay`, {
        method: "POST",
        token,
        body: {
          confirm_fx_conversion: true,
          fx_rate_to_ngn: 1600,
          fx_source: "manual_user_confirmed",
          paid_at: "2026-11-18T12:00:00.000Z",
        },
      });
      assert.equal(paidPay.status, 200);
      assert.equal(paidPay.data.occurrence.status, "paid");
      assert.equal(paidPay.data.occurrence.paid_amount_ngn, 48000);
      assert.equal(paidPay.data.transaction.type, "expense");
      assert.equal(paidPay.data.transaction.amount, 48000);

      // Editing paid expense is rejected (409)
      const editPaid = await apiRequest(`/api/upcoming-expenses/${expId}`, {
        method: "PUT",
        token,
        body: { amount: 999 },
      });
      assert.equal(editPaid.status, 409);

      // Re-paying paid expense rejected (409)
      const repay = await apiRequest(`/api/upcoming-expenses/${expId}/pay`, {
        method: "POST",
        token,
        body: { confirm_fx_conversion: true, fx_rate_to_ngn: 1600, fx_source: "m" },
      });
      assert.equal(repay.status, 409);

      // One-off skip & cancel create NO transaction
      const exp2 = await apiRequest("/api/upcoming-expenses", {
        method: "POST",
        token,
        body: { title: "Haircut", amount: 5000, due_date: "2026-11-22" },
      });
      const skipRes = await apiRequest(
        `/api/upcoming-expenses/${exp2.data.upcoming_expense.id}/skip`,
        { method: "POST", token }
      );
      assert.equal(skipRes.status, 200);
      assert.equal(skipRes.data.occurrence.status, "skipped");
      assert.equal(skipRes.data.transaction, null);
      assert.equal(skipRes.data.affects_safe_to_spend, false);

      const exp3 = await apiRequest("/api/upcoming-expenses", {
        method: "POST",
        token,
        body: { title: "Unused Pass", amount: 7000, due_date: "2026-11-25" },
      });
      const cancelRes = await apiRequest(
        `/api/upcoming-expenses/${exp3.data.upcoming_expense.id}/cancel`,
        { method: "POST", token }
      );
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelRes.data.upcoming_expense.status, "cancelled");

      // Safe-to-Spend reflects ONLY the paid 48,000 NGN expense (200,000 - 48,000 = 152,000)
      const txs = await apiRequest("/api/transactions/13", { token });
      assert.equal(txs.data.length, 2);
      assert.equal(calculateTotals(txs.data).balance, 152000);
    });

    it("enforces recurring anchor rules, pause/resume without backfill, future-only edits, single-occurrence cancel, skip, and end_date deactivation", async () => {
      const token = signToken(14, "nina@example.com");

      // Weekly rule rejects anchor_day
      const badWeekly = await apiRequest("/api/recurring-expenses", {
        method: "POST",
        token,
        body: {
          title: "Weekly Groceries",
          amount: 15000,
          frequency: "weekly",
          anchor_day: 5,
          next_due_date: "2026-01-05",
        },
      });
      assert.equal(badWeekly.status, 400);

      // Monthly rule ending 2026-03-31
      const createRule = await apiRequest("/api/recurring-expenses", {
        method: "POST",
        token,
        body: {
          title: "Apartment Rent",
          category: "Housing",
          amount: 50000,
          currency: "NGN",
          frequency: "monthly",
          anchor_day: 31,
          next_due_date: "2026-01-31",
          end_date: "2026-03-31",
        },
      });
      assert.equal(createRule.status, 201);
      const ruleId = createRule.data.rule.id;
      const janOccId = createRule.data.initial_occurrence.id;

      // Edit future rule amount to 55000 (does NOT overwrite already-materialized Jan occurrence)
      const updateRule = await apiRequest(`/api/recurring-expenses/${ruleId}`, {
        method: "PUT",
        token,
        body: { amount: 55000 },
      });
      assert.equal(updateRule.status, 200);
      assert.equal(updateRule.data.rule.amount, 55000);

      const janBeforePay = await apiRequest(`/api/upcoming-expenses/${janOccId}`, {
        token,
      });
      assert.equal(janBeforePay.data.upcoming_expense.amount, 50000);

      // Pause rule keeps Jan occurrence untouched ('pending')
      const pauseRes = await apiRequest(`/api/recurring-expenses/${ruleId}/pause`, {
        method: "POST",
        token,
      });
      assert.equal(pauseRes.status, 200);
      assert.equal(pauseRes.data.rule.is_active, false);
      const janWhilePaused = await apiRequest(`/api/upcoming-expenses/${janOccId}`, {
        token,
      });
      assert.equal(janWhilePaused.data.upcoming_expense.status, "pending");

      // Settling while paused fails cleanly (409 inactive_rule)
      const payPaused = await apiRequest(`/api/upcoming-expenses/${janOccId}/pay`, {
        method: "POST",
        token,
      });
      assert.equal(payPaused.status, 409);

      // Resume rule while reference_date = 2026-01-15 preserves Jan cycle idempotently (no duplicate)
      const resumeSame = await apiRequest(`/api/recurring-expenses/${ruleId}/resume`, {
        method: "POST",
        token,
        body: { reference_date: "2026-01-15" },
      });
      assert.equal(resumeSame.status, 200);
      assert.equal(resumeSame.data.rule.is_active, true);
      assert.equal(resumeSame.data.occurrence_created, false);

      // Pay Jan occurrence -> marks paid, creates 50000 tx, generates Feb 28 with updated 55000 amount!
      const payJan = await apiRequest(`/api/upcoming-expenses/${janOccId}/pay`, {
        method: "POST",
        token,
        body: { paid_at: "2026-01-31T10:00:00.000Z" },
      });
      assert.equal(payJan.status, 200);
      assert.equal(payJan.data.occurrence.status, "paid");
      assert.equal(payJan.data.transaction.amount, 50000);
      assert.equal(payJan.data.rule.next_due_date, "2026-02-28");
      assert.equal(payJan.data.next_occurrence.due_date, "2026-02-28");
      assert.equal(payJan.data.next_occurrence.amount, 55000);

      // Skip Feb occurrence -> no transaction, generates final Mar 31 occurrence
      const febOccId = payJan.data.next_occurrence.id;
      const skipFeb = await apiRequest(`/api/upcoming-expenses/${febOccId}/skip`, {
        method: "POST",
        token,
      });
      assert.equal(skipFeb.status, 200);
      assert.equal(skipFeb.data.occurrence.status, "skipped");
      assert.equal(skipFeb.data.transaction, null);
      assert.equal(skipFeb.data.next_occurrence.due_date, "2026-03-31");

      // Pay final Mar 31 occurrence reaching end_date -> deactivates rule, NO April occurrence generated
      const marOccId = skipFeb.data.next_occurrence.id;
      const payMar = await apiRequest(`/api/upcoming-expenses/${marOccId}/pay`, {
        method: "POST",
        token,
        body: { paid_at: "2026-03-31T12:00:00.000Z" },
      });
      assert.equal(payMar.status, 200);
      assert.equal(payMar.data.reached_end_date, true);
      assert.equal(payMar.data.next_occurrence, null);
      assert.equal(payMar.data.rule.is_active, false);
      assert.equal(payMar.data.rule.next_due_date, "2026-03-31");

      // Resume without backfill after missed cycles on a fresh rule
      const gapRuleRes = await apiRequest("/api/recurring-expenses", {
        method: "POST",
        token,
        body: {
          title: "Monthly Streaming",
          amount: 8000,
          frequency: "monthly",
          anchor_day: 10,
          next_due_date: "2026-01-10",
        },
      });
      const gapRuleId = gapRuleRes.data.rule.id;
      const firstGapOccId = gapRuleRes.data.initial_occurrence.id;

      // Cancel single occurrence without cancelling the rule
      const cancelSingle = await apiRequest(
        `/api/upcoming-expenses/${firstGapOccId}/cancel`,
        { method: "POST", token }
      );
      assert.equal(cancelSingle.status, 200);
      assert.equal(cancelSingle.data.upcoming_expense.status, "cancelled");

      await apiRequest(`/api/recurring-expenses/${gapRuleId}/pause`, {
        method: "POST",
        token,
      });

      // Resume on 2026-04-20 -> jumps straight to 2026-05-10 with ZERO Feb/Mar/Apr backfill rows!
      const resumeNoBackfill = await apiRequest(
        `/api/recurring-expenses/${gapRuleId}/resume`,
        {
          method: "POST",
          token,
          body: { reference_date: "2026-04-20" },
        }
      );
      assert.equal(resumeNoBackfill.status, 200);
      assert.equal(resumeNoBackfill.data.rule.is_active, true);
      assert.equal(resumeNoBackfill.data.rule.next_due_date, "2026-05-10");

      const gapDetail = await apiRequest(`/api/recurring-expenses/${gapRuleId}`, {
        token,
      });
      assert.deepEqual(
        gapDetail.data.occurrences.map((o: any) => [o.due_date, o.status]),
        [
          ["2026-01-10", "cancelled"],
          ["2026-05-10", "pending"],
        ]
      );
    });
  });

  describe("Audit Remediation HTTP API Suites (Decisions A/C/D, M1/M2, H4, L2)", () => {
    it("Decision D & M1: protects Stage-4-linked transactions on PUT/DELETE and prevents partial bulk deletes with 409", async () => {
      const token = signToken(30, "guard@example.com");

      // Unlinked manual transaction
      const manualRes = await apiRequest("/api/transactions", {
        method: "POST",
        token,
        body: {
          type: "income",
          amount: 150000,
          date: "2026-11-01",
          description: "Salary",
          category: "Salary",
        },
      });
      assert.equal(manualRes.status, 201);
      const manualTxId = manualRes.data.id;

      // 1. Linked contribution deposit transaction + linked reversal compensating transaction
      const goalRes = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: { name: "Reserve", target_amount: 100000, currency: "NGN" },
      });
      const goalId = goalRes.data.goal.id;

      const depRes = await apiRequest(`/api/savings-goals/${goalId}/contributions`, {
        method: "POST",
        token,
        body: {
          entry_type: "deposit",
          amount: 40000,
          occurred_on: "2026-11-02",
          record_transaction: true,
        },
      });
      assert.equal(depRes.status, 201);
      const linkedContribTxId = depRes.data.transaction.id;

      const revRes = await apiRequest(
        `/api/savings-goals/${goalId}/contributions/${depRes.data.contribution.id}/reverse`,
        {
          method: "POST",
          token,
          body: { occurred_on: "2026-11-03", note: "Refund" },
        }
      );
      assert.equal(revRes.status, 201);
      const compReversalTxId = revRes.data.compensating_transaction.id;
      assert.equal(revRes.data.compensating_transaction.type, "income");
      assert.equal(revRes.data.compensating_transaction.amount, 40000);

      // 2. Paid upcoming expense linked transaction
      const expRes = await apiRequest("/api/upcoming-expenses", {
        method: "POST",
        token,
        body: { title: "Fiber", amount: 15000, due_date: "2026-11-10" },
      });
      const payRes = await apiRequest(
        `/api/upcoming-expenses/${expRes.data.upcoming_expense.id}/pay`,
        {
          method: "POST",
          token,
          body: { paid_at: "2026-11-10T09:00:00.000Z" },
        }
      );
      assert.equal(payRes.status, 200);
      const upcomingTxId = payRes.data.transaction.id;

      // PUT /api/transactions/:id & DELETE /api/transactions/:id must return 409 for all 3 Stage-4-linked transactions
      for (const protectedTxId of [linkedContribTxId, compReversalTxId, upcomingTxId]) {
        const putBlocked = await apiRequest(`/api/transactions/${protectedTxId}`, {
          method: "PUT",
          token,
          body: {
            type: "income",
            amount: 1,
            date: "2026-11-05",
            description: "Tamper",
            category: "Other",
          },
        });
        assert.equal(putBlocked.status, 409);

        const delBlocked = await apiRequest(`/api/transactions/${protectedTxId}`, {
          method: "DELETE",
          token,
        });
        assert.equal(delBlocked.status, 409);
      }

      // Bulk DELETE /api/transactions/user/:userId must fail 409 with ZERO partial deletes (manualTxId still survives!)
      const bulkBlocked = await apiRequest("/api/transactions/user/30", {
        method: "DELETE",
        token,
      });
      assert.equal(bulkBlocked.status, 409);

      const allTxsAfter = await apiRequest("/api/transactions/30", { token });
      assert.equal(allTxsAfter.status, 200);
      assert.equal(allTxsAfter.data.length, 4);
      assert.ok(allTxsAfter.data.some((t: any) => t.id === manualTxId));
      // Safe-to-Spend reflects 150,000 - 40,000 + 40,000 - 15,000 = 135,000
      assert.equal(calculateTotals(allTxsAfter.data).balance, 135000);

      // Clean user with ONLY unlinked transactions can bulk delete cleanly
      const cleanToken = signToken(31, "clean@example.com");
      await apiRequest("/api/transactions", {
        method: "POST",
        token: cleanToken,
        body: {
          type: "expense",
          amount: 5000,
          date: "2026-11-01",
          description: "Coffee",
          category: "Food",
        },
      });
      const bulkClean = await apiRequest("/api/transactions/user/31", {
        method: "DELETE",
        token: cleanToken,
      });
      assert.equal(bulkClean.status, 200);
      const cleanAfter = await apiRequest("/api/transactions/31", { token: cleanToken });
      assert.equal(cleanAfter.data.length, 0);
    });

    it("Decision C & H4 & M2 & L2: enforces completed goal locks, int4/numeric bounds, strict paid_at, is_active ban, and end_date edit guard", async () => {
      const token = signToken(32, "bounds@example.com");

      // Completed goal blocks deposits with 422 goal_completed, reopening restores deposits
      const gRes = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: { name: "Emergency", target_amount: 50000, currency: "NGN" },
      });
      const goalId = gRes.data.goal.id;
      await apiRequest(`/api/savings-goals/${goalId}`, {
        method: "PUT",
        token,
        body: { status: "completed" },
      });
      const completedDep = await apiRequest(
        `/api/savings-goals/${goalId}/contributions`,
        {
          method: "POST",
          token,
          body: { entry_type: "deposit", amount: 5000 },
        }
      );
      assert.equal(completedDep.status, 422);
      assert.equal(completedDep.data.error_code, "goal_completed");

      await apiRequest(`/api/savings-goals/${goalId}`, {
        method: "PUT",
        token,
        body: { status: "active" },
      });
      const reopenedDep = await apiRequest(
        `/api/savings-goals/${goalId}/contributions`,
        {
          method: "POST",
          token,
          body: { entry_type: "deposit", amount: 5000, record_transaction: false },
        }
      );
      assert.equal(reopenedDep.status, 201);

      // Out-of-range INT4 route param returns 400
      const hugeIdRes = await apiRequest("/api/savings-goals/9999999999", { token });
      assert.equal(hugeIdRes.status, 400);

      // Oversized numeric / scientific notation returns 400
      const hugeGoalAmt = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: { name: "Huge", target_amount: 1e21, currency: "NGN" },
      });
      assert.equal(hugeGoalAmt.status, 400);

      const hugeFx = await apiRequest(`/api/savings-goals/${goalId}/contributions`, {
        method: "POST",
        token,
        body: {
          entry_type: "deposit",
          amount: 1000000000000,
          record_transaction: true,
        },
      });
      assert.equal(hugeFx.status, 400);

      // Invalid calendar paid_at rejected with 400
      const oneOff = await apiRequest("/api/upcoming-expenses", {
        method: "POST",
        token,
        body: { title: "Flight", amount: 20000, due_date: "2026-11-20" },
      });
      const badPaidAt = await apiRequest(
        `/api/upcoming-expenses/${oneOff.data.upcoming_expense.id}/pay`,
        {
          method: "POST",
          token,
          body: { paid_at: "2026-02-30T12:00:00Z" },
        }
      );
      assert.equal(badPaidAt.status, 400);

      // Recurring rule rejects is_active on PUT/PATCH and blocks occurrence due_date > end_date
      const ruleRes = await apiRequest("/api/recurring-expenses", {
        method: "POST",
        token,
        body: {
          title: "Subscription",
          amount: 4500,
          frequency: "monthly",
          anchor_day: 10,
          next_due_date: "2026-11-10",
          end_date: "2026-12-10",
        },
      });
      assert.equal(ruleRes.status, 201);
      const ruleId = ruleRes.data.rule.id;
      const occId = ruleRes.data.initial_occurrence.id;

      const badIsActiveEdit = await apiRequest(`/api/recurring-expenses/${ruleId}`, {
        method: "PUT",
        token,
        body: { is_active: false },
      });
      assert.equal(badIsActiveEdit.status, 400);

      const badOccDueDate = await apiRequest(`/api/upcoming-expenses/${occId}`, {
        method: "PUT",
        token,
        body: { due_date: "2027-01-10" },
      });
      assert.equal(badOccDueDate.status, 400);
    });

    it("Final corrective checkpoint: GET /api/transactions/:userId distinguishes earned_income, reversal_compensation, goal_withdrawal, and unclassified fallback without duplicating rows or altering Safe-to-Spend", async () => {
      const token = signToken(35, "reporting@example.com");

      const salaryRes = await apiRequest("/api/transactions", {
        method: "POST",
        token,
        body: {
          type: "income",
          amount: 120000,
          date: "2026-11-01",
          description: "Monthly Salary",
          category: "Salary",
        },
      });
      assert.equal(salaryRes.status, 201);

      const goalRes = await apiRequest("/api/savings-goals", {
        method: "POST",
        token,
        body: { name: "Emergency", category: "Salary", target_amount: 150000, currency: "NGN" },
      });
      const goalId = goalRes.data.goal.id;

      // Deposit 1 -> Reversed (creates income reversal_compensation)
      const depRes = await apiRequest(`/api/savings-goals/${goalId}/contributions`, {
        method: "POST",
        token,
        body: {
          entry_type: "deposit",
          amount: 30000,
          occurred_on: "2026-11-02",
          record_transaction: true,
        },
      });
      assert.equal(depRes.status, 201);

      const revRes = await apiRequest(
        `/api/savings-goals/${goalId}/contributions/${depRes.data.contribution.id}/reverse`,
        {
          method: "POST",
          token,
          body: { occurred_on: "2026-11-03", note: "Refund" },
        }
      );
      assert.equal(revRes.status, 201);
      assert.equal(revRes.data.compensating_transaction.is_reversal_compensation, true);
      assert.equal(revRes.data.compensating_transaction.income_classification, "reversal_compensation");

      // Deposit 2 + Linked Goal Withdrawal (creates income goal_withdrawal)
      const dep2Res = await apiRequest(`/api/savings-goals/${goalId}/contributions`, {
        method: "POST",
        token,
        body: {
          entry_type: "deposit",
          amount: 50000,
          occurred_on: "2026-11-04",
          record_transaction: true,
        },
      });
      assert.equal(dep2Res.status, 201);

      const wdRes = await apiRequest(`/api/savings-goals/${goalId}/contributions`, {
        method: "POST",
        token,
        body: {
          entry_type: "withdrawal",
          amount: 20000,
          occurred_on: "2026-11-05",
          record_transaction: true,
        },
      });
      assert.equal(wdRes.status, 201);
      assert.equal(wdRes.data.transaction.type, "income");
      assert.equal(wdRes.data.transaction.is_goal_withdrawal, true);
      assert.equal(wdRes.data.transaction.income_classification, "goal_withdrawal");

      const txListRes = await apiRequest("/api/transactions/35", { token });
      assert.equal(txListRes.status, 200);
      // 5 distinct transactions (no duplicate rows from dual LEFT JOIN)
      assert.equal(txListRes.data.length, 5);

      const salaryTx = txListRes.data.find((t: any) => t.id === salaryRes.data.id);
      const depositTx = txListRes.data.find((t: any) => t.id === depRes.data.transaction.id);
      const revCompTx = txListRes.data.find(
        (t: any) => t.id === revRes.data.compensating_transaction.id
      );
      const withdrawalTx = txListRes.data.find((t: any) => t.id === wdRes.data.transaction.id);

      assert.equal(salaryTx.is_reversal_compensation, false);
      assert.equal(salaryTx.is_goal_withdrawal, false);
      assert.equal(salaryTx.reversal_contribution_id, null);
      assert.equal(salaryTx.withdrawal_contribution_id, null);
      assert.equal(salaryTx.income_classification, "earned_income");

      assert.equal(depositTx.is_reversal_compensation, false);
      assert.equal(depositTx.is_goal_withdrawal, false);
      assert.equal(depositTx.income_classification, null);

      assert.equal(revCompTx.type, "income");
      assert.equal(revCompTx.is_reversal_compensation, true);
      assert.equal(revCompTx.is_goal_withdrawal, false);
      assert.equal(revCompTx.reversal_contribution_id, revRes.data.reversal.id);
      assert.equal(revCompTx.income_classification, "reversal_compensation");

      assert.equal(withdrawalTx.type, "income");
      assert.equal(withdrawalTx.is_reversal_compensation, false);
      assert.equal(withdrawalTx.is_goal_withdrawal, true);
      assert.equal(withdrawalTx.withdrawal_contribution_id, wdRes.data.contribution.id);
      assert.equal(withdrawalTx.withdrawal_goal_id, goalId);
      assert.equal(withdrawalTx.income_classification, "goal_withdrawal");

      // Safe-to-Spend still equals 90,000 (120k - 30k + 30k - 50k + 20k)
      assert.equal(calculateTotals(txListRes.data).balance, 90000);

      // Metadata-unavailable fallback: must NOT assert is_reversal_compensation: false or income_classification: "earned_income"
      setStage4MetadataProbeForTesting({ has_reversal_tx_col: false, has_linked_tx_col: false });
      try {
        const fallbackRes = await apiRequest("/api/transactions/35", { token });
        assert.equal(fallbackRes.status, 200);
        assert.equal(fallbackRes.data.length, 5);
        for (const row of fallbackRes.data) {
          assert.equal(row.is_reversal_compensation, null);
          assert.equal(row.is_goal_withdrawal, null);
          assert.equal(row.reversal_contribution_id, null);
          assert.equal(row.withdrawal_contribution_id, null);
          if (row.type === "income") {
            assert.equal(row.income_classification, "unclassified");
          } else {
            assert.equal(row.income_classification, null);
          }
        }
      } finally {
        setStage4MetadataProbeForTesting(null);
      }
    });

    it("Stage 4 readiness: enforces readiness for every non-mock pool regardless of DATABASE_URL, supports alternate PG pool configs, bypasses mock pools, respects ENABLE_STAGE4_ROUTES=false, coalesces concurrent checks, and retries after failures", async () => {
      const makeStatus = (ready: boolean): SchemaVerificationResult => ({
        schemaMigrationsExists: true,
        appliedMigrations: [],
        transactionsExists: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryColumn: {
          exists: true,
          dataType: "character varying",
          maxLength: 100,
          defaultValue: "'Uncategorized'::character varying",
        },
        transactionCounts: { total: 0, uncategorized: 0, nullCategory: 0 },
        usersActiveExists: true,
        notificationsExists: true,
        userLimitsExists: true,
        monthlyBudgetsTable: { exists: true, columns: [], constraints: [], indexes: [] },
        transactionsIndexes: [],
        readyForStage3B: true,
        stage4Tables: {
          savingsGoalsExists: ready,
          savingsGoalContributionsExists: ready,
          recurringExpenseRulesExists: ready,
          upcomingExpensesExists: ready,
        },
        transactionsOwnership: {
          userIdNotNull: ready,
          hasIdUserUnique: ready,
          hasIdUserTypeUnique: ready,
        },
        contributionsImmutabilityTriggerExists: ready,
        reversalTransactionLinksReady: ready,
        reversalTransactionLinks: {
          columnsExist: ready,
          hasUniqueReversalTxConstraint: ready,
          hasCompositeFkToTransactions: ready,
          fkOnDeleteRestrict: ready,
          hasConsistencyCheckConstraint: ready,
          hasReversalTxIndex: ready,
        },
        readyForStage4: ready,
      });

      const injectAuth = (req: any, _res: any, next: any) => {
        req.authUser = { userId: 40, email: "direct@example.com" };
        next();
      };

      const startDirectRouterServer = async (router: express.Router) => {
        const directApp = express();
        directApp.use(express.json());
        directApp.use("/api", router);
        let srv!: http.Server;
        await new Promise<void>((resolve) => {
          srv = http.createServer(directApp);
          srv.listen(0, "127.0.0.1", () => resolve());
        });
        const addr = srv.address() as AddressInfo;
        return {
          url: `http://127.0.0.1:${addr.port}`,
          close: () =>
            new Promise<void>((resolve, reject) =>
              srv.close((err) => (err ? reject(err) : resolve()))
            ),
        };
      };

      const makeFakeRealPool = (sqlLog: string[] = []): any => ({
        connect: async () => ({
          query: async (sql: string) => {
            sqlLog.push(sql);
            return { rows: [], rowCount: 0 };
          },
          release: () => {},
        }),
        query: async (sql: string) => {
          sqlLog.push(sql);
          return { rows: [], rowCount: 0 };
        },
      });

      const prevDatabaseUrl = process.env.DATABASE_URL;
      const prevEnableStage4 = process.env.ENABLE_STAGE4_ROUTES;

      try {
        // 1. Real pool WITH DATABASE_URL set enforces readiness without shouldEnforceReadiness override
        process.env.DATABASE_URL = "postgres://user:pass@localhost:5432/cadence";
        delete process.env.ENABLE_STAGE4_ROUTES;
        let checksWithUrl = 0;
        const srv1 = await startDirectRouterServer(
          createStage4Router(makeFakeRealPool(), injectAuth, {
            verifySchema: async () => {
              checksWithUrl += 1;
              return makeStatus(false);
            },
          })
        );
        try {
          const res1 = await fetch(`${srv1.url}/api/savings-goals`);
          assert.equal(res1.status, 503);
          assert.equal((await res1.json()).error_code, "stage4_schema_not_ready");
          assert.equal(checksWithUrl, 1);
        } finally {
          await srv1.close();
        }

        // 2. Real pool WITH DATABASE_URL UNSET still enforces readiness (no bypass!) & prevents missing-table queries
        delete process.env.DATABASE_URL;
        const executedQueries: string[] = [];
        let checksWithoutUrl = 0;
        const srv2 = await startDirectRouterServer(
          createStage4Router(makeFakeRealPool(executedQueries), injectAuth, {
            verifySchema: async () => {
              checksWithoutUrl += 1;
              return makeStatus(false);
            },
          })
        );
        try {
          const res2 = await fetch(`${srv2.url}/api/savings-goals`);
          assert.equal(res2.status, 503);
          assert.equal((await res2.json()).error_code, "stage4_schema_not_ready");
          assert.equal(checksWithoutUrl, 1);
          assert.equal(executedQueries.length, 0);
        } finally {
          await srv2.close();
        }

        // 3. Real pools configured via alternate PG env vars (PGHOST/PGDATABASE) or explicit new Pool({...}) options
        const altEnvPool = createPoolFromEnv({
          PGHOST: "127.0.0.1",
          PGDATABASE: "cadence_test",
          PGUSER: "postgres",
        });
        const explicitPgPool = new Pool({
          host: "127.0.0.1",
          database: "cadence_test",
          user: "postgres",
        });
        assert.equal(isMockDatabasePool(altEnvPool), false);
        assert.equal(isMockDatabasePool(explicitPgPool), false);

        for (const realPoolInstance of [altEnvPool, explicitPgPool]) {
          let altChecks = 0;
          const srvAlt = await startDirectRouterServer(
            createStage4Router(realPoolInstance as any, injectAuth, {
              verifySchema: async () => {
                altChecks += 1;
                return makeStatus(false);
              },
            })
          );
          try {
            const resAlt = await fetch(`${srvAlt.url}/api/upcoming-expenses`);
            assert.equal(resAlt.status, 503);
            assert.equal((await resAlt.json()).error_code, "stage4_schema_not_ready");
            assert.equal(altChecks, 1);
          } finally {
            await srvAlt.close();
          }
        }
        await altEnvPool.end();
        await explicitPgPool.end();

        // 4. Mock pool retains bypass
        assert.equal(isMockDatabasePool(pool), true);
        let mockChecks = 0;
        const srvMock = await startDirectRouterServer(
          createStage4Router(pool, injectAuth, {
            verifySchema: async () => {
              mockChecks += 1;
              return makeStatus(false);
            },
          })
        );
        try {
          const resMock = await fetch(`${srvMock.url}/api/savings-goals`);
          assert.equal(resMock.status, 200);
          assert.equal(mockChecks, 0);
        } finally {
          await srvMock.close();
        }

        // 5. ENABLE_STAGE4_ROUTES=false disables readiness check according to existing design
        process.env.ENABLE_STAGE4_ROUTES = "false";
        let disabledChecks = 0;
        const srvDisabled = await startDirectRouterServer(
          createStage4Router(makeFakeRealPool(), injectAuth, {
            verifySchema: async () => {
              disabledChecks += 1;
              return makeStatus(false);
            },
          })
        );
        try {
          const resDis = await fetch(`${srvDisabled.url}/api/savings-goals`);
          assert.equal(resDis.status, 200);
          assert.equal(disabledChecks, 0);
        } finally {
          await srvDisabled.close();
        }
        delete process.env.ENABLE_STAGE4_ROUTES;

        // 6, 7 & 8. Concurrent requests share ONE verification; failed/thrown verification clears in-flight promise and retries
        let mode: "throw" | "not_ready" | "ready" = "throw";
        let concurrentCalls = 0;
        const srvConc = await startDirectRouterServer(
          createStage4Router(makeFakeRealPool(), injectAuth, {
            verifySchema: async () => {
              concurrentCalls += 1;
              await new Promise((r) => setTimeout(r, 35));
              if (mode === "throw") {
                throw new Error("Transient catalog check failure");
              }
              return makeStatus(mode === "ready");
            },
          })
        );
        try {
          // Concurrent thrown failures share 1 verification call
          const failResponses = await Promise.all([
            fetch(`${srvConc.url}/api/savings-goals`),
            fetch(`${srvConc.url}/api/savings-goals`),
            fetch(`${srvConc.url}/api/savings-goals`),
          ]);
          for (const r of failResponses) {
            assert.equal(r.status, 503);
            assert.equal((await r.json()).error_code, "stage4_schema_not_ready");
          }
          assert.equal(concurrentCalls, 1);

          // In-flight promise cleared; concurrent not_ready checks share 1 retry call
          mode = "not_ready";
          const notReadyResponses = await Promise.all([
            fetch(`${srvConc.url}/api/savings-goals`),
            fetch(`${srvConc.url}/api/savings-goals`),
          ]);
          for (const r of notReadyResponses) {
            assert.equal(r.status, 503);
          }
          assert.equal(concurrentCalls, 2);

          // Concurrent recovery shares 1 call, caches verifiedReady = true
          mode = "ready";
          const readyResponses = await Promise.all([
            fetch(`${srvConc.url}/api/savings-goals`),
            fetch(`${srvConc.url}/api/savings-goals`),
          ]);
          for (const r of readyResponses) {
            assert.equal(r.status, 200);
          }
          assert.equal(concurrentCalls, 3);

          // Subsequent call hits cached readiness without calling verifySchema again
          const cachedRes = await fetch(`${srvConc.url}/api/savings-goals`);
          assert.equal(cachedRes.status, 200);
          assert.equal(concurrentCalls, 3);
        } finally {
          await srvConc.close();
        }
      } finally {
        if (prevDatabaseUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = prevDatabaseUrl;
        }
        if (prevEnableStage4 === undefined) {
          delete process.env.ENABLE_STAGE4_ROUTES;
        } else {
          process.env.ENABLE_STAGE4_ROUTES = prevEnableStage4;
        }
      }
    });

    it("HTTP Stage 4 read endpoints return 503 stage4_schema_not_ready when PostgreSQL throws 42P01 or 42703", async () => {
      const injectAuth = (req: any, _res: any, next: any) => {
        req.authUser = { userId: 41, email: "schema-err@example.com" };
        next();
      };

      for (const code of ["42P01", "42703"] as const) {
        const schemaBrokenPool: any = {
          query: async () => {
            const err: any = new Error(`Simulated schema error ${code}`);
            err.code = code;
            throw err;
          },
          connect: async () => ({
            query: async (sql: string) => {
              const upper = sql.trim().toUpperCase();
              if (upper === "BEGIN" || upper === "ROLLBACK") {
                return { rows: [], rowCount: 0 };
              }
              const err: any = new Error(`Simulated schema error ${code}`);
              err.code = code;
              throw err;
            },
            release: () => {},
          }),
        };

        const directApp = express();
        directApp.use(express.json());
        directApp.use(
          "/api",
          createStage4Router(schemaBrokenPool, injectAuth, {
            shouldEnforceReadiness: () => false,
          })
        );

        let srv!: http.Server;
        await new Promise<void>((resolve) => {
          srv = http.createServer(directApp);
          srv.listen(0, "127.0.0.1", () => resolve());
        });
        const addr = srv.address() as AddressInfo;
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        try {
          for (const path of [
            "/api/savings-goals",
            "/api/savings-goals/summary",
            "/api/savings-goals/1",
            "/api/upcoming-expenses",
            "/api/upcoming-expenses/commitments?month=2026-11",
            "/api/upcoming-expenses/1",
            "/api/recurring-expenses",
            "/api/recurring-expenses/1",
          ]) {
            const res = await fetch(`${baseUrl}${path}`);
            assert.equal(res.status, 503, `Expected 503 for ${path} on ${code}`);
            const body = await res.json();
            assert.equal(body.error_code, "stage4_schema_not_ready");
          }
        } finally {
          await new Promise<void>((resolve, reject) =>
            srv.close((err) => (err ? reject(err) : resolve()))
          );
        }
      }
    });
  });
});

