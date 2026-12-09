import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import pool, {
  isMockDatabasePool,
  isTransientConnectionError,
} from "./config/db.config.js";
import { PoolClient } from "pg";
import { SERVER_CONFIG } from "./config/server.config.js";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import {
  SchemaVerificationResult,
  runMigrations,
  verifyDatabaseSchema,
} from "./db/migrate.js";
import { DbQueryClient, withDatabaseTransaction } from "./utils/dbTransaction.js";
import {
  createNotification,
  getAllNotifications,
  replyToNotification,
  getUserNotifications,
} from "./models/notification.js";
import {
  getUserLimit,
  createOrUpdateUserLimit,
  deleteUserLimit,
} from "./models/userLimit.js";
import {
  DuplicateBudgetError,
  createMonthlyBudget,
  deleteMonthlyBudget,
  getMonthlyBudgets,
  updateMonthlyBudget,
  validateMonthKey,
} from "./models/monthlyBudget.js";
import { checkLimits } from "./services/limitAlerts.js";
import {
  parsePositivePgInt4,
  validateCreateBudgetPayload,
  validateRegisterPayload,
  validateTransactionPayload,
  validateUpdateBudgetPayload,
  validateUserLimitPayload,
} from "./utils/validation.js";
import { createStage4Router } from "./routes/stage4Routes.js";
import { createLoanRouter } from "./routes/loanRoutes.js";

const ADMIN_EMAIL = "victortobi2000@gmail.com";

function getJwtSecret(): string {
  return process.env.JWT_SECRET || "your_jwt_secret_key_here";
}

interface AuthUserPayload {
  userId: number;
  email: string;
}

interface AuthenticatedRequest extends Request {
  authUser?: AuthUserPayload;
}

function authenticateToken(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Authentication token required" });
  }

  const token = authHeader.substring(7);
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as AuthUserPayload;
    if (!decoded || !decoded.userId || !decoded.email) {
      return res.status(401).json({ message: "Invalid token payload" });
    }
    req.authUser = {
      userId: Number(decoded.userId),
      email: String(decoded.email),
    };
    return next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}

function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  if (!req.authUser) {
    return res.status(401).json({ message: "Authentication token required" });
  }
  if (req.authUser.email.toLowerCase() !== ADMIN_EMAIL) {
    return res.status(403).json({ message: "Admin access required" });
  }
  return next();
}

function isOwnerOrAdmin(
  authUser: AuthUserPayload | undefined,
  targetUserId: number
): boolean {
  if (!authUser || !Number.isFinite(targetUserId)) {
    return false;
  }
  return (
    Number(authUser.userId) === Number(targetUserId) ||
    authUser.email.toLowerCase() === ADMIN_EMAIL
  );
}

class TransactionRouteError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function findStage4TransactionReference(
  client: DbQueryClient,
  transactionIds: number[]
): Promise<"savings_goal_contributions" | "upcoming_expenses" | null> {
  if (transactionIds.length === 0) {
    return null;
  }

  const regRes = await client.query(
    `SELECT
       to_regclass('public.savings_goal_contributions') AS sgc_tbl,
       to_regclass('public.upcoming_expenses') AS ue_tbl`
  );
  const regRow = regRes.rows[0] ?? {};

  if (regRow.sgc_tbl) {
    const sgcRes = await client.query(
      `SELECT id
       FROM savings_goal_contributions
       WHERE linked_transaction_id = ANY($1::int[])
          OR reversal_transaction_id = ANY($1::int[])
       LIMIT 1`,
      [transactionIds]
    );
    if (sgcRes.rows.length > 0) {
      return "savings_goal_contributions";
    }
  }

  if (regRow.ue_tbl) {
    const ueRes = await client.query(
      `SELECT id
       FROM upcoming_expenses
       WHERE linked_transaction_id = ANY($1::int[])
       LIMIT 1`,
      [transactionIds]
    );
    if (ueRes.rows.length > 0) {
      return "upcoming_expenses";
    }
  }

  return null;
}

