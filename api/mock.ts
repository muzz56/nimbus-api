/** Mock downstream services over HTTP. vercel.json rewrites /api/mock/:path* here as ?path=. */
import { handleMock } from '../src/http/mock';
import { withCors } from '../src/plugins/cors';

const handle = withCors((request: Request) => handleMock(request, new URL(request.url).searchParams.get('path') ?? ''));

export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
