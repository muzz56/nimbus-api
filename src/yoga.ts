import { blockFieldSuggestionsPlugin } from '@escape.tech/graphql-armor-block-field-suggestions';
import { costLimitPlugin } from '@escape.tech/graphql-armor-cost-limit';
import { maxAliasesPlugin } from '@escape.tech/graphql-armor-max-aliases';
import { maxDepthPlugin } from '@escape.tech/graphql-armor-max-depth';
import { maxTokensPlugin } from '@escape.tech/graphql-armor-max-tokens';
import { createSchema, createYoga, type YogaServerInstance } from 'graphql-yoga';
import { getServiceClients, type ServiceClients } from './adapters';
import { assertProductionConfig, getConfig } from './config';
import { getPrisma, type Db } from './db';
import { buildContext, type GraphQLContext } from './graphql/context';
import { resolvers } from './graphql/resolvers';
import { typeDefs } from './graphql/typeDefs';
import { logger } from './logger';
import { useCors } from './plugins/cors';
import { useOperationLogging } from './plugins/logging';
import { useRateLimit } from './plugins/rate-limit';
import { PostgresRateLimiter, type RateLimiter } from './plugins/rate-limiter';

export const schema = createSchema<GraphQLContext>({ typeDefs, resolvers: resolvers as never });

const PLAYGROUND_QUERY = `# Nimbus API playground. Fictional brand and data.
# 1. Run DemoUsers, then RequestCode with one of the emails.
# 2. Run Verify with the demoCode, copy accessToken into Headers:
#    { "Authorization": "Bearer <accessToken>" }
# 3. Run Me.

query DemoUsers { demoUsers { email description } plans { id name price { formatted } } }

mutation RequestCode { requestSignInCode(email: "jo@nimbus.example") { demoCode expiresAt } }

mutation Verify {
  verifySignInCode(email: "jo@nimbus.example", code: "000000") {
    __typename
    ... on AuthPayload { accessToken refreshToken customer { name } }
    ... on InvalidSignInCodeError { message attemptsLeft }
  }
}

query Me { me { name account { balance { formatted } subscriptions { phoneNumber plan { name } usage { data { used allowance unit } } } } } }
`;

export interface YogaOptions {
  db?: Db;
  clients?: ServiceClients;
  rateLimiter?: RateLimiter;
}

export function buildYoga(opts: YogaOptions = {}): YogaServerInstance<Record<string, unknown>, GraphQLContext> {
  const config = getConfig();
  if (config.isProduction) assertProductionConfig();
  const db = opts.db ?? getPrisma();
  const deps = { db, clients: opts.clients ?? getServiceClients(), rateLimiter: opts.rateLimiter ?? new PostgresRateLimiter(db) };

  return createYoga<Record<string, unknown>, GraphQLContext>({
    schema: schema as never,
    graphqlEndpoint: '/api/graphql',
    landingPage: false,
    graphiql: { title: 'Nimbus API', defaultQuery: PLAYGROUND_QUERY, shouldPersistHeaders: true },
    // CORS is handled by useCors() below (and withCors() around the Vercel function).
    cors: false,
    // Clients may send up to 10 operations in one POST (Apollo's BatchHttpLink), e.g. the queries
    // a screen fires right after sign-in. Each operation still goes through every limit below.
    batching: { limit: 10 },
    context: async (initial) => ({ ...initial, ...(await buildContext(deps, initial)) }),
    logging: {
      debug: (...a) => logger.debug(a.map(String).join(' ')),
      info: (...a) => logger.info(a.map(String).join(' ')),
      warn: (...a) => logger.warn(a.map(String).join(' ')),
      error: (...a) => logger.error(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')),
    },
    // Unexpected errors are masked (message "Unexpected error.") and logged with a request id.
    maskedErrors: { isDev: !config.isProduction },
    plugins: [
      useCors(),
      useRateLimit(deps.rateLimiter),
      maxTokensPlugin({ n: 3000 }),
      maxDepthPlugin({ n: config.graphqlMaxDepth, ignoreIntrospection: true, flattenFragments: true }),
      maxAliasesPlugin({ n: config.graphqlMaxAliases }),
      costLimitPlugin({ maxCost: config.graphqlMaxCost, objectCost: 2, scalarCost: 1, depthCostFactor: 1.5, ignoreIntrospection: true }),
      ...(config.isProduction ? [blockFieldSuggestionsPlugin()] : []),
      useOperationLogging(),
    ],
  });
}

let instance: ReturnType<typeof buildYoga> | undefined;
export const getYoga = () => (instance ??= buildYoga());
