import {
  CreateMonthlyBudgetRequest,
  MonthlyBudget,
  Transaction,
  UpdateMonthlyBudgetRequest,
  User,
} from "../types/index.js";
import { getAuthHeaders } from "../utils/authHeaders.js";

const API_URL =
  (import.meta as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL ||
  "/api";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseErrorMessage(
  response: Response,
  fallbackMessage: string
): Promise<string> {
  try {
    const raw = await response.text();
    if (!raw || !raw.trim()) {
      return fallbackMessage;
    }
    try {
      const parsed = JSON.parse(raw) as { message?: unknown; error?: unknown };
      if (typeof parsed?.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      const trimmed = raw.trim();
      if (!trimmed.startsWith("<")) {
        return trimmed;
      }
    }
  } catch {
    // Ignore stream read failures and fall back to default error message
  }
  return fallbackMessage;
}

async function requestJson<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    fallbackError: string;
  }
): Promise<T> {
  const hasBody = options.body !== undefined;
  const response = await fetch(`${API_URL}${path}`, {
    method: options.method || "GET",
    headers: getAuthHeaders(hasBody),
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    const message = await parseErrorMessage(response, options.fallbackError);
    throw new ApiError(message, response.status);
  }

  const raw = await response.text();
  if (!raw || !raw.trim()) {
    throw new ApiError(options.fallbackError, response.status);
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ApiError("Invalid JSON response from server", response.status);
  }
}

export const api = {
  // Transaction endpoints
  async getTransactions(userId: number): Promise<Transaction[]> {
    const response = await fetch(`${API_URL}/transactions/${userId}`, {
      headers: getAuthHeaders(false),
    });
    if (!response.ok) {
      throw new Error("Failed to fetch transactions");
    }
    return response.json();
  },

  async createTransaction(
    transaction: Omit<Transaction, "id" | "created_at" | "updated_at">
  ): Promise<Transaction> {
    const response = await fetch(`${API_URL}/transactions`, {
      method: "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(transaction),
    });
    if (!response.ok) {
      throw new Error("Failed to create transaction");
    }
    return response.json();
  },

  // Monthly Spending Plan (Budget) endpoints
  async getMonthlyBudgets(monthKey: string): Promise<MonthlyBudget[]> {
    const data = await requestJson<{ budgets: MonthlyBudget[] }>(
      `/budgets?month=${encodeURIComponent(monthKey)}`,
      {
        method: "GET",
        fallbackError: "Failed to fetch monthly budgets",
      }
    );
    return Array.isArray(data?.budgets) ? data.budgets : [];
  },

  async createMonthlyBudget(
    payload: CreateMonthlyBudgetRequest
  ): Promise<MonthlyBudget> {
    const data = await requestJson<{ budget: MonthlyBudget }>("/budgets", {
      method: "POST",
      body: payload,
      fallbackError: "Failed to create monthly budget",
    });
    if (!data?.budget) {
      throw new ApiError("Invalid budget response from server", 500);
    }
    return data.budget;
  },

  async updateMonthlyBudget(
    budgetId: number,
    payload: UpdateMonthlyBudgetRequest
  ): Promise<MonthlyBudget> {
    const data = await requestJson<{ budget: MonthlyBudget }>(
      `/budgets/${encodeURIComponent(String(budgetId))}`,
      {
        method: "PUT",
        body: payload,
        fallbackError: "Failed to update monthly budget",
      }
    );
    if (!data?.budget) {
      throw new ApiError("Invalid budget response from server", 500);
    }
    return data.budget;
  },

  async deleteMonthlyBudget(budgetId: number): Promise<{ message: string }> {
    const data = await requestJson<{ message?: string }>(
      `/budgets/${encodeURIComponent(String(budgetId))}`,
      {
        method: "DELETE",
        fallbackError: "Failed to delete monthly budget",
      }
    );
    return {
      message: data?.message || "Monthly budget deleted successfully",
    };
  },

  // User endpoints
  async createUser(
    user: Omit<User, "id" | "created_at" | "updated_at">
  ): Promise<User> {
    const response = await fetch(`${API_URL}/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(user),
    });
    if (!response.ok) {
      throw new Error("Failed to create user");
    }
    return response.json();
  },

  async login(email: string, password: string): Promise<User> {
    const response = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password }),
    });
    if (!response.ok) {
      throw new Error("Invalid email or password");
    }
    return response.json();
  },
};
