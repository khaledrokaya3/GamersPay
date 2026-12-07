import { z, type ZodTypeAny } from 'zod';
import { ErrorCode } from '../shared';
import { DomainError } from '../shared-kernel/domain-error';

export function parseBody<Schema extends ZodTypeAny>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Validation failed',
      400,
      parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
      })),
    );
  }
  return parsed.data;
}
