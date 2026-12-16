/**
 * Reference Apollo Client (v3.14) setup for Nimbus API, shared by web and React Native.
 * Copy it into a frontend, or import it if you consume this package.
 *
 *  - Bearer access token on every request, refreshed once on UNAUTHENTICATED (single flight).
 *    If the refresh is refused, onSignedOut gets the server's reason (e.g. DEMO_SESSION_EXPIRED:
 *    the demo sandbox ended, so a new sign-in gets a fresh copy). A refresh that fails for a
 *    transient reason (network, 429, 5xx) keeps the tokens and does not sign the user out.
 *  - Optional batching: `batch: true` sends the operations a screen fires together in one POST.
 *  - Subscriptions over SSE (graphql-sse). On React Native pass `sseFetch` from 'expo/fetch',
 *    which supports streamed responses; or set realtime: 'poll' to skip SSE entirely.
 */
import { ApolloClient, ApolloLink, HttpLink, InMemoryCache, Observable, fromPromise, split, type FetchResult, type Operation } from '@apollo/client';
import { BatchHttpLink } from '@apollo/client/link/batch-http';
import { setContext } from '@apollo/client/link/context';
import { onError } from '@apollo/client/link/error';
import { getMainDefinition } from '@apollo/client/utilities';
import { print } from 'graphql';
import { createClient, type Client } from 'graphql-sse';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/** Where the app keeps tokens: localStorage on web, expo-secure-store on React Native. */
export interface TokenStore {
  get(): Promise<Tokens | null> | Tokens | null;
  set(tokens: Tokens): Promise<void> | void;
  clear(): Promise<void> | void;
}

export interface NimbusClientOptions {
  /** e.g. https://nimbus-api-omega.vercel.app/api/graphql */
  uri: string;
  tokens: TokenStore;
  /** 'sse' (default) streams subscriptions; 'poll' disables them (use pollInterval instead). */
  realtime?: 'sse' | 'poll';
  /** fetch used for SSE. Browsers: global fetch. React Native: `import { fetch } from 'expo/fetch'`. */
  sseFetch?: typeof fetch;
  /**
   * Called when the refresh token is refused and the user must sign in again, with the server's
   * `extensions.reason` if it gave one: DEMO_SESSION_EXPIRED (demo sandbox ended) or
   * REFRESH_TOKEN_REUSED (a rotated token was presented again).
   */
  onSignedOut?: (reason?: string) => void;
  /** Batch operations issued in the same tick into one request (up to 10; the server's limit). */
  batch?: boolean;
}

/** The refresh token was refused (as opposed to a network or server hiccup). */
export class RefreshError extends Error {
  constructor(readonly reason?: string) {
    super('refresh failed');
  }
}

const REFRESH = `mutation RefreshSession($refreshToken: String!) { refreshSession(refreshToken: $refreshToken) { accessToken refreshToken } }`;

/** Apollo link that runs subscriptions through a graphql-sse client. */
export class SSELink extends ApolloLink {
  constructor(private readonly client: Client) {
    super();
  }
  override request(operation: Operation): Observable<FetchResult> {
    return new Observable((sink) =>
      this.client.subscribe(
        { ...operation, query: print(operation.query) },
        { next: (v) => sink.next(v as FetchResult), complete: () => sink.complete(), error: (e) => sink.error(e) },
      ),
    );
  }
}

export function createNimbusApolloClient(opts: NimbusClientOptions) {
  let refreshing: Promise<string | null> | null = null;

  /** One refresh at a time; concurrent 401s wait for the same promise. */
  const refresh = () =>
    (refreshing ??= (async () => {
      try {
        const current = await opts.tokens.get();
        if (!current?.refreshToken) return null;
        const res = await fetch(opts.uri, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: REFRESH, variables: { refreshToken: current.refreshToken } }),
        });
        // Rate limited or a server error: keep the session; the next request tries again.
        if (res.status === 429 || res.status >= 500) return null;
        const json = (await res.json()) as { data?: { refreshSession?: Tokens }; errors?: { extensions?: { reason?: string } }[] };
        const next = json.data?.refreshSession;
        if (!next) throw new RefreshError(json.errors?.[0]?.extensions?.reason);
        await opts.tokens.set(next);
        return next.accessToken;
      } catch (e) {
        if (!(e instanceof RefreshError)) return null; // network failure: keep the session
        await opts.tokens.clear();
        opts.onSignedOut?.(e.reason);
        return null;
      } finally {
        refreshing = null;
      }
    })());

  const auth = setContext(async (_, { headers }) => {
    const t = await opts.tokens.get();
    return { headers: { ...headers, ...(t ? { authorization: `Bearer ${t.accessToken}` } : {}) } };
  });

  const retryOnExpiredToken = onError(({ graphQLErrors, operation, forward }) => {
    const expired = graphQLErrors?.some((e) => e.extensions?.code === 'UNAUTHENTICATED');
    if (!expired || operation.getContext().retriedAuth) return;
    return fromPromise(refresh()).flatMap((token) => {
      if (!token) return Observable.of<FetchResult>({ errors: graphQLErrors });
      operation.setContext(({ headers = {} }: { headers?: Record<string, string> }) => ({
        retriedAuth: true,
        headers: { ...headers, authorization: `Bearer ${token}` },
      }));
      return forward(operation);
    });
  });

  const http: ApolloLink = opts.batch ? new BatchHttpLink({ uri: opts.uri, batchMax: 10, batchInterval: 10 }) : new HttpLink({ uri: opts.uri });
  let transport: ApolloLink = http;

  if (opts.realtime !== 'poll') {
    const sse = createClient({
      url: opts.uri,
      fetchFn: opts.sseFetch,
      retryAttempts: 2,
      headers: async () => {
        const t = await opts.tokens.get();
        return t ? { authorization: `Bearer ${t.accessToken}` } : ({} as Record<string, string>);
      },
    });
    transport = split(
      ({ query }) => {
        const def = getMainDefinition(query);
        return def.kind === 'OperationDefinition' && def.operation === 'subscription';
      },
      new SSELink(sse),
      http,
    );
  }

  return new ApolloClient({
    link: ApolloLink.from([retryOnExpiredToken, auth, transport]),
    cache: new InMemoryCache({
      typePolicies: {
        // Money and usage values are value objects without ids.
        Money: { keyFields: false },
        UsageMeter: { keyFields: false },
        PriceBreakdown: { keyFields: false },
      },
    }),
  });
}

/** Browser token store. Swap for expo-secure-store on React Native. */
export const localStorageTokens = (key = 'nimbus.tokens'): TokenStore => ({
  get: () => {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  },
  set: (t) => globalThis.localStorage?.setItem(key, JSON.stringify(t)),
  clear: () => globalThis.localStorage?.removeItem(key),
});

/** Client-generated idempotency key for submitActivation, placeUpgradeOrder, addFunds, etc. */
export const newIdempotencyKey = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
