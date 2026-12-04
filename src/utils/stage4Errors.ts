export type Stage4ErrorCode =
  | "validation_error"
  | "not_found"
  | "conflict"
  | "unprocessable_entity"
  | "forbidden"
  | "goal_archived"
  | "goal_completed"
  | "goal_has_contributions"
  | "insufficient_balance"
  | "duplicate_reversal"
  | "invalid_reversal"
  | "fx_confirmation_required"
  | "invalid_fx_rate"
  | "zero_converted_amount"
  | "currency_immutable"
  | "occurrence_already_settled"
  | "inactive_rule"
  | "duplicate_occurrence"
  | "stage4_schema_not_ready";

export class Stage4DomainError extends Error {
  readonly statusCode: number;
  readonly errorCode: Stage4ErrorCode;

  constructor(
    message: string,
    statusCode: number,
    errorCode: Stage4ErrorCode = "validation_error"
  ) {
    super(message);
    this.name = "Stage4DomainError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export class Stage4ValidationError extends Stage4DomainError {
  constructor(message: string, errorCode: Stage4ErrorCode = "validation_error") {
    super(message, 400, errorCode);
    this.name = "Stage4ValidationError";
  }
}

export class Stage4NotFoundError extends Stage4DomainError {
  constructor(message = "Resource not found") {
    super(message, 404, "not_found");
    this.name = "Stage4NotFoundError";
  }
}

export class Stage4ConflictError extends Stage4DomainError {
  constructor(message: string, errorCode: Stage4ErrorCode = "conflict") {
    super(message, 409, errorCode);
    this.name = "Stage4ConflictError";
  }
}

export class Stage4UnprocessableError extends Stage4DomainError {
  constructor(
    message: string,
    errorCode: Stage4ErrorCode = "unprocessable_entity"
  ) {
    super(message, 422, errorCode);
    this.name = "Stage4UnprocessableError";
  }
}

export class Stage4ServiceUnavailableError extends Stage4DomainError {
  constructor(
    message = "Stage 4 database schema is not ready. Run migrations 008-010 before accessing Stage 4 endpoints.",
    errorCode: Stage4ErrorCode = "stage4_schema_not_ready"
  ) {
    super(message, 503, errorCode);
    this.name = "Stage4ServiceUnavailableError";
  }
}

/**
 * Safely map PostgreSQL SQLSTATE error codes to safe domain errors without leaking SQL internals.
 */
export function mapDatabaseErrorToStage4Error(err: unknown): Stage4DomainError | null {
  if (!err || typeof err !== "object") {
    return null;
  }
  const pgErr = err as { code?: unknown; constraint?: unknown };
  const code = typeof pgErr.code === "string" ? pgErr.code : "";
  const constraint = typeof pgErr.constraint === "string" ? pgErr.constraint : "";

  if (code === "23505") {
    if (constraint === "uq_goal_contributions_reversed_id") {
      return new Stage4ConflictError(
        "This contribution has already been reversed.",
        "duplicate_reversal"
      );
    }
    if (constraint === "uq_upcoming_expenses_rule_due_date") {
      return new Stage4ConflictError(
        "An occurrence already exists for this recurring rule and due date.",
        "duplicate_occurrence"
      );
    }
    return new Stage4ConflictError("A conflicting record already exists.");
  }

  if (code === "23503") {
    if (constraint === "fk_goal_contrib_goal_owner_currency") {
      return new Stage4ConflictError(
        "Cannot delete or change currency of a savings goal that has contribution history.",
        "goal_has_contributions"
      );
    }
    return new Stage4ConflictError("Operation violates a related record constraint.");
  }

  if (code === "23001") {
    return new Stage4ConflictError(
      "Savings goal contributions are append-only; record a reversal entry instead."
    );
  }

  if (code === "23514") {
    return new Stage4ValidationError("Request violates database validation constraints.");
  }

  if (code === "22003") {
    return new Stage4ValidationError("Numeric value is out of supported database range.");
  }

  if (code === "22007") {
    return new Stage4ValidationError("Invalid date or timestamp format.");
  }

  if (code === "22008") {
    return new Stage4ValidationError("Date or timestamp value is out of supported range.");
  }

  if (code === "42P01" || code === "42703") {
    return new Stage4ServiceUnavailableError(
      "Stage 4 database schema is incomplete or missing required migrations (008-010). Run migrations before accessing Stage 4 endpoints.",
      "stage4_schema_not_ready"
    );
  }

  return null;
}
