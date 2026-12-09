import test from "node:test";
import assert from "node:assert/strict";
import {
  formatRecurrenceFrequencyLabel,
  formatRecurringRuleStatusLabel,
  filterAndSortRecurringRules,
  validateRecurringRuleFormInput,
  RecurringRuleFormDraft,
} from "../components/stage4/stage4UiUtils.js";
import { RecurringExpenseRule } from "../types/index.js";

test("formatRecurrenceFrequencyLabel formats frequencies correctly", () => {
  assert.equal(formatRecurrenceFrequencyLabel("monthly", 1), "Monthly");
  assert.equal(formatRecurrenceFrequencyLabel("monthly", 3), "Every 3 months");
  assert.equal(formatRecurrenceFrequencyLabel("weekly", 1), "Weekly");
  assert.equal(formatRecurrenceFrequencyLabel("biweekly", 1), "Bi-weekly");
  assert.equal(formatRecurrenceFrequencyLabel("yearly", 1), "Yearly");
  assert.equal(formatRecurrenceFrequencyLabel("unknown", 1), "unknown");
});

test("formatRecurringRuleStatusLabel handles active and paused rules", () => {
  const activeRule: RecurringExpenseRule = {
    id: 1,
    user_id: 1,
    title: "Test",
    category: "Subscriptions",
    amount: 1000,
    currency: "NGN",
    frequency: "monthly",
    interval_count: 1,
    anchor_day: null,
    next_due_date: "2026-12-31",
    end_date: null,
    is_active: true,
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };

  assert.equal(formatRecurringRuleStatusLabel(activeRule), "Active");

  const pausedRule = { ...activeRule, is_active: false };
  assert.equal(formatRecurringRuleStatusLabel(pausedRule), "Paused");

  const endedRule = {
    ...activeRule,
    is_active: true,
    end_date: "2020-01-01",
  };
  assert.equal(formatRecurringRuleStatusLabel(endedRule), "Ended");
});

test("filterAndSortRecurringRules filters by status and query and sorts correctly", () => {
  const rules: RecurringExpenseRule[] = [
    {
      id: 1,
      user_id: 1,
      title: "Spotify",
      category: "Subscriptions",
      amount: 2500,
      currency: "NGN",
      frequency: "monthly",
      interval_count: 1,
      anchor_day: null,
      next_due_date: "2026-12-15",
      end_date: null,
      is_active: true,
      notes: null,
      created_at: "",
      updated_at: "",
    },
    {
      id: 2,
      user_id: 1,
      title: "Gym Membership",
      category: "Health",
      amount: 15000,
      currency: "NGN",
      frequency: "monthly",
      interval_count: 1,
      anchor_day: null,
      next_due_date: "2026-12-01",
      end_date: null,
      is_active: false,
      notes: null,
      created_at: "",
      updated_at: "",
    },
    {
      id: 3,
      user_id: 1,
      title: "Netflix",
      category: "Subscriptions",
      amount: 4000,
      currency: "NGN",
      frequency: "monthly",
      interval_count: 1,
      anchor_day: null,
      next_due_date: "2026-12-10",
      end_date: null,
      is_active: true,
      notes: null,
      created_at: "",
      updated_at: "",
    },
  ];

  const activeOnly = filterAndSortRecurringRules(rules, "active");
  assert.equal(activeOnly.length, 2);
  assert.equal(activeOnly[0].id, 3); // 2026-12-10 comes before 2026-12-15

  const pausedOnly = filterAndSortRecurringRules(rules, "paused");
  assert.equal(pausedOnly.length, 1);
  assert.equal(pausedOnly[0].id, 2);

  const searched = filterAndSortRecurringRules(rules, "all", "spotify");
  assert.equal(searched.length, 1);
  assert.equal(searched[0].title, "Spotify");
});

test("validateRecurringRuleFormInput validates valid and invalid drafts", () => {
  const validDraft: RecurringRuleFormDraft = {
    title: "Internet Bill",
    category: "Subscriptions",
    amount: "25000",
    currency: "NGN",
    frequency: "monthly",
    intervalCount: "1",
    anchorDay: "15",
    nextDueDate: "2026-12-25",
    endDate: "",
    notes: "Fiber connection",
    createInitialOccurrence: true,
  };

  const res1 = validateRecurringRuleFormInput(validDraft, { mode: "create" });
  assert.equal(res1.valid, true);
  assert.ok(res1.createPayload);
  assert.equal(res1.createPayload.title, "Internet Bill");
  assert.equal(res1.createPayload.amount, 25000);

  const invalidDraft: RecurringRuleFormDraft = {
    ...validDraft,
    title: "",
    amount: "-50",
    nextDueDate: "invalid-date",
  };

  const res2 = validateRecurringRuleFormInput(invalidDraft, { mode: "create" });
  assert.equal(res2.valid, false);
  assert.ok(res2.errors.title);
  assert.ok(res2.errors.amount);
  assert.ok(res2.errors.nextDueDate);
});
