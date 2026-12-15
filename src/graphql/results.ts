import { DomainRejection, gqlError, ServiceError } from '../errors';
import { validationError } from './validation';

/** Tags a value as a union member. Resolvers return these; __resolveType reads __typename. */
export const as = <T extends object>(typename: string, value: T) => ({ __typename: typename, ...value });

export function serviceUnavailable(e: ServiceError) {
  const g = e.toGraphQLError();
  return {
    __typename: 'ServiceUnavailableError',
    code: 'SERVICE_UNAVAILABLE',
    message: g.message,
    service: e.service.toUpperCase(),
    retryAfterSeconds: Number(g.extensions.retryAfterSeconds),
  };
}

/** Maps a business rejection to the matching UserError union member. */
export function rejectionToResult(e: DomainRejection): { __typename: string; [k: string]: unknown } {
  const d = e.details;
  switch (e.code) {
    case 'PAYMENT_DECLINED':
      return { __typename: 'PaymentDeclinedError', code: 'PAYMENT_DECLINED', message: e.message, declineCode: (d.declineCode as string) ?? null };
    case 'OUT_OF_STOCK':
      return { __typename: 'OutOfStockError', code: 'OUT_OF_STOCK', message: e.message, sku: String(d.sku ?? '') };
    case 'QUOTE_EXPIRED':
      return { __typename: 'QuoteExpiredError', code: 'QUOTE_EXPIRED', message: e.message, quoteId: d.quoteId, expiredAt: d.expiredAt };
    case 'INVALID_CODE':
      return { __typename: 'InvalidCodeError', code: 'INVALID_CODE', message: e.message, codeEntered: String(d.codeEntered ?? '') };
    case 'INVALID_CARD':
    case 'VALIDATION':
    case 'INVALID_INPUT':
      return validationError([{ field: String(d.field ?? 'input'), message: e.message }]);
    case 'NOT_ELIGIBLE':
    case 'TRADE_IN_EXPIRED':
    default:
      return { __typename: 'NotEligibleError', code: e.code, message: e.message, reason: e.message };
  }
}

/**
 * Runs a mutation body and turns expected failures into union members.
 * If a failure has no place in this mutation's union, it becomes a GraphQLError instead,
 * so the response always matches the schema.
 */
export async function asResult<T>(allowed: string[], fn: () => Promise<T>): Promise<T | { __typename: string; [k: string]: unknown }> {
  try {
    return await fn();
  } catch (e) {
    // Not found is never a business outcome: it must not reveal whether the record exists.
    if (e instanceof DomainRejection && e.code === 'NOT_FOUND') throw gqlError('NOT_FOUND', e.message);
    let member: { __typename: string; [k: string]: unknown } | null = null;
    if (e instanceof ServiceError) member = serviceUnavailable(e);
    else if (e instanceof DomainRejection) member = rejectionToResult(e);
    if (!member) throw e;
    if (allowed.includes(member.__typename)) return member;
    if (e instanceof ServiceError) throw e.toGraphQLError();
    throw gqlError(e instanceof DomainRejection && e.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'BAD_USER_INPUT', String(member.message), { reason: member.code });
  }
}

/** For queries and non-union mutations: map downstream failures to GraphQL errors. */
export async function orThrow<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ServiceError) throw e.toGraphQLError();
    if (e instanceof DomainRejection) throw gqlError(e.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'BAD_USER_INPUT', e.message, { reason: e.code, ...e.details });
    throw e;
  }
}

export const reject = (code: string, message: string, details: Record<string, unknown> = {}) => new DomainRejection(code, message, details);
