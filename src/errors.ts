export class IntegrationError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(message: string, code: string, retryable: boolean) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.retryable = retryable;
  }
}

export class PayloadValidationError extends IntegrationError {
  constructor(message: string) {
    super(message, "VALIDATION_ERROR", false);
  }
}

export class UpstreamPermanentError extends IntegrationError {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message, `HTTP_${statusCode}`, false);
    this.statusCode = statusCode;
  }
}

export class UpstreamTransientError extends IntegrationError {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message, statusCode ? `HTTP_${statusCode}` : "NETWORK_ERROR", true);
    this.statusCode = statusCode;
  }
}

export class UpstreamTimeoutError extends IntegrationError {
  constructor(timeoutMs: number) {
    super(`Request timed out after ${timeoutMs}ms`, "TIMEOUT", true);
  }
}
