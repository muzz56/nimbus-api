/**
 * Mock number-porting hub. A port goes SUBMITTED → VALIDATING → APPROVED → SCHEDULED →
 * COMPLETED, or is REJECTED with a reason during validation. Landlines take three times longer.
 * Fictional rules: numbers ending 0000 are not portable, account number 000000 does not
 * match, and transfer PIN 0000 is wrong.
 */
import { createService, fault, header, json, problem, shortId, stageAt, withIdempotency, type Route, type ServiceEnv } from './kit';

type PortStage = 'SUBMITTED' | 'VALIDATING' | 'APPROVED' | 'SCHEDULED' | 'COMPLETED' | 'REJECTED';

const OK: [number, PortStage][] = [
  [0, 'SUBMITTED'],
  [3_000, 'VALIDATING'],
  [8_000, 'APPROVED'],
  [12_000, 'SCHEDULED'],
  [20_000, 'COMPLETED'],
];
const REJECTED: [number, PortStage][] = [
  [0, 'SUBMITTED'],
  [3_000, 'VALIDATING'],
  [8_000, 'REJECTED'],
];

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '');

export function eligibility(phoneNumber: string): { eligible: boolean; reason: string | null } {
  const d = digits(phoneNumber);
  if (d.length !== 10) return { eligible: false, reason: 'Enter a 10-digit phone number.' };
  if (d.endsWith('0000')) return { eligible: false, reason: 'This number is not eligible for transfer. It is not active with the current provider.' };
  return { eligible: true, reason: null };
}

function view(job: { id: string; kind: string; phoneNumber: string; outcome: string; rejectReason: string | null; createdAt: Date }, env: ServiceEnv) {
  const timeline = job.outcome === 'REJECT' ? REJECTED : OK;
  const slow = job.kind === 'LANDLINE' ? 3 : 1;
  const { stage } = stageAt(timeline.map(([at, s]) => [at * slow, s] as [number, PortStage]), job.createdAt, env);
  const scheduledFor = new Date(job.createdAt.getTime() + 20_000 * slow * env.scale).toISOString();
  return {
    jobId: job.id,
    status: stage,
    rejectReason: stage === 'REJECTED' ? job.rejectReason : null,
    scheduledFor: job.outcome === 'REJECT' ? null : scheduledFor,
  };
}

const routes: Route[] = [
  [
    'POST',
    /^\/v1\/eligibility$/,
    async (req) => json(200, eligibility(String((req.body as { phoneNumber?: string })?.phoneNumber ?? ''))),
  ],
  [
    'POST',
    /^\/v1\/ports$/,
    async (req, _p, env) =>
      withIdempotency(env, 'porting:port', header(req, 'idempotency-key'), async () => {
        const b = (req.body ?? {}) as Record<string, string>;
        const elig = eligibility(b.phoneNumber);
        if (!elig.eligible) return problem(422, 'not_eligible', elig.reason!);
        let rejectReason: string | null = null;
        if (/^0+$/.test(digits(b.accountNumber))) rejectReason = 'The account number does not match the current provider’s records.';
        else if (digits(b.pin) === '0000') rejectReason = 'The transfer PIN is incorrect. Ask your current provider for a new one.';
        else if (fault(req) === 'REJECT') rejectReason = 'The current provider rejected the request (demo fault).';
        const job = await env.db.svcPortJob.create({
          data: {
            id: shortId('prt'),
            kind: b.kind === 'LANDLINE' ? 'LANDLINE' : 'MOBILE',
            phoneNumber: digits(b.phoneNumber),
            outcome: rejectReason ? 'REJECT' : 'OK',
            rejectReason,
          },
        });
        return json(202, view(job, env));
      }),
  ],
  [
    'GET',
    /^\/v1\/ports\/([^/]+)$/,
    async (_req, [id], env) => {
      const job = await env.db.svcPortJob.findUnique({ where: { id } });
      return job ? json(200, view(job, env)) : problem(404, 'port_not_found', 'Unknown port request.');
    },
  ],
];

export const portingService = createService('porting', routes);