export async function verifyProductionSchemaReadiness(
  options: {
    verifySchema?: () => Promise<SchemaVerificationResult>;
    nodeEnv?: string;
    databaseUrl?: string;
    enableStage4Routes?: string;
    dbPool?: unknown;
  } = {}
): Promise<void> {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  const enableStage4Routes =
    options.enableStage4Routes ?? process.env.ENABLE_STAGE4_ROUTES;
  const targetPool = options.dbPool ?? pool;
  const isMockPool = isMockDatabasePool(targetPool);

  // Preserve mock/test environments when operating on the mock pool without an explicit real databaseUrl
  if (options.dbPool !== undefined) {
    if (isMockPool) {
      return;
    }
  } else {
    const effectiveDatabaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
    if (!effectiveDatabaseUrl && isMockPool) {
      return;
    }
  }

  const shouldCheckStage3B = nodeEnv === "production";
  const shouldCheckStage4 = enableStage4Routes !== "false";

  if (!shouldCheckStage3B && !shouldCheckStage4) {
    return;
  }

  // If using an explicit custom verifier (tests) or a real PG pool, verify schema readiness
  if (!options.verifySchema && isMockPool) {
    return;
  }

  const verifyFn =
    options.verifySchema ??
    (() => verifyDatabaseSchema(targetPool as DbQueryClient));
  const schemaStatus = await verifyFn();
  if (shouldCheckStage3B && !schemaStatus.readyForStage3B) {
    throw new Error(
      "Database schema is not ready for Stage 3B. Run migrations before starting production server."
    );
  }
  if (shouldCheckStage4 && !schemaStatus.readyForStage4) {
    throw new Error(
      "Database schema is not ready for Stage 4 (migrations 008-011 required). Run migrations before starting the server, or set ENABLE_STAGE4_ROUTES=false for Stage 3B only."
    );
  }
}

// Load environment variables from the root directory
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

// Debug: Log environment variables (excluding sensitive data)
console.log("Environment variables:", {
  NODE_ENV: process.env.NODE_ENV,
  DB_HOST: process.env.DB_HOST,
  DB_NAME: process.env.DB_NAME,
  DB_USER: process.env.DB_USER,
  DB_PORT: process.env.DB_PORT,
  DB_PASSWORD_SET: !!process.env.DB_PASSWORD,
  DATABASE_URL_SET: !!process.env.DATABASE_URL,
  PORT: process.env.PORT,
  JWT_SECRET_SET: !!process.env.JWT_SECRET,
});

// Handle unhandled rejections
process.on("unhandledRejection", (reason, promise) => {
  console.error("=== Unhandled Rejection Details ===");
  console.error("Promise:", promise);
  console.error("Reason type:", typeof reason);

  if (reason instanceof Error) {
    console.error("Error name:", reason.name);
    console.error("Error message:", reason.message);
    console.error("Error stack:", reason.stack);
  } else if (typeof reason === "object" && reason !== null) {
    try {
      console.error("Reason object:", JSON.stringify(reason, null, 2));
    } catch (e) {
      console.error("Reason object (raw):", reason);
    }
    // Type assertion for stack property
    const reasonWithStack = reason as { stack?: string };
    if (reasonWithStack.stack) {
      console.error("Stack:", reasonWithStack.stack);
    }
  } else {
    console.error("Reason:", reason);
  }
  console.error("=================================");
});

export const app = express();

// CORS configuration
app.use(
  cors({
    origin: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  })
);

app.use(express.json());

// Initialize database connection
let isDatabaseConnected = false;

