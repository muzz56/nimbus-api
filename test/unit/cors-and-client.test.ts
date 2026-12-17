import { gql } from '@apollo/client/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The package imports '@apollo/client', whose entry point needs React; Node tests use the core build.
vi.mock('@apollo/client', async () => await import('@apollo/client/core'));
import { createNimbusApolloClient, type Tokens } from '../../packages/client/src/apollo';
import { handleMock } from '../../src/http/mock';
import { withCors } from '../../src/plugins/cors';

const req = (origin = 'https://muzz56.github.io') => new Request('https://api.test/api/graphql', { method: 'POST', headers: { origin } });

describe('withCors at the function boundary', () => {
  it('turns an exception outside Yoga into a JSON 500 the browser can read', async () => {
    const res = await withCors(() => {
      throw new Error('database client failed to start');
    })(req());
    expect(res.status).toBe(500);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://muzz56.github.io');
    expect(await res.json()).toEqual({ errors: [{ message: 'Unexpected error.', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] });
  });

  it('adds headers to responses with immutable headers, and none for unknown origins', async () => {
    const immutable = Response.redirect('https://api.test/elsewhere', 302);
    const res = await withCors(() => immutable)(req('https://nimbus-my-account.vercel.app'));
    expect(res.status).toBe(302);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://nimbus-my-account.vercel.app');
    const evil = await withCors(() => new Response('{}', { status: 413 }))(req('https://evil.example'));
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    expect(evil.headers.get('vary')).toBe('Origin');
  });

  it('answers the card tokens preflight from the Activate frontend', async () => {
    const res = await handleMock(
      new Request('https://api.test/api/mock/payments/v1/tokens', {
        method: 'OPTIONS',
        headers: { origin: 'https://nimbus-activate.vercel.app', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
      }),
      'payments/v1/tokens',
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://nimbus-activate.vercel.app');
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    expect(res.headers.get('access-control-allow-headers')).toContain('content-type');
  });
});

describe('client package: refresh failures', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(refreshResponse: () => Response) {
    let stored: Tokens | null = { accessToken: 'old', refreshToken: 'r1' };
    const tokens = { get: () => stored, set: (t: Tokens) => void (stored = t), clear: () => void (stored = null) };
    const onSignedOut = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        if (String(body.query).includes('refreshSession')) return refreshResponse();
        return new Response(JSON.stringify({ errors: [{ message: 'Sign in again.', extensions: { code: 'UNAUTHENTICATED' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    const client = createNimbusApolloClient({ uri: 'https://api.test/api/graphql', tokens, realtime: 'poll', onSignedOut });
    const run = () => client.query({ query: gql`{ me { id } }`, fetchPolicy: 'no-cache', errorPolicy: 'all' });
    return { run, onSignedOut, tokens: () => stored };
  }

  it('passes the server reason to onSignedOut and clears the tokens', async () => {
    const t = setup(() => new Response(JSON.stringify({ data: null, errors: [{ message: 'ended', extensions: { code: 'UNAUTHENTICATED', reason: 'DEMO_SESSION_EXPIRED' } }] }), { status: 200 }));
    await t.run();
    expect(t.onSignedOut).toHaveBeenCalledWith('DEMO_SESSION_EXPIRED');
    expect(t.tokens()).toBeNull();
  });

  it('keeps the session when the refresh is rate limited', async () => {
    const t = setup(() => new Response('{}', { status: 429, headers: { 'retry-after': '5' } }));
    await t.run();
    expect(t.onSignedOut).not.toHaveBeenCalled();
    expect(t.tokens()).toEqual({ accessToken: 'old', refreshToken: 'r1' });
  });
});
