import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  ReactNode,
} from "react";
import { Transaction } from "../types/index.js";
import { useAuth } from "./AuthContext.js";
import {
  calculateTotals,
  calculateDailyTotals,
  calculateMonthlyTotals,
  convertWithRate,
  FinancialTotals,
} from "../utils/financial.js";
import { getAuthHeaders } from "../utils/authHeaders.js";

/**
 * Read-only synchronous lookup over cached exchange rates.
 * - Returns 1 for valid identical currencies.
 * - Returns a positive finite cached rate when available.
 * - Returns null when missing, invalid, or non-positive (never assumes 1).
 */
export function lookupCachedExchangeRate(
  ratesByBase: Readonly<Record<string, Readonly<Record<string, number>> | undefined>>,
  fromCurrency: string,
  toCurrency: string
): number | null {
  if (typeof fromCurrency !== "string" || typeof toCurrency !== "string") {
    return null;
  }
  const from = fromCurrency.trim().toUpperCase();
  const to = toCurrency.trim().toUpperCase();
  if (!from || !to) {
    return null;
  }
  if (from === to) {
    return 1;
  }
  const rate = ratesByBase[from]?.[to];
  if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
    return rate;
  }
  return null;
}

interface TransactionContextType {
  transactions: Transaction[];
  loading: boolean;
  error: string | null;
  addTransaction: (
    transaction: Omit<Transaction, "id" | "created_at" | "updated_at">
  ) => Promise<void>;
  updateTransaction: (
    id: string,
    updates: Partial<
      Omit<Transaction, "id" | "created_at" | "updated_at" | "user_id">
    >
  ) => Promise<void>;
  deleteTransaction: (id: string) => Promise<void>;
  refreshTransactions: () => Promise<void>;
  fetchTransactions: (userId: string) => Promise<void>;
  totals: FinancialTotals;
  dailyTotals: FinancialTotals;
  monthlyTotals: FinancialTotals;
  currency: string;
  setCurrency: (currency: string) => void;
  exchangeRate: number;
  ratesVersion: number;
  getExchangeRate: (fromCurrency: string, toCurrency: string) => number | null;
  ensureExchangeRates: (baseCurrencies: ReadonlyArray<string>) => Promise<void>;
  convertAmount: (
    amount: number,
    fromCurrency: string,
    toCurrency: string
  ) => Promise<number>;
}

const TransactionContext = createContext<TransactionContextType | undefined>(
  undefined
);