// Test database connection
async function testDbConnection() {
  let client;
  try {
    console.log("Testing database connection...");
    client = await pool.connect();
    const result = await client.query("SELECT NOW()");
    console.log("Database connection successful:", result.rows[0]);
    isDatabaseConnected = true;
  } catch (err) {
    console.error("Database connection failed:", err);
    isDatabaseConnected = false;
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Server startup is invoked after all routes and middleware are registered below.

// Add a test endpoint to verify database connection
app.get("/api/test-db", async (_req: Request, res: Response) => {
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    const result = await client.query("SELECT NOW() as current_time");
    res.json({
      message: "Database connection successful",
      timestamp: result.rows[0].current_time,
    });
  } catch (error: any) {
    console.error("Database test error:", error);
    res.status(500).json({
      message: "Database connection failed",
      error: error?.message || "Unknown error",
    });
  } finally {
    if (client) {
      client.release();
    }
  }
});

// Add a test endpoint to verify server is running
app.get("/api/test", (_req: Request, res: Response) => {
  res.json({
    message: "Server is running",
    timestamp: new Date().toISOString(),
    database: isDatabaseConnected ? "Connected" : "Disconnected",
  });
});

// Login endpoint
app.post("/api/auth/login", async (req: Request, res: Response) => {
  const { email, password } = req.body;
  console.log("Login attempt for:", { email });

  try {
    // Validate input
    if (!email || !password) {
      return res.status(400).json({
        message: "Missing required fields",
        required: ["email", "password"],
      });
    }

    const result = await pool.query("SELECT * FROM users WHERE email = $1", [
      email,
    ]);

    if (result.rows.length === 0) {
      console.log("User not found:", { email });
      return res.status(401).json({ message: "Invalid credentials" });
    }

    const user = result.rows[0];
    const validPassword = await bcrypt.compare(password, user.password);

    if (!validPassword) {
      console.log("Invalid password for user:", { email });
      return res.status(401).json({ message: "Invalid credentials" });
    }

    const token = jwt.sign(
      { userId: user.id, email: user.email },
      getJwtSecret(),
      { expiresIn: "24h" }
    );

    console.log("User logged in successfully:", { email });
    res.json({
      message: "Login successful",
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error: any) {
    console.error("Login error details:", error);
    if (isTransientConnectionError(error)) {
      return res.status(503).json({
        message: "Database temporarily unavailable. Please try again in a moment.",
      });
    }
    res.status(500).json({
      message: "Login failed",
      error: error?.message || "Unknown error",
    });
  }
});

// Register endpoint
app.post("/api/auth/register", async (req: Request, res: Response) => {
  const validation = validateRegisterPayload(req.body);
  if (!validation.valid || !validation.data) {
    return res.status(400).json({
      message: validation.error || "Invalid registration data",
      required: ["username", "email", "password"],
    });
  }

  const { name, email, password } = validation.data;
  console.log("Registration attempt for:", { name, email });

  try {
    // Check if user already exists
    const userResult = await pool.query(
      "SELECT * FROM users WHERE name = $1 OR email = $2",
      [name, email]
    );

    if (userResult.rows.length > 0) {
      console.log("User already exists:", { name, email });
      return res.status(400).json({
        message: "User already exists",
        field: userResult.rows[0].email === email ? "email" : "username",
      });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user
    const result = await pool.query(
      "INSERT INTO users (name, email, password) VALUES ($1, $2, $3) RETURNING id, name, email",
      [name, email, hashedPassword]
    );

    const createdUser = result.rows[0];
    const token = jwt.sign(
      { userId: createdUser.id, email: createdUser.email },
      getJwtSecret(),
      { expiresIn: "24h" }
    );

    console.log("User registered successfully:", createdUser);
    res.status(201).json({
      message: "Registration successful",
      token,
      user: createdUser,
    });
  } catch (error: any) {
    console.error("Registration error details:", {
      message: error.message,
      code: error.code,
      detail: error.detail,
    });
    if (isTransientConnectionError(error)) {
      return res.status(503).json({
        message: "Database temporarily unavailable. Please try again in a moment.",
      });
    }
    res.status(500).json({
      message: "Registration failed",
      error: error.message || "Unknown error",
    });
  }
});

// Get transactions endpoint
app.get(
  "/api/transactions/:userId",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    let client: PoolClient | null = null;
    try {
      const targetUserId = parsePositivePgInt4(req.params.userId);
      if (!targetUserId) {
        return res.status(400).json({ message: "Invalid user ID" });
      }
      if (!isOwnerOrAdmin(req.authUser, targetUserId)) {
        return res.status(403).json({ message: "Access denied" });
      }

      client = await pool.connect();
      const probeRes = await client.query(
        `SELECT
           to_regclass('public.savings_goal_contributions') AS sgc_tbl,
           EXISTS (
             SELECT 1
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'savings_goal_contributions'
               AND column_name = 'reversal_transaction_id'
           ) AS has_reversal_tx_col,
           EXISTS (
             SELECT 1
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'savings_goal_contributions'
               AND column_name = 'linked_transaction_id'
           ) AS has_linked_tx_col`
      );
      const probeRow = probeRes.rows[0] ?? {};
      const canJoinStage4Metadata =
        Boolean(probeRow.sgc_tbl) &&
        Boolean(probeRow.has_reversal_tx_col) &&
        Boolean(probeRow.has_linked_tx_col);

      const result = canJoinStage4Metadata
        ? await client.query(
            `SELECT t.*,
                    sgc_rev.id AS reversal_contribution_id,
                    sgc_rev.goal_id AS reversed_goal_id,
                    (sgc_rev.id IS NOT NULL) AS is_reversal_compensation,
                    sgc_wd.id AS withdrawal_contribution_id,
                    sgc_wd.goal_id AS withdrawal_goal_id,
                    (sgc_wd.id IS NOT NULL) AS is_goal_withdrawal
             FROM transactions t
             LEFT JOIN savings_goal_contributions sgc_rev
               ON sgc_rev.reversal_transaction_id = t.id
              AND sgc_rev.user_id = t.user_id
              AND sgc_rev.entry_type = 'reversal'
             LEFT JOIN savings_goal_contributions sgc_wd
               ON sgc_wd.linked_transaction_id = t.id
              AND sgc_wd.user_id = t.user_id
              AND sgc_wd.entry_type = 'withdrawal'
             WHERE t.user_id = $1
             ORDER BY t.date DESC`,
            [targetUserId]
          )
        : await client.query(
            "SELECT * FROM transactions WHERE user_id = $1 ORDER BY date DESC",
            [targetUserId]
          );

      const rows = result.rows.map((row) => {
        const rowType = String(row.type);
        if (!canJoinStage4Metadata) {
          return {
            ...row,
            category: row.category || "Uncategorized",
            is_reversal_compensation: null,
            is_goal_withdrawal: null,
            reversal_contribution_id: null,
            reversed_goal_id: null,
            withdrawal_contribution_id: null,
            withdrawal_goal_id: null,
            income_classification: rowType === "income" ? "unclassified" : null,
          };
        }

        const isReversalComp = Boolean(row.is_reversal_compensation);
        const isGoalWithdrawal = Boolean(row.is_goal_withdrawal);
        const incomeClassification =
          rowType !== "income"
            ? null
            : isReversalComp && isGoalWithdrawal
            ? "unclassified"
            : isReversalComp
            ? "reversal_compensation"
            : isGoalWithdrawal
            ? "goal_withdrawal"
            : "earned_income";

        return {
          ...row,
          category: row.category || "Uncategorized",
          is_reversal_compensation: isReversalComp,
          is_goal_withdrawal: isGoalWithdrawal,
          reversal_contribution_id:
            row.reversal_contribution_id !== null &&
            row.reversal_contribution_id !== undefined
              ? Number(row.reversal_contribution_id)
              : null,
          reversed_goal_id:
            row.reversed_goal_id !== null &&
            row.reversed_goal_id !== undefined
              ? Number(row.reversed_goal_id)
              : null,
          withdrawal_contribution_id:
            row.withdrawal_contribution_id !== null &&
            row.withdrawal_contribution_id !== undefined
              ? Number(row.withdrawal_contribution_id)
              : null,
          withdrawal_goal_id:
            row.withdrawal_goal_id !== null &&
            row.withdrawal_goal_id !== undefined
              ? Number(row.withdrawal_goal_id)
              : null,
          income_classification: incomeClassification,
        };
      });
      res.json(rows);
    } catch (error) {
      console.error("Get transactions error:", error);
      res.status(500).json({ message: "Internal server error" });
    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// Add transaction endpoint
app.post(
  "/api/transactions",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    let client: PoolClient | null = null;
    try {
      const authenticatedUserId = parsePositivePgInt4(req.authUser?.userId);
      if (!authenticatedUserId) {
        return res.status(401).json({ message: "Invalid authentication token payload" });
      }
      const requestedUserId =
        req.body?.user_id !== undefined
          ? parsePositivePgInt4(req.body.user_id)
          : authenticatedUserId;
      if (!requestedUserId) {
        return res.status(400).json({ message: "Invalid user ID" });
      }
      if (!isOwnerOrAdmin(req.authUser, requestedUserId)) {
        return res.status(403).json({ message: "Access denied" });
      }

      const validation = validateTransactionPayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid transaction data",
        });
      }

      const { type, amount, date, description } = validation.data;
      const category = validation.data.category ?? "Uncategorized";
      const targetUserId = requestedUserId;

      client = await pool.connect();
      const result = await client.query(
        "INSERT INTO transactions (user_id, type, amount, date, description, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        [targetUserId, type, amount, date, description, category]
      );

      // Check limits after adding transaction (only for expenses)
      if (type === "expense") {
        try {
          const transactionsResult = await client.query(
            "SELECT * FROM transactions WHERE user_id = $1 ORDER BY date DESC",
            [targetUserId]
          );
          await checkLimits(targetUserId, transactionsResult.rows);
        } catch (limitError) {
          console.error("Limit check error:", limitError);
          // Don't fail the transaction if limit check fails
        }
      }

      const created = result.rows[0];
      res.status(201).json({
        ...created,
        category: created.category || category,
      });
    } catch (error) {
      console.error("Add transaction error:", error);
      res.status(500).json({ message: "Internal server error" });
    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// Update transaction endpoint (edit only within 3 hours; blocked if linked to Stage 4)
app.put(
  "/api/transactions/:id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const transactionId = parsePositivePgInt4(req.params.id);
      if (!transactionId) {
        return res.status(400).json({ message: "Invalid transaction ID" });
      }

      const validation = validateTransactionPayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid transaction data",
        });
      }

      const updated = await withDatabaseTransaction(pool, async (client) => {
        const txResult = await client.query(
          "SELECT * FROM transactions WHERE id = $1 FOR UPDATE",
          [transactionId]
        );
        if (txResult.rows.length === 0) {
          throw new TransactionRouteError(404, "Transaction not found");
        }
        const transaction = txResult.rows[0];
        if (!isOwnerOrAdmin(req.authUser, Number(transaction.user_id))) {
          throw new TransactionRouteError(403, "Access denied");
        }

        const stage4Ref = await findStage4TransactionReference(client, [
          transactionId,
        ]);
        if (stage4Ref) {
          throw new TransactionRouteError(
            409,
            "This transaction is linked to a savings goal or upcoming expense record and cannot be modified directly."
          );
        }

        const createdAt = new Date(transaction.created_at);
        const now = new Date();
        const diffMs = now.getTime() - createdAt.getTime();
        const diffHours = diffMs / (1000 * 60 * 60);
        if (diffHours > 3) {
          throw new TransactionRouteError(
            403,
            "You can only edit a transaction within 3 hours of creation."
          );
        }

        const { type, amount, date, description } = validation.data!;
        const nextCategory =
          validation.data!.category !== undefined
            ? validation.data!.category
            : transaction.category || "Uncategorized";
        const updateResult = await client.query(
          "UPDATE transactions SET type = $1, amount = $2, date = $3, description = $4, category = $5, updated_at = CURRENT_TIMESTAMP WHERE id = $6 RETURNING *",
          [type, amount, date, description, nextCategory, transactionId]
        );
        const row = updateResult.rows[0];
        return {
          ...row,
          category: row.category || nextCategory,
        };
      });

      return res.json(updated);
    } catch (error: any) {
      if (error instanceof TransactionRouteError) {
        return res.status(error.statusCode).json({ message: error.message });
      }
      if (error?.code === "23503") {
        return res.status(409).json({
          message:
            "This transaction is linked to a savings goal or upcoming expense record and cannot be modified directly.",
        });
      }
      console.error("Update transaction error:", error);
      return res.status(500).json({ message: "Internal server error" });
    }
  }
);

