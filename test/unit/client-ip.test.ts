import { afterEach, describe, expect, it } from 'vitest';
import { clientIp } from '../../src/graphql/context';
import { corsHeaders } from '../../src/plugins/cors';

const SECRET = 'test-proxy-secret-0123456789abcdef';
const EGRESS = '76.76.21.9';

const req = (headers: Record<string, string>) => new Request('https://api.test/api/graphql', { method: 'POST', headers: { 'x-forwarded-for': EGRESS, ...headers } });

describe('clientIp behind a trusted proxy', () => {
  afterEach(() => {
    delete process.env.NIMBUS_PROXY_SECRET;
  });

  it('uses x-nimbus-client-ip when the proxy secret matches', () => {
    process.env.NIMBUS_PROXY_SECRET = SECRET;
    expect(clientIp(req({ 'x-nimbus-proxy-secret': SECRET, 'x-nimbus-client-ip': '198.51.100.7' }))).toBe('198.51.100.7');
    expect(clientIp(req({ 'x-nimbus-proxy-secret': SECRET, 'x-nimbus-client-ip': ' 2001:db8::42 ' }))).toBe('2001:db8::42');
  });

  it('falls back to the forwarding headers on a wrong, missing or differently sized secret', () => {
    process.env.NIMBUS_PROXY_SECRET = SECRET;
    expect(clientIp(req({ 'x-nimbus-proxy-secret': 'wrong', 'x-nimbus-client-ip': '198.51.100.7' }))).toBe(EGRESS);
    expect(clientIp(req({ 'x-nimbus-proxy-secret': `${SECRET}x`, 'x-nimbus-client-ip': '198.51.100.7' }))).toBe(EGRESS);
    expect(clientIp(req({ 'x-nimbus-client-ip': '198.51.100.7' }))).toBe(EGRESS);
  });

  it('falls back when the visitor address is not an IP address', () => {
    process.env.NIMBUS_PROXY_SECRET = SECRET;
    for (const bad of ['', 'not-an-ip', '198.51.100.7, 10.0.0.1', '999.1.1.1', 'localhost'])
      expect(clientIp(req({ 'x-nimbus-proxy-secret': SECRET, 'x-nimbus-client-ip': bad }))).toBe(EGRESS);
  });

  it('ignores the headers entirely when NIMBUS_PROXY_SECRET is not set', () => {
    expect(clientIp(req({ 'x-nimbus-proxy-secret': SECRET, 'x-nimbus-client-ip': '198.51.100.7' }))).toBe(EGRESS);
    expect(clientIp(req({ 'x-nimbus-proxy-secret': '', 'x-nimbus-client-ip': '198.51.100.7' }))).toBe(EGRESS);
  });

  it('keeps the existing fallbacks', () => {
    const bare = (headers: Record<string, string>) => clientIp(new Request('https://api.test/', { headers }));
    expect(bare({ 'x-forwarded-for': '203.0.113.1, 10.0.0.1' })).toBe('203.0.113.1');
    expect(bare({ 'x-real-ip': '203.0.113.2' })).toBe('203.0.113.2');
    expect(bare({ 'cf-connecting-ip': '203.0.113.3' })).toBe('203.0.113.3');
    expect(bare({})).toBe('unknown');
  });

  it('never approves the proxy headers for browsers', () => {
    const preflight = new Request('https://api.test/api/graphql', {
      method: 'OPTIONS',
      headers: { origin: 'https://nimbus-activate.vercel.app', 'access-control-request-headers': 'content-type, x-nimbus-proxy-secret, X-Nimbus-Client-IP, x-trace-id' },
    });
    const allowed = corsHeaders(preflight)['access-control-allow-headers'];
    expect(allowed).toContain('x-trace-id');
    expect(allowed).not.toContain('x-nimbus');
  });
});
