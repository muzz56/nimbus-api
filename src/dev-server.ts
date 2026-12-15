/** Local development server: GraphQL at /api/graphql, plus /api/health and /api/mock/*. */
import { createServer } from 'node:http';
import { createServerAdapter } from '@whatwg-node/server';
import { handleHealth } from './http/health';
import { handleMock } from './http/mock';
import { logger } from './logger';
import { getYoga } from './yoga';

const yoga = getYoga();
const port = Number(process.env.PORT || 4000);

const app = createServerAdapter(async (request: Request) => {
  const url = new URL(request.url);
  if (url.pathname === '/' ) return Response.redirect(new URL('/api/graphql', url), 302);
  if (url.pathname === '/api/health') return handleHealth();
  if (url.pathname.startsWith('/api/mock/')) return handleMock(request, url.pathname.slice('/api/mock/'.length));
  return yoga.fetch(request);
});

createServer(app).listen(port, () => logger.info(`Nimbus API ready at http://localhost:${port}/api/graphql`));
