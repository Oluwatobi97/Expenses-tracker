import { Pool } from "pg";
import bcrypt from "bcryptjs";
import dotenv from "dotenv";
import path from "path";
import {
  MockStage4Store,
  createEmptyStage4MockStore,
  isTransactionReferencedByStage4Mock,
  resetStage4MockStore,
  runStage4MockQuery,
} from "../db/stage4MockQuery.js";
import { MAX_NUMERIC_14_2 } from "../utils/fxConversion.js";

// Load environment variables from the root directory
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

interface MockUser {
  id: number;
  name: string;
  email: string;
  password: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

interface MockTransaction {
  id: number;
  user_id: number;
  type: string;
  category: string;
  amount: number;
  date: string;
  description: string;
  created_at: string;
  updated_at: string;
}

interface MockMonthlyBudget {
  id: number;
  user_id: number;
  month_key: string;
  category: string;
  planned_amount: number;
  currency: string;
  created_at: string;
  updated_at: string;
}

interface MockNotification {
  id: number;
  user_id: number;
  message: string;
  reply: string | null;
  created_at: string;
  replied_at: string | null;
  read: boolean;
}

interface MockUserLimit {
  id: number;
  user_id: number;
  daily_limit: number | null;
  monthly_limit: number | null;
  daily_limit_enabled: boolean;
  monthly_limit_enabled: boolean;
  created_at: string;
  updated_at: string;
}

interface MockStoreState {
  users: MockUser[];
  transactions: MockTransaction[];
  notifications: MockNotification[];
  userLimits: MockUserLimit[];
  monthlyCategoryBudgets: MockMonthlyBudget[];
  seq: {
    users: number;
    transactions: number;
    notifications: number;
    userLimits: number;
    monthlyCategoryBudgets: number;
  };
  stage4: MockStage4Store;
}

// In-memory store used when DATABASE_URL is not configured or unavailable
const nowIso = () => new Date().toISOString();
const adminPasswordHash = bcrypt.hashSync("Siyanbola2468@@", 10);

function createInitialMockStoreState(): MockStoreState {
  return {
    users: [
      {
        id: 1,
        name: "Admin",
        email: "victortobi2000@gmail.com",
        password: adminPasswordHash,
        active: true,
        created_at: nowIso(),
        updated_at: nowIso(),
      },
    ],
    transactions: [],
    notifications: [],
    userLimits: [],
    monthlyCategoryBudgets: [],
    seq: {
      users: 2,
      transactions: 1,
      notifications: 1,
      userLimits: 1,
      monthlyCategoryBudgets: 1,
    },
    stage4: createEmptyStage4MockStore(),
  };
}

let mockStore: MockStoreState = createInitialMockStoreState();
let mockQueryFailureHook: ((sql: string, params: any[]) => Error | null) | null = null;

const MOCK_POOL_INSTANCES = new WeakSet<object>();

export function isMockDatabasePool(dbPool: unknown): boolean {
  return Boolean(
    dbPool && typeof dbPool === "object" && MOCK_POOL_INSTANCES.has(dbPool)
  );
}

export function setMockQueryFailureHookForTesting(
  hook: ((sql: string, params: any[]) => Error | null) | null
): void {
  mockQueryFailureHook = hook;
}

export function resetMockStoreForTesting(): void {
  mockStore = createInitialMockStoreState();
  mockQueryFailureHook = null;
  resetStage4MockStore(mockStore.stage4);
}

function makePgError(message: string, code: string, constraint?: string): Error {
  const err: any = new Error(message);
  err.code = code;
  if (constraint) err.constraint = constraint;
  return err;
}

function runMockQueryAgainstState(
  state: MockStoreState,
  sql: string,
  params: any[] = []
): { rows: any[]; rowCount: number } {
  const q = sql.replace(/\s+/g, " ").trim();
  const upper = q.toUpperCase();

  if (mockQueryFailureHook) {
    const injected = mockQueryFailureHook(q, params);
    if (injected) {
      throw injected;
    }
  }

  // Connection health check
  if (upper.startsWith("SELECT NOW()")) {
    const ts = nowIso();
    return { rows: [{ now: ts, current_time: ts }], rowCount: 1 };
  }

  // USERS
  if (upper.includes("SELECT * FROM USERS WHERE EMAIL = $1")) {
    const email = String(params[0] ?? "").toLowerCase();
    const rows = state.users
      .filter((u) => u.email.toLowerCase() === email)
      .map((u) => ({ ...u }));
    return { rows, rowCount: rows.length };
  }

  if (upper.includes("SELECT * FROM USERS WHERE NAME = $1 OR EMAIL = $2")) {
    const name = String(params[0] ?? "").toLowerCase();
    const email = String(params[1] ?? "").toLowerCase();
    const rows = state.users
      .filter(
        (u) => u.name.toLowerCase() === name || u.email.toLowerCase() === email
      )
      .map((u) => ({ ...u }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("INSERT INTO USERS")) {
    const [name, email, password] = params;
    const newUser: MockUser = {
      id: state.seq.users++,
      name: String(name),
      email: String(email),
      password: String(password),
      active: true,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    state.users.push(newUser);
    return {
      rows: [{ id: newUser.id, name: newUser.name, email: newUser.email }],
      rowCount: 1,
    };
  }

  if (upper.includes("FROM USERS U") && upper.includes("LEFT JOIN TRANSACTIONS T")) {
    const rows = [...state.users]
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      )
      .map((u) => {
        const txCount = state.transactions.filter((t) => t.user_id === u.id).length;
        return {
          id: u.id,
          name: u.name,
          email: u.email,
          active: u.active,
          created_at: u.created_at,
          transaction_count: String(txCount),
          has_subscription: txCount > 10,
        };
      });
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("UPDATE USERS SET ACTIVE = $1 WHERE ID = $2")) {
    const active = Boolean(params[0]);
    const userId = Number(params[1]);
    const user = state.users.find((u) => u.id === userId);
    if (!user) return { rows: [], rowCount: 0 };
    user.active = active;
    user.updated_at = nowIso();
    return { rows: [{ ...user }], rowCount: 1 };
  }

  if (upper.includes("SELECT ID, EMAIL, ACTIVE FROM USERS WHERE ID = $1")) {
    const userId = Number(params[0]);
    const user = state.users.find((u) => u.id === userId);
    if (!user) return { rows: [], rowCount: 0 };
    return {
      rows: [{ id: user.id, email: user.email, active: user.active }],
      rowCount: 1,
    };
  }

  // TRANSACTIONS
  if (upper.includes("SELECT * FROM TRANSACTIONS WHERE USER_ID = $1")) {
    const userId = Number(params[0]);
    const rows = state.transactions
      .filter((t) => t.user_id === userId)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .map((t) => ({ ...t, category: t.category || "Uncategorized" }));
    return { rows, rowCount: rows.length };
  }

  if (upper.includes("SELECT ID FROM TRANSACTIONS WHERE USER_ID = $1")) {
    const userId = Number(params[0]);
    const rows = state.transactions
      .filter((t) => t.user_id === userId)
      .map((t) => ({ id: t.id }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("INSERT INTO TRANSACTIONS")) {
    const [user_id, type, amount, date, description, category] = params;
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount)) {
      throw makePgError("amount is invalid", "22P02");
    }
    if (numAmount > MAX_NUMERIC_14_2) {
      throw makePgError("amount exceeds numeric limit", "22003");
    }
    const tx: MockTransaction = {
      id: state.seq.transactions++,
      user_id: Number(user_id),
      type: String(type),
      category:
        typeof category === "string" && category.trim().length > 0
          ? category.trim()
          : "Uncategorized",
      amount: numAmount,
      date: date ? String(date) : nowIso(),
      description: String(description ?? ""),
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    state.transactions.push(tx);
    return { rows: [{ ...tx }], rowCount: 1 };
  }

  if (upper.includes("SELECT * FROM TRANSACTIONS WHERE ID = $1")) {
    const id = Number(params[0]);
    const rows = state.transactions
      .filter((t) => t.id === id)
      .map((t) => ({ ...t, category: t.category || "Uncategorized" }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("UPDATE TRANSACTIONS SET")) {
    if (upper.includes("CATEGORY = $5")) {
      const [type, amount, date, description, category, id] = params;
      const tx = state.transactions.find((t) => t.id === Number(id));
      if (!tx) return { rows: [], rowCount: 0 };
      const numAmount = Number(amount);
      if (numAmount > MAX_NUMERIC_14_2) {
        throw makePgError("amount exceeds numeric limit", "22003");
      }
      const nextType = String(type);
      const ref = isTransactionReferencedByStage4Mock(tx.id, state.stage4);
      if (ref && nextType !== tx.type) {
        throw makePgError(
          "Cannot mutate type of a transaction referenced by Stage 4",
          "23503",
          ref.source === "savings_goal_contribution"
            ? "fk_goal_contrib_tx_owner_type"
            : "fk_upcoming_tx_owner_type"
        );
      }
      tx.type = nextType;
      tx.amount = numAmount;
      tx.date = date ? String(date) : tx.date;
      tx.description = String(description ?? "");
      tx.category =
        typeof category === "string" && category.trim().length > 0
          ? category.trim()
          : tx.category || "Uncategorized";
      tx.updated_at = nowIso();
      return { rows: [{ ...tx }], rowCount: 1 };
    }
    const [type, amount, date, description, id] = params;
    const tx = state.transactions.find((t) => t.id === Number(id));
    if (!tx) return { rows: [], rowCount: 0 };
    const nextType = String(type);
    const ref = isTransactionReferencedByStage4Mock(tx.id, state.stage4);
    if (ref && nextType !== tx.type) {
      throw makePgError(
        "Cannot mutate type of a transaction referenced by Stage 4",
        "23503"
      );
    }
    tx.type = nextType;
    tx.amount = Number(amount);
    tx.date = date ? String(date) : tx.date;
    tx.description = String(description ?? "");
    tx.updated_at = nowIso();
    return { rows: [{ ...tx }], rowCount: 1 };
  }

  if (upper.startsWith("DELETE FROM TRANSACTIONS WHERE ID = $1")) {
    const id = Number(params[0]);
    const idx = state.transactions.findIndex((t) => t.id === id);
    if (idx === -1) return { rows: [], rowCount: 0 };
    const ref = isTransactionReferencedByStage4Mock(id, state.stage4);
    if (ref) {
      throw makePgError(
        "Transaction is referenced by Stage 4 record (ON DELETE RESTRICT)",
        "23503",
        ref.source === "savings_goal_contribution"
          ? "fk_goal_contrib_tx_owner_type"
          : "fk_upcoming_tx_owner_type"
      );
    }
    const [removed] = state.transactions.splice(idx, 1);
    return { rows: [{ ...removed }], rowCount: 1 };
  }

  if (upper.startsWith("DELETE FROM TRANSACTIONS WHERE USER_ID = $1")) {
    const userId = Number(params[0]);
    const userTxIds = state.transactions
      .filter((t) => t.user_id === userId)
      .map((t) => t.id);
    for (const txId of userTxIds) {
      const ref = isTransactionReferencedByStage4Mock(txId, state.stage4);
      if (ref) {
        throw makePgError(
          "One or more user transactions are referenced by Stage 4 records (ON DELETE RESTRICT)",
          "23503",
          ref.source === "savings_goal_contribution"
            ? "fk_goal_contrib_tx_owner_type"
            : "fk_upcoming_tx_owner_type"
        );
      }
    }
    const before = state.transactions.length;
    state.transactions = state.transactions.filter((t) => t.user_id !== userId);
    return { rows: [], rowCount: before - state.transactions.length };
  }

  // NOTIFICATIONS
  if (upper.startsWith("INSERT INTO NOTIFICATIONS")) {
    const [user_id, message] = params;
    const notif: MockNotification = {
      id: state.seq.notifications++,
      user_id: Number(user_id),
      message: String(message),
      reply: null,
      created_at: nowIso(),
      replied_at: null,
      read: false,
    };
    state.notifications.push(notif);
    return { rows: [{ ...notif }], rowCount: 1 };
  }

  if (upper.includes("SELECT * FROM NOTIFICATIONS WHERE USER_ID = $1")) {
    const userId = Number(params[0]);
    const rows = state.notifications
      .filter((n) => n.user_id === userId)
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      )
      .map((n) => ({ ...n }));
    return { rows, rowCount: rows.length };
  }

  if (upper.includes("SELECT * FROM NOTIFICATIONS WHERE ID = $1")) {
    const id = Number(params[0]);
    const rows = state.notifications
      .filter((n) => n.id === id)
      .map((n) => ({ ...n }));
    return { rows, rowCount: rows.length };
  }

  if (upper.includes("SELECT * FROM NOTIFICATIONS")) {
    const rows = [...state.notifications]
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      )
      .map((n) => ({ ...n }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("UPDATE NOTIFICATIONS SET REPLY = $1")) {
    const [reply, id] = params;
    const notif = state.notifications.find((n) => n.id === Number(id));
    if (!notif) return { rows: [], rowCount: 0 };
    notif.reply = String(reply);
    notif.replied_at = nowIso();
    notif.read = true;
    return { rows: [{ ...notif }], rowCount: 1 };
  }

  if (upper.startsWith("UPDATE NOTIFICATIONS SET READ = TRUE WHERE ID = $1")) {
    const id = Number(params[0]);
    const notif = state.notifications.find((n) => n.id === id);
    if (!notif) return { rows: [], rowCount: 0 };
    notif.read = true;
    return { rows: [{ ...notif }], rowCount: 1 };
  }

  // USER LIMITS
  if (upper.includes("SELECT * FROM USER_LIMITS WHERE USER_ID = $1")) {
    const userId = Number(params[0]);
    const rows = state.userLimits
      .filter((l) => l.user_id === userId)
      .map((l) => ({ ...l }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("INSERT INTO USER_LIMITS")) {
    const [
      user_id,
      daily_limit,
      monthly_limit,
      daily_limit_enabled,
      monthly_limit_enabled,
    ] = params;
    const uid = Number(user_id);
    const existing = state.userLimits.find((l) => l.user_id === uid);
    if (existing) {
      existing.daily_limit =
        daily_limit !== null && daily_limit !== undefined
          ? Number(daily_limit)
          : null;
      existing.monthly_limit =
        monthly_limit !== null && monthly_limit !== undefined
          ? Number(monthly_limit)
          : null;
      existing.daily_limit_enabled = Boolean(daily_limit_enabled);
      existing.monthly_limit_enabled = Boolean(monthly_limit_enabled);
      existing.updated_at = nowIso();
      return { rows: [{ ...existing }], rowCount: 1 };
    }
    const newLimit: MockUserLimit = {
      id: state.seq.userLimits++,
      user_id: uid,
      daily_limit:
        daily_limit !== null && daily_limit !== undefined
          ? Number(daily_limit)
          : null,
      monthly_limit:
        monthly_limit !== null && monthly_limit !== undefined
          ? Number(monthly_limit)
          : null,
      daily_limit_enabled: Boolean(daily_limit_enabled),
      monthly_limit_enabled: Boolean(monthly_limit_enabled),
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    state.userLimits.push(newLimit);
    return { rows: [{ ...newLimit }], rowCount: 1 };
  }

  if (upper.startsWith("DELETE FROM USER_LIMITS WHERE USER_ID = $1")) {
    const userId = Number(params[0]);
    const before = state.userLimits.length;
    state.userLimits = state.userLimits.filter((l) => l.user_id !== userId);
    return { rows: [], rowCount: before - state.userLimits.length };
  }

  // MONTHLY CATEGORY BUDGETS
  if (
    upper.includes("FROM MONTHLY_CATEGORY_BUDGETS") &&
    upper.includes("LOWER(CATEGORY) = LOWER($3)")
  ) {
    const userId = Number(params[0]);
    const monthKey = String(params[1]);
    const category = String(params[2]).toLowerCase();
    const rows = state.monthlyCategoryBudgets
      .filter(
        (b) =>
          b.user_id === userId &&
          b.month_key === monthKey &&
          b.category.toLowerCase() === category
      )
      .map((b) => ({ ...b }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM MONTHLY_CATEGORY_BUDGETS") &&
    upper.includes("WHERE USER_ID = $1 AND MONTH_KEY = $2")
  ) {
    const userId = Number(params[0]);
    const monthKey = String(params[1]);
    const rows = state.monthlyCategoryBudgets
      .filter((b) => b.user_id === userId && b.month_key === monthKey)
      .sort((a, b) => a.category.localeCompare(b.category))
      .map((b) => ({ ...b }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("INSERT INTO MONTHLY_CATEGORY_BUDGETS")) {
    const [user_id, month_key, category, planned_amount, currency] = params;
    const uid = Number(user_id);
    const month = String(month_key);
    const cat = String(category);
    const amount = Number(planned_amount);
    const curr = String(currency || "NGN");

    if (!Number.isFinite(amount) || amount < 0) {
      throw makePgError("new row violates check constraint", "23514");
    }

    const duplicate = state.monthlyCategoryBudgets.find(
      (b) =>
        b.user_id === uid &&
        b.month_key === month &&
        b.category.toLowerCase() === cat.toLowerCase()
    );
    if (duplicate) {
      throw makePgError(
        'duplicate key value violates unique constraint "monthly_category_budgets_user_id_month_key_category_key"',
        "23505"
      );
    }

    const created: MockMonthlyBudget = {
      id: state.seq.monthlyCategoryBudgets++,
      user_id: uid,
      month_key: month,
      category: cat,
      planned_amount: Math.round(amount * 100) / 100,
      currency: curr,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    state.monthlyCategoryBudgets.push(created);
    return { rows: [{ ...created }], rowCount: 1 };
  }

  if (upper.startsWith("UPDATE MONTHLY_CATEGORY_BUDGETS SET")) {
    const budgetId = Number(params[params.length - 2]);
    const userId = Number(params[params.length - 1]);
    const budget = state.monthlyCategoryBudgets.find(
      (b) => b.id === budgetId && b.user_id === userId
    );
    if (!budget) {
      return { rows: [], rowCount: 0 };
    }

    let paramIdx = 0;
    if (upper.includes("PLANNED_AMOUNT = $")) {
      const nextAmount = Number(params[paramIdx++]);
      if (!Number.isFinite(nextAmount) || nextAmount < 0) {
        throw makePgError("new row violates check constraint", "23514");
      }
      budget.planned_amount = Math.round(nextAmount * 100) / 100;
    }
    if (upper.includes("CURRENCY = $")) {
      budget.currency = String(params[paramIdx++]);
    }
    budget.updated_at = nowIso();
    return { rows: [{ ...budget }], rowCount: 1 };
  }

  if (
    upper.startsWith(
      "DELETE FROM MONTHLY_CATEGORY_BUDGETS WHERE ID = $1 AND USER_ID = $2"
    )
  ) {
    const budgetId = Number(params[0]);
    const userId = Number(params[1]);
    const idx = state.monthlyCategoryBudgets.findIndex(
      (b) => b.id === budgetId && b.user_id === userId
    );
    if (idx === -1) return { rows: [], rowCount: 0 };
    const [removed] = state.monthlyCategoryBudgets.splice(idx, 1);
    return { rows: [{ id: removed.id }], rowCount: 1 };
  }

  const stage4Result = runStage4MockQuery(q, params, state, state.stage4);
  if (stage4Result !== null) {
    return stage4Result;
  }

  throw new Error(`[MockDB] Unmatched SQL query: ${q.slice(0, 140)}`);
}

export function resolveSslConfig(
  connectionString?: string
): false | { rejectUnauthorized: false } | undefined {
  if (process.env.SSL_ENABLED === "false") {
    return false;
  }
  if (
    process.env.SSL_ENABLED === "true" ||
    process.env.NODE_ENV === "production" ||
    (connectionString &&
      (/sslmode=(require|verify-ca|verify-full)/i.test(connectionString) ||
        /\.neon\.tech/i.test(connectionString)))
  ) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

const TRANSIENT_PG_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now (e.g. database starting up)
  "08001", // sqlclient_unable_to_establish_sqlconnection
  "08003", // connection_does_not_exist
  "08004", // sqlserver_rejected_establishment_of_sqlconnection
  "08006", // connection_failure
  "08P01", // protocol_violation
]);

const TRANSIENT_ERROR_SUBSTRINGS = [
  "connection terminated due to connection timeout",
  "connection terminated unexpectedly",
  "read econnreset",
  "client has encountered a connection error",
  "timeout expired",
  "socket hang up",
];

export function isTransientConnectionError(err: unknown): boolean {
  const visited = new Set<unknown>();
  let current: unknown = err;

  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    const record = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (typeof record.code === "string" && TRANSIENT_PG_CODES.has(record.code)) {
      return true;
    }
    if (typeof record.message === "string") {
      const lower = record.message.toLowerCase();
      if (TRANSIENT_ERROR_SUBSTRINGS.some((sub) => lower.includes(sub))) {
        return true;
      }
    }
    current = record.cause;
  }

  return false;
}

const RETRY_DELAYS_MS = [350, 900];

export function attachResilientPoolRetry<
  T extends Pick<Pool, "query" | "connect">
>(rawPool: T, retryDelaysMs: number[] = RETRY_DELAYS_MS): T {
  const originalQuery = rawPool.query.bind(rawPool) as (...args: any[]) => Promise<any>;
  const originalConnect = rawPool.connect.bind(rawPool) as (...args: any[]) => Promise<any>;

  const runWithRetry = async <R>(fn: () => Promise<R>): Promise<R> => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        if (attempt >= retryDelaysMs.length || !isTransientConnectionError(err)) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
      }
    }
    throw lastError;
  };

  (rawPool as any).query = (...args: any[]) => {
    // Preserve callback signature without wrapping if a callback was passed
    if (typeof args[args.length - 1] === "function") {
      return originalQuery(...args);
    }
    return runWithRetry(() => originalQuery(...args));
  };

  (rawPool as any).connect = (...args: any[]) => {
    if (typeof args[args.length - 1] === "function") {
      return originalConnect(...args);
    }
    return runWithRetry(() => originalConnect(...args));
  };

  return rawPool;
}

/**
 * Create an in-memory mock pg Pool with serialized transaction mutex,
 * snapshot-based BEGIN / COMMIT / ROLLBACK / SAVEPOINT isolation, aborted-transaction
 * (SQLSTATE 25P02) guarding, and release() lifecycle enforcement.
 * Note: Emulates single-node transaction atomicity only (not full PostgreSQL MVCC).
 */
function createMockPool() {
  let txQueue: Promise<void> = Promise.resolve();

  const acquireTxLock = async (): Promise<() => void> => {
    let releaseLock!: () => void;
    const prev = txQueue;
    txQueue = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await prev;
    return releaseLock;
  };

  const poolObject = {
    query: async (sql: string, params: any[] = []) => {
      const upper = sql.replace(/\s+/g, " ").trim().toUpperCase();
      if (upper === "BEGIN" || upper === "COMMIT" || upper === "ROLLBACK") {
        throw new Error(
          "[MockDB] Pool.query cannot manage transaction boundaries directly; use pool.connect()."
        );
      }
      return runMockQueryAgainstState(mockStore, sql, params);
    },
    connect: async () => {
      let released = false;
      let inTx = false;
      let txAborted = false;
      let txSnapshot: MockStoreState | null = null;
      let releaseTxLock: (() => void) | null = null;
      const savepoints = new Map<string, MockStoreState>();

      const cleanupTx = () => {
        inTx = false;
        txAborted = false;
        txSnapshot = null;
        savepoints.clear();
        const rel = releaseTxLock;
        releaseTxLock = null;
        if (rel) rel();
      };

      return {
        query: async (sql: string, params: any[] = []) => {
          if (released) {
            throw new Error(
              "[MockDB] Client was released and cannot execute queries."
            );
          }

          const normalized = sql.replace(/\s+/g, " ").trim();
          const upper = normalized.toUpperCase();

          if (upper === "BEGIN" || upper.startsWith("BEGIN ")) {
            if (inTx) {
              return { rows: [], rowCount: 0 };
            }
            releaseTxLock = await acquireTxLock();
            txSnapshot = structuredClone(mockStore);
            inTx = true;
            txAborted = false;
            savepoints.clear();
            return { rows: [], rowCount: 0 };
          }

          if (upper === "COMMIT" || upper.startsWith("COMMIT ")) {
            if (!inTx || !txSnapshot) {
              return { rows: [], rowCount: 0 };
            }
            try {
              if (mockQueryFailureHook) {
                const injected = mockQueryFailureHook(normalized, params);
                if (injected) throw injected;
              }
              if (!txAborted) {
                mockStore = txSnapshot;
              }
            } finally {
              cleanupTx();
            }
            return { rows: [], rowCount: 0 };
          }

          if (upper === "ROLLBACK" || upper === "ROLLBACK TRANSACTION") {
            if (inTx) {
              cleanupTx();
            }
            return { rows: [], rowCount: 0 };
          }

          const savepointMatch = /^SAVEPOINT\s+([A-Za-z_][A-Za-z0-9_]*)$/i.exec(
            normalized
          );
          if (savepointMatch) {
            if (!inTx || !txSnapshot) {
              throw makePgError("SAVEPOINT requires an active transaction", "25P01");
            }
            if (txAborted) {
              throw makePgError(
                "current transaction is aborted, commands ignored until end of transaction block",
                "25P02"
              );
            }
            savepoints.set(savepointMatch[1], structuredClone(txSnapshot));
            return { rows: [], rowCount: 0 };
          }

          const rollbackSpMatch =
            /^ROLLBACK\s+TO\s+(?:SAVEPOINT\s+)?([A-Za-z_][A-Za-z0-9_]*)$/i.exec(
              normalized
            );
          if (rollbackSpMatch) {
            if (!inTx) {
              throw makePgError(
                "ROLLBACK TO SAVEPOINT requires an active transaction",
                "25P01"
              );
            }
            const saved = savepoints.get(rollbackSpMatch[1]);
            if (!saved) {
              throw makePgError(
                `savepoint "${rollbackSpMatch[1]}" does not exist`,
                "3B001"
              );
            }
            txSnapshot = structuredClone(saved);
            txAborted = false;
            return { rows: [], rowCount: 0 };
          }

          const releaseSpMatch =
            /^RELEASE\s+(?:SAVEPOINT\s+)?([A-Za-z_][A-Za-z0-9_]*)$/i.exec(
              normalized
            );
          if (releaseSpMatch) {
            if (!inTx) {
              throw makePgError(
                "RELEASE SAVEPOINT requires an active transaction",
                "25P01"
              );
            }
            if (txAborted) {
              throw makePgError(
                "current transaction is aborted, commands ignored until end of transaction block",
                "25P02"
              );
            }
            savepoints.delete(releaseSpMatch[1]);
            return { rows: [], rowCount: 0 };
          }

          if (inTx && txAborted) {
            throw makePgError(
              "current transaction is aborted, commands ignored until end of transaction block",
              "25P02"
            );
          }

          const targetState = inTx && txSnapshot ? txSnapshot : mockStore;
          try {
            return runMockQueryAgainstState(targetState, sql, params);
          } catch (err) {
            if (inTx) {
              txAborted = true;
            }
            throw err;
          }
        },
        release: () => {
          if (released) return;
          released = true;
          if (inTx) {
            // Auto-rollback any uncommitted work before returning connection
            cleanupTx();
          }
        },
      };
    },
    on: () => {},
    end: async () => {},
  } as unknown as Pool;
  MOCK_POOL_INSTANCES.add(poolObject);
  return poolObject;
}

export function createPoolFromEnv(
  env: Record<string, string | undefined> = process.env
): Pool {
  const poolBaseOptions = {
    max: 10,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 20000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    allowExitOnIdle: true,
  };

  let dbConfig: Record<string, unknown> | null = null;
  if (env.DATABASE_URL) {
    const ssl = resolveSslConfig(env.DATABASE_URL);
    dbConfig = {
      connectionString: env.DATABASE_URL,
      ...(ssl !== undefined ? { ssl } : {}),
      ...poolBaseOptions,
    };
  } else if (env.PGHOST && env.PGDATABASE) {
    const ssl = resolveSslConfig();
    dbConfig = {
      host: env.PGHOST,
      database: env.PGDATABASE,
      ...(env.PGUSER ? { user: env.PGUSER } : {}),
      ...(env.PGPASSWORD ? { password: env.PGPASSWORD } : {}),
      ...(env.PGPORT ? { port: Number(env.PGPORT) } : {}),
      ...(ssl !== undefined ? { ssl } : {}),
      ...poolBaseOptions,
    };
  } else if (env.DB_HOST && env.DB_NAME && env.DB_USER) {
    const ssl = resolveSslConfig();
    dbConfig = {
      host: env.DB_HOST,
      database: env.DB_NAME,
      user: env.DB_USER,
      ...(env.DB_PASSWORD ? { password: env.DB_PASSWORD } : {}),
      ...(env.DB_PORT ? { port: Number(env.DB_PORT) } : {}),
      ...(ssl !== undefined ? { ssl } : {}),
      ...poolBaseOptions,
    };
  }

  if (dbConfig) {
    try {
      const rawPool = new Pool(dbConfig);
      rawPool.on("error", (err) => {
        if (isTransientConnectionError(err)) {
          console.warn(
            "Idle database client disconnected (pool will reconnect on next query):",
            err.message
          );
        } else {
          console.error("Unexpected error on idle client:", err.message);
        }
      });
      return attachResilientPoolRetry(rawPool);
    } catch (err) {
      console.warn("[AI Studio] DB not connected — using in-memory mock:", err);
      return createMockPool();
    }
  }

  console.warn(
    "[AI Studio] PostgreSQL environment variables not set — using in-memory mock database"
  );
  return createMockPool();
}

const pool: Pool = createPoolFromEnv(process.env);

export default pool;
