import { NextFunction, Request, Response, Router } from "express";
import { SavingsGoalService } from "../services/savingsGoalService.js";
import { UpcomingExpenseService } from "../services/upcomingExpenseService.js";
import {
  RecurrenceFrequency,
  SavingsGoalStatus,
  SupportedCurrency,
  UpcomingExpenseStatus,
} from "../types/index.js";
import { DbPoolLike } from "../utils/dbTransaction.js";
import { isValidMonthKey } from "../utils/budgetPlan.js";
import { parseStrictCanonicalDate } from "../utils/upcomingExpenses.js";
import { isMockDatabasePool } from "../config/db.config.js";
import { SchemaVerificationResult, verifyDatabaseSchema } from "../db/migrate.js";
import {
  Stage4DomainError,
  Stage4ValidationError,
  mapDatabaseErrorToStage4Error,
} from "../utils/stage4Errors.js";
import { parsePositivePgInt4 } from "../utils/validation.js";
import {
  validateCreateContributionPayload,
  validateCreateRecurringRulePayload,
  validateCreateSavingsGoalPayload,
  validateCreateUpcomingExpensePayload,
  validatePayUpcomingExpensePayload,
  validateReversalPayload,
  validateUpdateRecurringRulePayload,
  validateUpdateSavingsGoalPayload,
  validateUpdateUpcomingExpensePayload,
} from "../utils/stage4Validation.js";

export interface Stage4AuthenticatedRequest extends Request {
  authUser?: {
    userId: number;
    email: string;
  };
}

export type Stage4AuthMiddleware = (
  req: Stage4AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => unknown;

const GOAL_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "completed",
  "archived",
]);
const EXPENSE_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "paid",
  "skipped",
  "cancelled",
]);
const SUPPORTED_CURRENCIES: ReadonlySet<string> = new Set([
  "NGN",
  "USD",
  "EUR",
  "GBP",
]);

export interface Stage4RouterOptions {
  shouldEnforceReadiness?: () => boolean;
  verifySchema?: () => Promise<SchemaVerificationResult>;
}

const STAGE4_NOT_READY_MESSAGE =
  "Stage 4 database schema is not ready (migrations 008-010 required). Run migrations before using Stage 4 endpoints.";

export function createStage4ReadinessMiddleware(
  dbPool: DbPoolLike,
  options: Stage4RouterOptions = {}
) {
  let verifiedReady = false;
  let inFlightCheck: Promise<{ ready: boolean; message: string }> | null = null;

  const shouldEnforce = () => {
    if (options.shouldEnforceReadiness) {
      return options.shouldEnforceReadiness();
    }
    return (
      process.env.ENABLE_STAGE4_ROUTES !== "false" &&
      !isMockDatabasePool(dbPool)
    );
  };

  const runVerification = async (): Promise<{ ready: boolean; message: string }> => {
    if (options.verifySchema) {
      const status = await options.verifySchema();
      return {
        ready: Boolean(status.readyForStage4),
        message: STAGE4_NOT_READY_MESSAGE,
      };
    }

    const client = await dbPool.connect();
    try {
      const status = await verifyDatabaseSchema(client);
      return {
        ready: Boolean(status.readyForStage4),
        message: STAGE4_NOT_READY_MESSAGE,
      };
    } finally {
      client.release();
    }
  };

  return async (_req: Request, res: Response, next: NextFunction) => {
    if (!shouldEnforce()) {
      return next();
    }

    if (verifiedReady) {
      return next();
    }

    try {
      if (!inFlightCheck) {
        const checkPromise = runVerification().finally(() => {
          if (inFlightCheck === checkPromise) {
            inFlightCheck = null;
          }
        });
        inFlightCheck = checkPromise;
      }
      const outcome = await inFlightCheck;
      if (!outcome.ready) {
        return res.status(503).json({
          message: outcome.message,
          error_code: "stage4_schema_not_ready",
        });
      }
      verifiedReady = true;
      return next();
    } catch (err) {
      console.error("Stage 4 schema readiness check failed:", err);
      return res.status(503).json({
        message: STAGE4_NOT_READY_MESSAGE,
        error_code: "stage4_schema_not_ready",
      });
    }
  };
}

