import { handleHealth } from '../src/http/health';
import { withCors } from '../src/plugins/cors';

export const GET = withCors(() => handleHealth());
