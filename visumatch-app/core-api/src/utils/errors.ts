export class AppError extends Error {
  public statusCode: number;
  public code: string;
  /** Optional machine-readable reason (e.g. LLM failure category). */
  public category?: string;

  constructor(statusCode: number, code: string, message: string, category?: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.category = category;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
