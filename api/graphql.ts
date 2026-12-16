/** Vercel serverless function: GraphQL (POST), GraphiQL and SSE subscriptions (GET). */
import { withCors } from '../src/plugins/cors';
import { getYoga } from '../src/yoga';

// withCors: CORS headers on every response, including one from an exception outside Yoga.
const handle = withCors((request: Request) => getYoga().fetch(request));

export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
