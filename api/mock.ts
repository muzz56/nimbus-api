/** Mock downstream services over HTTP. vercel.json rewrites /api/mock/:path* here as ?path=. */
import { handleMock } from '../src/http/mock';

const handle = (request: Request) => handleMock(request, new URL(request.url).searchParams.get('path') ?? '');

export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
