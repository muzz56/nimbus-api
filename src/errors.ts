import { GraphQLError } from 'graphql';

/**
 * Error policy
 * - Expected business outcomes (declined card, expired quote, invalid code) are returned
 *   as members of a result union, so clients handle them with __typename like data.
 * - Everything else (auth, not found, rate limits, a downstream outage outside a union)
 *   is a GraphQLError with a stable extensions.code.
 */
export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'BAD_USER_INPUT'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'CONFLICT'
  | 'DEMO_ONLY'
  | 'INTERNAL_SERVER_ERROR';

export function gqlError(code: ErrorCode, message: string, extensions: Record<string, unknown> = {}) {
  return new GraphQLError(message, { extensions: { code, ...extensions } });
}

export const unauthenticated = () => gqlError('UNAUTHENTICATED', 'Sign in to continue.');
export const notFound = (what: string) => gqlError('NOT_FOUND', `${what} was not found.`);

export type ServiceName = 'payments' | 'esim' | 'porting' | 'inventory' | 'notifications';

export type ServiceErrorKind = 'timeout' | 'unavailable' | 'circuit_open' | 'bad_response';

/** A downstream call that failed after retries, or was short-circuited by the breaker. */
export class ServiceError extends Error {
  constructor(
    readonly service: ServiceName,
    readonly kind: ServiceErrorKind,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ServiceError';
  }

  toGraphQLError() {
    return gqlError('SERVICE_UNAVAILABLE', userMessageFor(this), {
      service: this.service,
      reason: this.kind.toUpperCase(),
      retryAfterSeconds: Math.ceil((this.retryAfterMs ?? 5000) / 1000),
    });
  }
}

const SERVICE_LABEL: Record<ServiceName, string> = {
  payments: 'Payments',
  esim: 'eSIM provisioning',
  porting: 'Number transfer',
  inventory: 'Device inventory',
  notifications: 'Notifications',
};

export function userMessageFor(e: ServiceError) {
  const label = SERVICE_LABEL[e.service];
  if (e.kind === 'circuit_open') return `${label} is temporarily unavailable. Please try again shortly.`;
  if (e.kind === 'timeout') return `${label} took too long to respond. Please try again.`;
  return `${label} is having trouble right now. Please try again.`;
}

/** Business rejection from a downstream service (4xx with a reason). Mapped to union members. */
export class DomainRejection extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'DomainRejection';
  }
}