function getAuthenticatedUserId(req: Stage4AuthenticatedRequest): number | null {
  return parsePositivePgInt4(req.authUser?.userId);
}

function parsePositiveIntParam(raw: unknown, label: string): number {
  const parsed = parsePositivePgInt4(raw);
  if (!parsed) {
    throw new Stage4ValidationError(`Invalid ${label}`);
  }
  return parsed;
}

function handleStage4Error(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof Stage4DomainError) {
    return res.status(err.statusCode).json({
      message: err.message,
      error_code: err.errorCode,
    });
  }
  const mapped = mapDatabaseErrorToStage4Error(err);
  if (mapped) {
    return res.status(mapped.statusCode).json({
      message: mapped.message,
      error_code: mapped.errorCode,
    });
  }
  console.error(`${fallbackMessage}:`, err);
  return res.status(500).json({ message: fallbackMessage });
}

export function createStage4Router(
  dbPool: DbPoolLike,
  requireAuth: Stage4AuthMiddleware,
  options: Stage4RouterOptions = {}
): Router {
  const router = Router();
  const savingsGoalService = new SavingsGoalService(dbPool);
  const upcomingExpenseService = new UpcomingExpenseService(dbPool);

  router.use(requireAuth);
  router.use(createStage4ReadinessMiddleware(dbPool, options));

  // ============================================================================
  // Savings Goals
  // ============================================================================

  router.get(
    "/savings-goals",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        let status: SavingsGoalStatus | undefined;
        if (req.query.status !== undefined) {
          const rawStatus = String(req.query.status).trim();
          if (!GOAL_STATUSES.has(rawStatus)) {
            return res.status(400).json({
              message: "status must be one of: active, completed, archived",
            });
          }
          status = rawStatus as SavingsGoalStatus;
        }

        const includeArchived =
          req.query.include_archived === "false" ? false : true;

        const items = await savingsGoalService.listGoals(userId, {
          status,
          includeArchived,
        });
        return res.status(200).json({ goals: items });
      } catch (err) {
        return handleStage4Error(res, err, "Failed to fetch savings goals");
      }
    }
  );

  router.get(
    "/savings-goals/summary",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        let displayCurrency: SupportedCurrency | undefined;
        if (req.query.display_currency !== undefined) {
          const normalized = String(req.query.display_currency)
            .trim()
            .toUpperCase();
          if (!SUPPORTED_CURRENCIES.has(normalized)) {
            return res.status(400).json({
              message: "display_currency must be one of: NGN, USD, EUR, GBP",
            });
          }
          displayCurrency = normalized as SupportedCurrency;
        }

        const includeArchivedInTotals =
          req.query.include_archived === "true";

        const summary = await savingsGoalService.getGoalsSummary(userId, {
          displayCurrency,
          includeArchivedInTotals,
        });
        return res.status(200).json({ summary });
      } catch (err) {
        return handleStage4Error(res, err, "Failed to summarize savings goals");
      }
    }
  );

  router.post(
    "/savings-goals",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        const validation = validateCreateSavingsGoalPayload(req.body);
        if (!validation.valid || !validation.data) {
          return res.status(400).json({
            message: validation.error || "Invalid savings goal payload",
          });
        }

        const created = await savingsGoalService.createGoal(
          userId,
          validation.data
        );
        return res.status(201).json(created);
      } catch (err) {
        return handleStage4Error(res, err, "Failed to create savings goal");
      }
    }
  );

  router.get(
    "/savings-goals/:id",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const goalId = parsePositiveIntParam(req.params.id, "savings goal ID");
        const overview = await savingsGoalService.getGoal(userId, goalId);
        return res.status(200).json(overview);
      } catch (err) {
        return handleStage4Error(res, err, "Failed to fetch savings goal");
      }
    }
  );

  const handleUpdateGoal = async (
    req: Stage4AuthenticatedRequest,
    res: Response
  ) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Authentication token required" });
      }
      const goalId = parsePositiveIntParam(req.params.id, "savings goal ID");

      const validation = validateUpdateSavingsGoalPayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid savings goal update payload",
        });
      }

      const updated = await savingsGoalService.updateGoal(
        userId,
        goalId,
        validation.data
      );
      return res.status(200).json(updated);
    } catch (err) {
      return handleStage4Error(res, err, "Failed to update savings goal");
    }
  };

  router.put("/savings-goals/:id", handleUpdateGoal);
  router.patch("/savings-goals/:id", handleUpdateGoal);

  router.post(
    "/savings-goals/:id/archive",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const goalId = parsePositiveIntParam(req.params.id, "savings goal ID");
        const archived = await savingsGoalService.archiveGoal(userId, goalId);
        return res.status(200).json(archived);
      } catch (err) {
        return handleStage4Error(res, err, "Failed to archive savings goal");
      }
    }
  );

  router.delete(
    "/savings-goals/:id",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const goalId = parsePositiveIntParam(req.params.id, "savings goal ID");
        await savingsGoalService.deleteGoal(userId, goalId);
        return res.status(200).json({ message: "Savings goal deleted successfully" });
      } catch (err) {
        return handleStage4Error(res, err, "Failed to delete savings goal");
      }
    }
  );

  router.get(
    "/savings-goals/:id/contributions",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const goalId = parsePositiveIntParam(req.params.id, "savings goal ID");
        const overview = await savingsGoalService.listContributions(
          userId,
          goalId
        );
        return res.status(200).json(overview);
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to fetch savings goal contributions"
        );
      }
    }
  );

  router.post(
    "/savings-goals/:id/contributions",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const goalId = parsePositiveIntParam(req.params.id, "savings goal ID");

        const validation = validateCreateContributionPayload(req.body);
        if (!validation.valid || !validation.data) {
          return res.status(400).json({
            message: validation.error || "Invalid contribution payload",
          });
        }

        const result = await savingsGoalService.addContribution(
          userId,
          goalId,
          validation.data
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleStage4Error(res, err, "Failed to record goal contribution");
      }
    }
  );

  router.post(
    "/savings-goals/:id/contributions/:contributionId/reverse",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const goalId = parsePositiveIntParam(req.params.id, "savings goal ID");
        const contributionId = parsePositiveIntParam(
          req.params.contributionId,
          "contribution ID"
        );

        const validation = validateReversalPayload(req.body);
        if (!validation.valid || !validation.data) {
          return res.status(400).json({
            message: validation.error || "Invalid reversal payload",
          });
        }

        const result = await savingsGoalService.reverseContribution(
          userId,
          goalId,
          contributionId,
          validation.data
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to reverse goal contribution"
        );
      }
    }
  );

  // ============================================================================
  // Upcoming Expenses
  // ============================================================================

  router.get(
    "/upcoming-expenses",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        let status: UpcomingExpenseStatus | undefined;
        if (req.query.status !== undefined) {
          const rawStatus = String(req.query.status).trim();
          if (!EXPENSE_STATUSES.has(rawStatus)) {
            return res.status(400).json({
              message: "status must be one of: pending, paid, skipped, cancelled",
            });
          }
          status = rawStatus as UpcomingExpenseStatus;
        }

        let recurrenceRuleId: number | undefined;
        if (req.query.recurrence_rule_id !== undefined) {
          recurrenceRuleId = parsePositiveIntParam(
            req.query.recurrence_rule_id,
            "recurrence_rule_id"
          );
        }

        const expenses = await upcomingExpenseService.listUpcomingExpenses(
          userId,
          { status, recurrenceRuleId }
        );
        return res.status(200).json({ upcoming_expenses: expenses });
      } catch (err) {
        return handleStage4Error(res, err, "Failed to fetch upcoming expenses");
      }
    }
  );

  router.get(
    "/upcoming-expenses/commitments",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        const rawMonth = req.query.month;
        if (typeof rawMonth !== "string" || !isValidMonthKey(rawMonth)) {
          return res.status(400).json({
            message: "Valid month query parameter (YYYY-MM) is required",
          });
        }

        const includeOverdue = req.query.include_overdue === "true";
        let referenceDate: string | undefined;
        if (req.query.reference_date !== undefined) {
          const parsed = parseStrictCanonicalDate(req.query.reference_date);
          if (!parsed) {
            return res.status(400).json({
              message: "reference_date must be a valid YYYY-MM-DD calendar date",
            });
          }
          referenceDate = parsed.key;
        } else if (includeOverdue) {
          referenceDate = new Date().toISOString().slice(0, 10);
        }

        let displayCurrency: SupportedCurrency | undefined;
        if (req.query.display_currency !== undefined) {
          const normalized = String(req.query.display_currency)
            .trim()
            .toUpperCase();
          if (!SUPPORTED_CURRENCIES.has(normalized)) {
            return res.status(400).json({
              message: "display_currency must be one of: NGN, USD, EUR, GBP",
            });
          }
          displayCurrency = normalized as SupportedCurrency;
        }

        const summary = await upcomingExpenseService.getMonthlyCommitments(
          userId,
          {
            monthKey: rawMonth.trim(),
            includeOverdue,
            referenceDate,
            displayCurrency,
          }
        );
        return res.status(200).json({ commitments: summary });
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to summarize monthly commitments"
        );
      }
    }
  );

  router.post(
    "/upcoming-expenses",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        const validation = validateCreateUpcomingExpensePayload(req.body);
        if (!validation.valid || !validation.data) {
          return res.status(400).json({
            message: validation.error || "Invalid upcoming expense payload",
          });
        }

        const created = await upcomingExpenseService.createUpcomingExpense(
          userId,
          validation.data
        );
        return res.status(201).json({ upcoming_expense: created });
      } catch (err) {
        return handleStage4Error(res, err, "Failed to create upcoming expense");
      }
    }
  );

  router.get(
    "/upcoming-expenses/:id",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const expenseId = parsePositiveIntParam(req.params.id, "upcoming expense ID");
        const expense = await upcomingExpenseService.getUpcomingExpense(
          userId,
          expenseId
        );
        return res.status(200).json({ upcoming_expense: expense });
      } catch (err) {
        return handleStage4Error(res, err, "Failed to fetch upcoming expense");
      }
    }
  );

  const handleUpdateUpcomingExpense = async (
    req: Stage4AuthenticatedRequest,
    res: Response
  ) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Authentication token required" });
      }
      const expenseId = parsePositiveIntParam(req.params.id, "upcoming expense ID");

      const validation = validateUpdateUpcomingExpensePayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid upcoming expense update payload",
        });
      }

      const updated = await upcomingExpenseService.updateUpcomingExpense(
        userId,
        expenseId,
        validation.data
      );
      return res.status(200).json({ upcoming_expense: updated });
    } catch (err) {
      return handleStage4Error(res, err, "Failed to update upcoming expense");
    }
  };

  router.put("/upcoming-expenses/:id", handleUpdateUpcomingExpense);
  router.patch("/upcoming-expenses/:id", handleUpdateUpcomingExpense);

  router.post(
    "/upcoming-expenses/:id/pay",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const expenseId = parsePositiveIntParam(req.params.id, "upcoming expense ID");

        const validation = validatePayUpcomingExpensePayload(req.body);
        if (!validation.valid || !validation.data) {
          return res.status(400).json({
            message: validation.error || "Invalid payment payload",
          });
        }

        const result = await upcomingExpenseService.payUpcomingExpense(
          userId,
          expenseId,
          validation.data
        );
        return res.status(200).json(result);
      } catch (err) {
        return handleStage4Error(res, err, "Failed to pay upcoming expense");
      }
    }
  );

  router.post(
    "/upcoming-expenses/:id/skip",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const expenseId = parsePositiveIntParam(req.params.id, "upcoming expense ID");
        const result = await upcomingExpenseService.skipUpcomingExpense(
          userId,
          expenseId
        );
        return res.status(200).json(result);
      } catch (err) {
        return handleStage4Error(res, err, "Failed to skip upcoming expense");
      }
    }
  );

  router.post(
    "/upcoming-expenses/:id/cancel",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const expenseId = parsePositiveIntParam(req.params.id, "upcoming expense ID");
        const cancelled = await upcomingExpenseService.cancelUpcomingExpense(
          userId,
          expenseId
        );
        return res.status(200).json({ upcoming_expense: cancelled });
      } catch (err) {
        return handleStage4Error(res, err, "Failed to cancel upcoming expense");
      }
    }
  );

  // ============================================================================
  // Recurring Expense Rules
  // ============================================================================

  router.get(
    "/recurring-expenses",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        let isActive: boolean | undefined;
        if (req.query.is_active !== undefined) {
          if (req.query.is_active === "true") isActive = true;
          else if (req.query.is_active === "false") isActive = false;
          else {
            return res.status(400).json({
              message: "is_active query parameter must be 'true' or 'false'",
            });
          }
        }

        const rules = await upcomingExpenseService.listRecurringRules(userId, {
          isActive,
        });
        return res.status(200).json({ recurring_rules: rules });
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to fetch recurring expense rules"
        );
      }
    }
  );

  router.post(
    "/recurring-expenses",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }

        const validation = validateCreateRecurringRulePayload(req.body);
        if (!validation.valid || !validation.data) {
          return res.status(400).json({
            message: validation.error || "Invalid recurring rule payload",
          });
        }

        const created = await upcomingExpenseService.createRecurringRule(
          userId,
          validation.data
        );
        return res.status(201).json(created);
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to create recurring expense rule"
        );
      }
    }
  );

  router.get(
    "/recurring-expenses/:id",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const ruleId = parsePositiveIntParam(req.params.id, "recurring rule ID");
        const detail = await upcomingExpenseService.getRecurringRule(
          userId,
          ruleId
        );
        return res.status(200).json(detail);
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to fetch recurring expense rule"
        );
      }
    }
  );

  const handleUpdateRecurringRule = async (
    req: Stage4AuthenticatedRequest,
    res: Response
  ) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Authentication token required" });
      }
      const ruleId = parsePositiveIntParam(req.params.id, "recurring rule ID");

      const validation = validateUpdateRecurringRulePayload(req.body);
      if (!validation.valid || !validation.data) {
        return res.status(400).json({
          message: validation.error || "Invalid recurring rule update payload",
        });
      }

      const updated = await upcomingExpenseService.updateRecurringRule(
        userId,
        ruleId,
        validation.data
      );
      return res.status(200).json({ rule: updated });
    } catch (err) {
      return handleStage4Error(
        res,
        err,
        "Failed to update recurring expense rule"
      );
    }
  };

  router.put("/recurring-expenses/:id", handleUpdateRecurringRule);
  router.patch("/recurring-expenses/:id", handleUpdateRecurringRule);

  router.post(
    "/recurring-expenses/:id/pause",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const ruleId = parsePositiveIntParam(req.params.id, "recurring rule ID");
        const rule = await upcomingExpenseService.pauseRecurringRule(
          userId,
          ruleId
        );
        return res.status(200).json({ rule });
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to pause recurring expense rule"
        );
      }
    }
  );

  router.post(
    "/recurring-expenses/:id/resume",
    async (req: Stage4AuthenticatedRequest, res: Response) => {
      try {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
          return res.status(401).json({ message: "Authentication token required" });
        }
        const ruleId = parsePositiveIntParam(req.params.id, "recurring rule ID");

        const body =
          req.body && typeof req.body === "object" && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};

        let nextDueDate: string | undefined;
        if (body.next_due_date !== undefined && body.next_due_date !== null) {
          const parsed = parseStrictCanonicalDate(body.next_due_date);
          if (!parsed) {
            return res.status(400).json({
              message: "next_due_date must be a valid YYYY-MM-DD calendar date",
            });
          }
          nextDueDate = parsed.key;
        }

        let referenceDate: string | undefined;
        if (body.reference_date !== undefined && body.reference_date !== null) {
          const parsed = parseStrictCanonicalDate(body.reference_date);
          if (!parsed) {
            return res.status(400).json({
              message: "reference_date must be a valid YYYY-MM-DD calendar date",
            });
          }
          referenceDate = parsed.key;
        }

        const result = await upcomingExpenseService.resumeRecurringRule(
          userId,
          ruleId,
          {
            next_due_date: nextDueDate,
            reference_date: referenceDate,
          }
        );
        return res.status(200).json(result);
      } catch (err) {
        return handleStage4Error(
          res,
          err,
          "Failed to resume recurring expense rule"
        );
      }
    }
  );

  return router;
}

export type { RecurrenceFrequency };
