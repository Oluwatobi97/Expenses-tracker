import { Transaction } from "../types/index.js";
import { calculateTotalsForMonthKey } from "./financial.js";

export function getMonthlyTransactions(
  transactions: Transaction[],
  month: string
) {
  const { income, expenses, savings } = calculateTotalsForMonthKey(
    transactions,
    month
  );
  return { income, expenses, savings };
}