// Delete a single transaction by ID (blocked if linked to Stage 4)
app.delete(
  "/api/transactions/:id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const transactionId = parsePositivePgInt4(req.params.id);
      if (!transactionId) {
        return res.status(400).json({ message: "Invalid transaction ID" });
      }

      await withDatabaseTransaction(pool, async (client) => {
        const txResult = await client.query(
          "SELECT * FROM transactions WHERE id = $1 FOR UPDATE",
          [transactionId]
        );
        if (txResult.rows.length === 0) {
          throw new TransactionRouteError(404, "Transaction not found");
        }
        if (!isOwnerOrAdmin(req.authUser, Number(txResult.rows[0].user_id))) {
          throw new TransactionRouteError(403, "Access denied");
        }

        const stage4Ref = await findStage4TransactionReference(client, [
          transactionId,
        ]);
        if (stage4Ref) {
          throw new TransactionRouteError(
            409,
            "Cannot delete this transaction because it is linked to a savings goal or upcoming expense record."
          );
        }

        await client.query("DELETE FROM transactions WHERE id = $1 RETURNING *", [
          transactionId,
        ]);
      });

      return res.json({ message: "Transaction deleted successfully" });
    } catch (error: any) {
      if (error instanceof TransactionRouteError) {
        return res.status(error.statusCode).json({ message: error.message });
      }
      if (error?.code === "23503") {
        return res.status(409).json({
          message:
            "Cannot delete this transaction because it is linked to a savings goal or upcoming expense record.",
        });
      }
      console.error("Delete transaction error:", error);
      return res.status(500).json({ message: "Internal server error" });
    }
  }
);

