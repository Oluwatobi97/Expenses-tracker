import { NextFunction, Request, Response, Router } from "express";
import { LoanService } from "../services/loanService.js";
import { DbPoolLike } from "../utils/dbTransaction.js";
import { LoanStatus, LoanType, SupportedCurrency } from "../types/index.js";
import { Stage4DomainError } from "../utils/stage4Errors.js";
import { parsePositivePgInt4 } from "../utils/validation.js";

interface AuthenticatedRequest extends Request {
  authUser?: {
    userId: number;
    email: string;
  };
}

export function createLoanRouter(dbPool: DbPoolLike): Router {
  const router = Router();
  const loanService = new LoanService(dbPool);

  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser || typeof req.authUser.userId !== "number") {
      return res.status(401).json({ error: "Authentication required" });
    }
    next();
  };

  router.use(requireAuth);

  // GET /api/loans
  router.get("/", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.authUser!.userId;
      const loanType = req.query.loan_type ? (String(req.query.loan_type) as LoanType) : undefined;
      const status = req.query.status ? (String(req.query.status) as LoanStatus) : undefined;

      const loans = await loanService.listLoans(userId, { loanType, status });
      return res.status(200).json({ loans });
    } catch (err) {
      if (err instanceof Stage4DomainError) {
        return res.status(err.statusCode).json({ error: err.message, errorCode: err.errorCode });
      }
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to list loans" });
    }
  });

  // POST /api/loans
  router.post("/", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.authUser!.userId;
      const body = req.body || {};

      const loanType = body.loan_type;
      const principalAmount = Number(body.principal_amount);

      if (!loanType || (loanType !== "received" && loanType !== "given")) {
        return res.status(400).json({ error: "loan_type must be 'received' or 'given'." });
      }
      if (!Number.isFinite(principalAmount) || principalAmount <= 0) {
        return res.status(400).json({ error: "principal_amount must be greater than zero." });
      }

      const result = await loanService.createLoan(userId, {
        loan_type: loanType,
        counterparty_name: body.counterparty_name ?? null,
        principal_amount: principalAmount,
        currency: body.currency ? (String(body.currency).toUpperCase() as SupportedCurrency) : "NGN",
        interest_rate: body.interest_rate !== undefined ? Number(body.interest_rate) : 0,
        start_date: body.start_date ? String(body.start_date) : undefined,
        due_date: body.due_date ?? null,
        notes: body.notes ?? null,
        record_transaction: Boolean(body.record_transaction),
      });

      return res.status(201).json(result);
    } catch (err) {
      if (err instanceof Stage4DomainError) {
        return res.status(err.statusCode).json({ error: err.message, errorCode: err.errorCode });
      }
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to create loan" });
    }
  });

  // GET /api/loans/:id
  router.get("/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.authUser!.userId;
      const loanId = parsePositivePgInt4(req.params.id);
      if (loanId === null) {
        return res.status(400).json({ error: "Invalid loan ID" });
      }

      const detail = await loanService.getLoanDetail(loanId, userId);
      return res.status(200).json(detail);
    } catch (err) {
      if (err instanceof Stage4DomainError) {
        return res.status(err.statusCode).json({ error: err.message, errorCode: err.errorCode });
      }
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to get loan detail" });
    }
  });

  // PATCH /api/loans/:id
  router.patch("/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.authUser!.userId;
      const loanId = parsePositivePgInt4(req.params.id);
      if (loanId === null) {
        return res.status(400).json({ error: "Invalid loan ID" });
      }

      const body = req.body || {};
      const updated = await loanService.updateLoan(loanId, userId, {
        counterparty_name: body.counterparty_name !== undefined ? body.counterparty_name : undefined,
        due_date: body.due_date !== undefined ? body.due_date : undefined,
        interest_rate: body.interest_rate !== undefined ? Number(body.interest_rate) : undefined,
        status: body.status !== undefined ? (body.status as LoanStatus) : undefined,
        notes: body.notes !== undefined ? body.notes : undefined,
      });

      return res.status(200).json(updated);
    } catch (err) {
      if (err instanceof Stage4DomainError) {
        return res.status(err.statusCode).json({ error: err.message, errorCode: err.errorCode });
      }
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to update loan" });
    }
  });

  // POST /api/loans/:id/repayments
  router.post("/:id/repayments", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.authUser!.userId;
      const loanId = parsePositivePgInt4(req.params.id);
      if (loanId === null) {
        return res.status(400).json({ error: "Invalid loan ID" });
      }

      const body = req.body || {};
      const amount = Number(body.amount);
      const principalPortion = Number(body.principal_portion);
      const interestPortion = Number(body.interest_portion);

      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ error: "amount must be greater than zero." });
      }
      if (!Number.isFinite(principalPortion) || principalPortion < 0) {
        return res.status(400).json({ error: "principal_portion cannot be negative." });
      }
      if (!Number.isFinite(interestPortion) || interestPortion < 0) {
        return res.status(400).json({ error: "interest_portion cannot be negative." });
      }

      const result = await loanService.createRepayment(loanId, userId, {
        amount,
        principal_portion: principalPortion,
        interest_portion: interestPortion,
        occurred_on: body.occurred_on ? String(body.occurred_on) : undefined,
        note: body.note ?? null,
        record_transaction: Boolean(body.record_transaction),
      });

      return res.status(201).json(result);
    } catch (err) {
      if (err instanceof Stage4DomainError) {
        return res.status(err.statusCode).json({ error: err.message, errorCode: err.errorCode });
      }
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to record repayment" });
    }
  });

  // POST /api/loans/:id/repayments/:repaymentId/reverse
  router.post("/:id/repayments/:repaymentId/reverse", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.authUser!.userId;
      const loanId = parsePositivePgInt4(req.params.id);
      const repaymentId = parsePositivePgInt4(req.params.repaymentId);

      if (loanId === null || repaymentId === null) {
        return res.status(400).json({ error: "Invalid loan ID or repayment ID" });
      }

      const result = await loanService.reverseRepayment(loanId, repaymentId, userId);
      return res.status(200).json(result);
    } catch (err) {
      if (err instanceof Stage4DomainError) {
        return res.status(err.statusCode).json({ error: err.message, errorCode: err.errorCode });
      }
      return res.status(500).json({ error: err instanceof Error ? err.message : "Failed to reverse repayment" });
    }
  });
  return router;
}