export const TransactionProvider = ({ children }: { children: ReactNode }) => {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currency, setCurrency] = useState("NGN"); // Default to Naira
  const [exchangeRate, setExchangeRate] = useState(1);
  const [ratesVersion, setRatesVersion] = useState(0);
  const { user } = useAuth();

  // Cache exchange rates per base currency to avoid repeated external network requests
  const ratesCacheRef = useRef<Record<string, Record<string, number>>>({});
  const inFlightRateFetchRef = useRef<
    Record<string, Promise<Record<string, number> | null>>
  >({});

  const API_BASE =
    (import.meta as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL ||
    "/api";

  const getExchangeRatesForBase = useCallback(
    async (baseCurrency: string): Promise<Record<string, number> | null> => {
      const normalizedBase = baseCurrency.trim().toUpperCase();
      if (!normalizedBase) {
        return null;
      }

      if (ratesCacheRef.current[normalizedBase]) {
        return ratesCacheRef.current[normalizedBase];
      }

      if (normalizedBase in inFlightRateFetchRef.current) {
        return inFlightRateFetchRef.current[normalizedBase];
      }

      const fetchPromise = (async () => {
        try {
          const response = await fetch(
            `https://api.exchangerate-api.com/v4/latest/${normalizedBase}`
          );
          if (!response.ok) return null;
          const data = await response.json();
          if (data && data.rates && typeof data.rates === "object") {
            ratesCacheRef.current[normalizedBase] = data.rates;
            setRatesVersion((prev) => prev + 1);
            return data.rates as Record<string, number>;
          }
          return null;
        } catch (err) {
          console.error("Error fetching currency rates:", err);
          return null;
        } finally {
          delete inFlightRateFetchRef.current[normalizedBase];
        }
      })();

      inFlightRateFetchRef.current[normalizedBase] = fetchPromise;
      return fetchPromise;
    },
    []
  );

  const getExchangeRate = useCallback(
    (fromCurrency: string, toCurrency: string): number | null => {
      void ratesVersion;
      return lookupCachedExchangeRate(
        ratesCacheRef.current,
        fromCurrency,
        toCurrency
      );
    },
    [ratesVersion]
  );

  const ensureExchangeRates = useCallback(
    async (baseCurrencies: ReadonlyArray<string>): Promise<void> => {
      const uniqueBases = Array.from(
        new Set(
          baseCurrencies
            .filter((c): c is string => typeof c === "string")
            .map((c) => c.trim().toUpperCase())
            .filter(Boolean)
        )
      );
      await Promise.all(
        uniqueBases.map((base) => getExchangeRatesForBase(base))
      );
    },
    [getExchangeRatesForBase]
  );

  const convertAmount = useCallback(
    async (amount: number, fromCurrency: string, toCurrency: string) => {
      if (fromCurrency === toCurrency) {
        return Number(amount) || 0;
      }
      const rates = await getExchangeRatesForBase(fromCurrency);
      const rate = rates?.[toCurrency];
      if (!rate || !Number.isFinite(rate)) {
        return Number(amount) || 0;
      }
      return convertWithRate(amount, rate);
    },
    [getExchangeRatesForBase]
  );

  useEffect(() => {
    let active = true;
    if (currency === "NGN") {
      setExchangeRate(1);
      return;
    }
    getExchangeRatesForBase("NGN").then((rates) => {
      if (!active) return;
      const rate = rates?.[currency];
      setExchangeRate(rate && Number.isFinite(rate) ? rate : 1);
    });
    return () => {
      active = false;
    };
  }, [currency, getExchangeRatesForBase]);

  const fetchTransactions = useCallback(
    async (userId: string) => {
      try {
        setLoading(true);
        const response = await fetch(`${API_BASE}/transactions/${userId}`, {
          headers: getAuthHeaders(false),
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.message || "Failed to fetch transactions");
        }

        const data = await response.json();
        setTransactions(data);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "An error occurred");
        setTransactions([]);
      } finally {
        setLoading(false);
      }
    },
    [API_BASE]
  );

  useEffect(() => {
    if (user?.id) {
      fetchTransactions(user.id);
    } else {
      setTransactions([]);
      setLoading(false);
    }
  }, [user?.id, fetchTransactions]);

  const refreshTransactions = useCallback(async () => {
    if (user?.id) {
      await fetchTransactions(user.id);
    }
  }, [user?.id, fetchTransactions]);

  const addTransaction = useCallback(
    async (
      transaction: Omit<Transaction, "id" | "created_at" | "updated_at">
    ) => {
      if (!user?.id) {
        throw new Error("User must be logged in to add transactions");
      }

      try {
        const response = await fetch(`${API_BASE}/transactions`, {
          method: "POST",
          headers: getAuthHeaders(true),
          body: JSON.stringify({
            ...transaction,
            user_id: user.id,
          }),
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.message || "Failed to add transaction");
        }

        const newTransaction = await response.json();
        setTransactions((prev) => [...prev, newTransaction]);
        setError(null);

        // Refresh transactions to get updated totals for limit checking
        await refreshTransactions();
      } catch (err) {
        setError(err instanceof Error ? err.message : "An error occurred");
        throw err;
      }
    },
    [API_BASE, user?.id, refreshTransactions]
  );

  const updateTransaction = useCallback(
    async (
      id: string,
      updates: Partial<
        Omit<Transaction, "id" | "created_at" | "updated_at" | "user_id">
      >
    ) => {
      try {
        const response = await fetch(`${API_BASE}/transactions/${id}`, {
          method: "PUT",
          headers: getAuthHeaders(true),
          body: JSON.stringify(updates),
        });
        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.message || "Failed to update transaction");
        }
        const updated = await response.json();
        setTransactions((prev) =>
          prev.map((tx) => (tx.id === id ? { ...tx, ...updated } : tx))
        );
        setError(null);
        await refreshTransactions();
      } catch (err) {
        setError(err instanceof Error ? err.message : "An error occurred");
        throw err;
      }
    },
    [API_BASE, refreshTransactions]
  );

  const deleteTransaction = useCallback(
    async (id: string) => {
      try {
        const response = await fetch(`${API_BASE}/transactions/${id}`, {
          method: "DELETE",
          headers: getAuthHeaders(false),
        });
        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.message || "Failed to delete transaction");
        }
        setTransactions((prev) => prev.filter((tx) => tx.id !== id));
        setError(null);
        await refreshTransactions();
      } catch (err) {
        setError(err instanceof Error ? err.message : "An error occurred");
        throw err;
      }
    },
    [API_BASE, refreshTransactions]
  );

  const totals = useMemo(() => calculateTotals(transactions), [transactions]);
  const dailyTotals = useMemo(
    () => calculateDailyTotals(transactions),
    [transactions]
  );
  const monthlyTotals = useMemo(
    () => calculateMonthlyTotals(transactions),
    [transactions]
  );

  return (
    <TransactionContext.Provider
      value={{
        transactions,
        loading,
        error,
        addTransaction,
        updateTransaction,
        deleteTransaction,
        refreshTransactions,
        fetchTransactions,
        totals,
        dailyTotals,
        monthlyTotals,
        currency,
        setCurrency,
        exchangeRate,
        ratesVersion,
        getExchangeRate,
        ensureExchangeRates,
        convertAmount,
      }}
    >
      {children}
    </TransactionContext.Provider>
  );
};

export const useTransactions = () => {
  const context = useContext(TransactionContext);
  if (context === undefined) {
    throw new Error(
      "useTransactions must be used within a TransactionProvider"
    );
  }
  return context;
};