// Admin endpoint to get all users
app.get(
  "/api/admin/users",
  authenticateToken,
  requireAdmin,
  async (_req: AuthenticatedRequest, res: Response) => {
    let client: PoolClient | null = null;
    try {
      client = await pool.connect();

      const result = await client.query(`
        SELECT 
          u.id,
          u.name,
          u.email,
          u.active,
          u.created_at,
          COUNT(t.id) as transaction_count,
          CASE 
            WHEN COUNT(t.id) > 10 THEN true 
            ELSE false 
          END as has_subscription
        FROM users u
        LEFT JOIN transactions t ON u.id = t.user_id
        GROUP BY u.id, u.name, u.email, u.active, u.created_at
        ORDER BY u.created_at DESC
      `);

      const users = result.rows.map((user) => ({
        id: user.id,
        name: user.name || "Unknown",
        email: user.email,
        subscribed: user.has_subscription,
        active: user.active,
        createdAt: user.created_at,
        transactionCount: parseInt(user.transaction_count),
      }));

      res.json(users);
    } catch (error: any) {
      console.error("Admin get users error:", error);
      res.status(500).json({ message: "Internal server error" });
    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// Admin endpoint to toggle user status (block/unblock)
app.put(
  "/api/admin/users/:userId/status",
  authenticateToken,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    let client: PoolClient | null = null;
    try {
      const targetUserId = parsePositivePgInt4(req.params.userId);
      if (!targetUserId) {
        return res.status(400).json({ message: "Invalid user ID" });
      }
      const { active } = req.body;
      if (typeof active !== "boolean") {
        return res
          .status(400)
          .json({ message: "Field 'active' must be a boolean" });
      }

      client = await pool.connect();
      const result = await client.query(
        "UPDATE users SET active = $1 WHERE id = $2 RETURNING *",
        [active, targetUserId]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json({
        message: "User status updated successfully",
        userId: String(targetUserId),
        active,
      });
    } catch (error) {
      console.error("Admin update user status error:", error);
      res.status(500).json({ message: "Internal server error" });
    } finally {
      if (client) client.release();
    }
  }
);

// Get user status endpoint
app.get(
  "/api/admin/users/:userId/status",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    let client: PoolClient | null = null;
    try {
      const targetUserId = parsePositivePgInt4(req.params.userId);
      if (!targetUserId) {
        return res.status(400).json({ message: "Invalid user ID" });
      }
      if (!isOwnerOrAdmin(req.authUser, targetUserId)) {
        return res.status(403).json({ message: "Access denied" });
      }

      client = await pool.connect();
      const result = await client.query(
        "SELECT id, email, active FROM users WHERE id = $1",
        [targetUserId]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json({
        active: result.rows[0].active,
        userId: result.rows[0].id,
        email: result.rows[0].email,
      });
    } catch (error) {
      console.error("Get user status error:", error);
      res.status(500).json({ message: "Internal server error" });
    } finally {
      if (client) client.release();
    }
  }
);

// Blocked user support message endpoint
app.post("/api/support/message", async (req: Request, res: Response) => {
  let client: PoolClient | null = null;
  try {
    const { email, subject, message } = req.body;

    // Validate input
    if (!email || !subject || !message) {
      return res.status(400).json({
        message: "Missing required fields",
        required: ["email", "subject", "message"],
      });
    }

    client = await pool.connect();
    console.log("Support message received:", { email, subject, message });

    res.status(201).json({
      message: "Support message sent successfully",
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error("Support message error:", error);
    res.status(500).json({ message: "Internal server error" });
  } finally {
    if (client) {
      client.release();
    }
  }
});

// User sends a notification message
app.post(
  "/api/notifications",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const rawUserId =
      req.body?.user_id !== undefined ? req.body.user_id : req.authUser?.userId;
    const requestedUserId = parsePositivePgInt4(rawUserId);
    const message =
      typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!requestedUserId || !message) {
      return res
        .status(400)
        .json({ message: "Valid user_id and message are required" });
    }
    if (!isOwnerOrAdmin(req.authUser, requestedUserId)) {
      return res.status(403).json({ message: "Access denied" });
    }
    try {
      const notification = await createNotification(requestedUserId, message);
      res.status(201).json(notification);
    } catch (error: any) {
      res
        .status(500)
        .json({ message: "Failed to send notification", error: error.message });
    }
  }
);

// Admin fetches all notifications
app.get(
  "/api/notifications",
  authenticateToken,
  requireAdmin,
  async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const notifications = await getAllNotifications();
      res.json(notifications);
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to fetch notifications",
        error: error.message,
      });
    }
  }
);

