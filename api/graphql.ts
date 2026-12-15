/** Vercel serverless function: GraphQL (POST), GraphiQL and SSE subscriptions (GET). */
import { getYoga } from '../src/yoga';

const handle = (request: Request) => getYoga().fetch(request);

export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
