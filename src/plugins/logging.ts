import type { Plugin } from 'graphql-yoga';
import type { GraphQLContext } from '../graphql/context';
import { logger } from '../logger';

/** One structured log line per operation: name, type, duration, error codes. */
export function useOperationLogging(): Plugin<GraphQLContext> {
  return {
    onExecute({ args }) {
      const started = performance.now();
      const op = args.document.definitions.find((d: { kind: string }) => d.kind === 'OperationDefinition') as { operation?: string; name?: { value: string } } | undefined;
      return {
        onExecuteDone({ result }) {
          if (!result || Symbol.asyncIterator in (result as object)) return;
          const errors = (result as { errors?: { extensions?: { code?: string } }[] }).errors ?? [];
          const ctx = args.contextValue as GraphQLContext;
          (ctx.log ?? logger)[errors.length ? 'warn' : 'info'](
            {
              operation: op?.name?.value ?? 'anonymous',
              type: op?.operation,
              ms: Math.round(performance.now() - started),
              errors: errors.map((e) => e.extensions?.code ?? 'INTERNAL_SERVER_ERROR'),
              ip: ctx.ip,
            },
            'graphql operation',
          );
        },
      };
    },
    onSubscribe({ args }) {
      const op = args.document.definitions.find((d: { kind: string }) => d.kind === 'OperationDefinition') as { name?: { value: string } } | undefined;
      (args.contextValue as GraphQLContext).log?.info({ operation: op?.name?.value ?? 'anonymous', type: 'subscription' }, 'subscription started');
    },
  };
}