// Admin replies to a notification
app.post(
  "/api/notifications/:id/reply",
  authenticateToken,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const notifId = parsePositivePgInt4(req.params.id);
    if (!notifId) {
      return res.status(400).json({ message: "Invalid notification ID" });
    }
    const reply =
      typeof req.body?.reply === "string" ? req.body.reply.trim() : "";
    if (!reply) {
      return res.status(400).json({ message: "Reply is required" });
    }
    try {
      const notification = await replyToNotification(notifId, reply);
      if (!notification) {
        return res.status(404).json({ message: "Notification not found" });
      }
      res.json(notification);
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to reply to notification",
        error: error.message,
      });
    }
  }
);

// User fetches their notifications (including admin replies)
app.get(
  "/api/notifications/user/:user_id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const targetUserId = parsePositivePgInt4(req.params.user_id);
    if (!targetUserId) {
      return res.status(400).json({ message: "Invalid user ID" });
    }
    if (!isOwnerOrAdmin(req.authUser, targetUserId)) {
      return res.status(403).json({ message: "Access denied" });
    }
    try {
      const notifications = await getUserNotifications(targetUserId);
      res.json(notifications);
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to fetch user notifications",
        error: error.message,
      });
    }
  }
);

// Mark notification as read
app.put(
  "/api/notifications/:id/read",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const notifId = parsePositivePgInt4(req.params.id);
    if (!notifId) {
      return res.status(400).json({ message: "Invalid notification ID" });
    }
    try {
      const existing = await pool.query(
        "SELECT * FROM notifications WHERE id = $1",
        [notifId]
      );
      if (existing.rows.length === 0) {
        return res.status(404).json({ message: "Notification not found" });
      }
      if (!isOwnerOrAdmin(req.authUser, Number(existing.rows[0].user_id))) {
        return res.status(403).json({ message: "Access denied" });
      }

      const result = await pool.query(
        "UPDATE notifications SET read = TRUE WHERE id = $1 RETURNING *",
        [notifId]
      );

      res.json(result.rows[0]);
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to mark notification as read",
        error: error.message,
      });
    }
  }
);

// User limits endpoints

// Get user limits
app.get(
  "/api/user-limits/:user_id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetUserId = parsePositivePgInt4(req.params.user_id);
      if (!targetUserId) {
        return res.status(400).json({ message: "Invalid user ID" });
      }
      if (!isOwnerOrAdmin(req.authUser, targetUserId)) {
        return res.status(403).json({ message: "Access denied" });
      }
      const userLimit = await getUserLimit(targetUserId);
      res.json(userLimit);
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to fetch user limits",
        error: error.message,
      });
    }
  }
);

