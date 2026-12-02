import { getUserLimit } from "../models/userLimit.js";
import {
  createNotification,
  getUserNotifications,
} from "../models/notification.js";
import { Transaction } from "../types/index.js";
import {
  calculateDailyTotals,
  calculateMonthlyTotals,
  parseTransactionDateKey,
  toLocalDateKey,
} from "../utils/financial.js";

export async function checkDailyLimit(
  user_id: number,
  transactions: Transaction[]
): Promise<void> {
  const userLimit = await getUserLimit(user_id);

  if (!userLimit || !userLimit.daily_limit_enabled || !userLimit.daily_limit) {
    return;
  }

  const now = new Date();
  const today = toLocalDateKey(now);
  const todayExpenses = calculateDailyTotals(transactions, now).expenses;
  const dailyLimit = Number(userLimit.daily_limit);

  console.log(
    `[LimitCheck] User ${user_id} - Today: ${today}, Expenses: ${todayExpenses}, Limit: ${dailyLimit}`
  );

  if (todayExpenses >= dailyLimit) {
    // Only create one notification per day
    const notifications = await getUserNotifications(user_id);
    const alreadyNotified = notifications.some(
      (n) =>
        n.message.includes("Daily spending limit alert") &&
        n.created_at &&
        parseTransactionDateKey(n.created_at) === today
    );
    if (!alreadyNotified) {
      const message = `⚠️ Daily spending limit alert! You've spent ${todayExpenses.toFixed(
        2
      )} today, which has reached or exceeded your daily limit of ${dailyLimit.toFixed(
        2
      )}.`;
      await createNotification(user_id, message);
      console.log(
        `[LimitCheck] Daily limit notification created for user ${user_id}`
      );
    } else {
      console.log(
        `[LimitCheck] Daily limit notification already exists for user ${user_id}`
      );
    }
  }
}

export async function checkMonthlyLimit(
  user_id: number,
  transactions: Transaction[]
): Promise<void> {
  const userLimit = await getUserLimit(user_id);

  if (
    !userLimit ||
    !userLimit.monthly_limit_enabled ||
    !userLimit.monthly_limit
  ) {
    return;
  }

  const now = new Date();
  const currentMonth = now.getMonth();
  const currentYear = now.getFullYear();
  const currentMonthKey = `${currentYear}-${String(currentMonth + 1).padStart(
    2,
    "0"
  )}`;
  const monthlyExpenses = calculateMonthlyTotals(transactions, now).expenses;
  const monthlyLimit = Number(userLimit.monthly_limit);

  console.log(
    `[LimitCheck] User ${user_id} - Month: ${
      currentMonth + 1
    }/${currentYear}, Expenses: ${monthlyExpenses}, Limit: ${monthlyLimit}`
  );

  if (monthlyExpenses >= monthlyLimit) {
    // Only create one notification per month
    const notifications = await getUserNotifications(user_id);
    const alreadyNotified = notifications.some((n) => {
      if (!n.message.includes("Monthly spending limit alert") || !n.created_at)
        return false;
      const notifKey = parseTransactionDateKey(n.created_at);
      return notifKey !== null && notifKey.slice(0, 7) === currentMonthKey;
    });
    if (!alreadyNotified) {
      const message = `⚠️ Monthly spending limit alert! You've spent ${monthlyExpenses.toFixed(
        2
      )} this month, which has reached or exceeded your monthly limit of ${monthlyLimit.toFixed(
        2
      )}.`;
      await createNotification(user_id, message);
      console.log(
        `[LimitCheck] Monthly limit notification created for user ${user_id}`
      );
    } else {
      console.log(
        `[LimitCheck] Monthly limit notification already exists for user ${user_id}`
      );
    }
  }
}

export async function checkLimits(
  user_id: number,
  transactions: Transaction[]
): Promise<void> {
  await Promise.all([
    checkDailyLimit(user_id, transactions),
    checkMonthlyLimit(user_id, transactions),
  ]);
}
