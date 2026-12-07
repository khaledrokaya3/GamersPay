export class DomainError extends Error {
  override readonly name = 'DomainError';

  constructor(
    readonly errorCode: string,
    message: string,
    readonly statusCode: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export class SetupAlreadyCompleteError extends Error {
  override readonly name = 'SetupAlreadyCompleteError';

  constructor() {
    super('Setup already completed');
  }
}