// Create or update user limits
app.post(
  "/api/user-limits/:user_id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetUserId = parsePositivePgInt4(req.params.user_id);
      if (!targetUserId) {
        return res.status(400).json({ message: "Invalid user ID" });
      }
      if (!isOwnerOrAdmin(req.authUser, targetUserId)) {
        return res.status(403).json({ message: "Access denied" });
      }

      const validation = validateUserLimitPayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid spending limit data",
        });
      }

      const userLimit = await createOrUpdateUserLimit(
        targetUserId,
        validation.data
      );
      res.json(userLimit);
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to create/update user limits",
        error: error.message,
      });
    }
  }
);

// Delete user limits
app.delete(
  "/api/user-limits/:user_id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetUserId = parsePositivePgInt4(req.params.user_id);
      if (!targetUserId) {
        return res.status(400).json({ message: "Invalid user ID" });
      }
      if (!isOwnerOrAdmin(req.authUser, targetUserId)) {
        return res.status(403).json({ message: "Access denied" });
      }
      await deleteUserLimit(targetUserId);
      res.json({ message: "User limits deleted successfully" });
    } catch (error: any) {
      res.status(500).json({
        message: "Failed to delete user limits",
        error: error.message,
      });
    }
  }
);

// Delete all transactions for a user (atomic; blocked with zero partial deletes if any tx is linked to Stage 4)
app.delete(
  "/api/transactions/user/:userId",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const targetUserId = parsePositivePgInt4(req.params.userId);
    if (!targetUserId) {
      return res.status(400).json({ message: "Invalid user ID" });
    }
    if (!isOwnerOrAdmin(req.authUser, targetUserId)) {
      return res.status(403).json({ message: "Access denied" });
    }
    try {
      await withDatabaseTransaction(pool, async (client) => {
        const txRows = await client.query(
          "SELECT id FROM transactions WHERE user_id = $1 FOR UPDATE",
          [targetUserId]
        );
        const txIds = txRows.rows
          .map((row) => Number(row.id))
          .filter((id) => Number.isInteger(id) && id > 0);

        const stage4Ref = await findStage4TransactionReference(client, txIds);
        if (stage4Ref) {
          throw new TransactionRouteError(
            409,
            "Cannot delete all transactions because one or more transactions are linked to savings goal or upcoming expense records."
          );
        }

        await client.query("DELETE FROM transactions WHERE user_id = $1", [
          targetUserId,
        ]);
      });

      return res.json({ message: "All transactions deleted successfully" });
    } catch (error: any) {
      if (error instanceof TransactionRouteError) {
        return res.status(error.statusCode).json({ message: error.message });
      }
      if (error?.code === "23503") {
        return res.status(409).json({
          message:
            "Cannot delete all transactions because one or more transactions are linked to savings goal or upcoming expense records.",
        });
      }
      return res.status(500).json({
        message: "Failed to delete transactions",
      });
    }
  }
);

// Monthly budgets endpoints (authenticated user scoped)
app.get(
  "/api/budgets",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = parsePositivePgInt4(req.authUser?.userId);
      if (!userId) {
        return res.status(401).json({ message: "Invalid authentication token payload" });
      }
      const rawMonth = req.query.month;
      if (typeof rawMonth !== "string" || !validateMonthKey(rawMonth)) {
        return res.status(400).json({
          message: "Valid month query parameter (YYYY-MM) is required",
        });
      }
      const budgets = await getMonthlyBudgets(userId, rawMonth.trim());
      return res.status(200).json({ budgets });
    } catch (error: any) {
      console.error("Get monthly budgets error:", error);
      return res.status(500).json({ message: "Failed to fetch monthly budgets" });
    }
  }
);

app.post(
  "/api/budgets",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = parsePositivePgInt4(req.authUser?.userId);
      if (!userId) {
        return res.status(401).json({ message: "Invalid authentication token payload" });
      }
      const validation = validateCreateBudgetPayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid monthly budget payload",
        });
      }

      const budget = await createMonthlyBudget(userId, validation.data);
      return res.status(201).json({ budget });
    } catch (error: any) {
      if (error instanceof DuplicateBudgetError || error?.code === "23505") {
        return res.status(409).json({
          message:
            error?.message ||
            "A budget already exists for this month and category",
        });
      }
      console.error("Create monthly budget error:", error);
      return res.status(500).json({ message: "Failed to create monthly budget" });
    }
  }
);

app.put(
  "/api/budgets/:id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = parsePositivePgInt4(req.authUser?.userId);
      if (!userId) {
        return res.status(401).json({ message: "Invalid authentication token payload" });
      }
      const budgetId = parsePositivePgInt4(req.params.id);
      if (!budgetId) {
        return res.status(400).json({ message: "Invalid budget ID" });
      }

      const validation = validateUpdateBudgetPayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid budget update payload",
        });
      }

      const budget = await updateMonthlyBudget(userId, budgetId, validation.data);
      if (!budget) {
        return res.status(404).json({ message: "Monthly budget not found" });
      }
      return res.status(200).json({ budget });
    } catch (error: any) {
      console.error("Update monthly budget error:", error);
      return res.status(500).json({ message: "Failed to update monthly budget" });
    }
  }
);

app.delete(
  "/api/budgets/:id",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = parsePositivePgInt4(req.authUser?.userId);
      if (!userId) {
        return res.status(401).json({ message: "Invalid authentication token payload" });
      }
      const budgetId = parsePositivePgInt4(req.params.id);
      if (!budgetId) {
        return res.status(400).json({ message: "Invalid budget ID" });
      }

      const deleted = await deleteMonthlyBudget(userId, budgetId);
      if (!deleted) {
        return res.status(404).json({ message: "Monthly budget not found" });
      }
      return res.status(200).json({ message: "Monthly budget deleted successfully" });
    } catch (error: any) {
      console.error("Delete monthly budget error:", error);
      return res.status(500).json({ message: "Failed to delete monthly budget" });
    }
  }
);

// Stage 4 endpoints: Savings Goals, Upcoming Expenses, and Recurring Rules
if (process.env.ENABLE_STAGE4_ROUTES !== "false") {
  app.use(
    "/api",
    createStage4Router(pool, authenticateToken, {
      verifySchema: async () => {
        const client = await pool.connect();
        try {
          return await verifyDatabaseSchema(client);
        } finally {
          client.release();
        }
      },
    })
  );
}

// Stage 5 endpoints: Loans and Debt Management
app.use("/api/loans", createLoanRouter(pool));

// Admin endpoint to inspect schema & migration status (metadata only, no secrets)
app.get(
  "/api/admin/schema-status",
  authenticateToken,
  requireAdmin,
  async (_req: AuthenticatedRequest, res: Response) => {
    let client: PoolClient | null = null;
    try {
      client = await pool.connect();
      const status = await verifyDatabaseSchema(client);
      return res.json(status);
    } catch (error: any) {
      console.error("Admin schema status error:", error);
      return res.status(500).json({ message: "Failed to inspect database schema" });
    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

// Initialize server with Vite dev middleware (dev) or static dist (prod)
async function startServer() {
  try {
    console.log("Starting server initialization...");
    console.log("Environment:", process.env.NODE_ENV || "development");

    if (process.env.RUN_MIGRATIONS_ON_STARTUP === "true") {
      console.log("RUN_MIGRATIONS_ON_STARTUP=true — executing migrations...");
      const migrationResult = await runMigrations();
      console.log("Startup migrations completed:", migrationResult);
    }

    await testDbConnection();

    if (process.env.NODE_ENV === "production") {
      await verifyProductionSchemaReadiness();
    } else {
      try {
        await verifyProductionSchemaReadiness();
      } catch (readinessError: any) {
        console.warn(
          "[Stage 4 Readiness] Schema check failed during non-production startup; Stage 4 routes will return 503 stage4_schema_not_ready until migrations 008-011 are applied:",
          readinessError?.message || readinessError
        );
      }
    }

    const distPath = path.join(process.cwd(), "dist");
    const distIndexPath = path.join(distPath, "index.html");

    if (process.env.NODE_ENV === "production" && fs.existsSync(distIndexPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req: Request, res: Response) => {
        res.sendFile(distIndexPath);
      });
    } else {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false },
        appType: "spa",
      });
      app.use(vite.middlewares);
    }

    let cliPort: number | undefined;
    for (let i = 0; i < process.argv.length; i++) {
      const arg = process.argv[i];
      if (arg === "--port" && process.argv[i + 1]) {
        const parsed = Number(process.argv[i + 1]);
        if (Number.isInteger(parsed) && parsed > 0) {
          cliPort = parsed;
        }
      } else if (arg.startsWith("--port=")) {
        const parsed = Number(arg.slice("--port=".length));
        if (Number.isInteger(parsed) && parsed > 0) {
          cliPort = parsed;
        }
      }
    }
    const port = cliPort || Number(process.env.PORT || SERVER_CONFIG.PORT || 3000);
    app.listen(port, "0.0.0.0", () => {
      console.log("=== Server Started Successfully ===");
      console.log(`Server running on http://0.0.0.0:${port}`);
      console.log(`Environment: ${process.env.NODE_ENV || "development"}`);
      console.log(
        `Database connection status: ${
          isDatabaseConnected ? "Connected" : "Mock / Disconnected"
        }`
      );
      console.log("=================================");
    });
  } catch (error) {
    console.error("Server initialization failed:", error);
    process.exit(1);
  }
}

const __serverFilename = fileURLToPath(import.meta.url);
const invokedAsMain =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(__serverFilename);

if (invokedAsMain && process.env.DISABLE_AUTO_LISTEN !== "true") {
  startServer().catch((error) => {
    console.error("Fatal error during server startup:", error);
    process.exit(1);
  });
}
