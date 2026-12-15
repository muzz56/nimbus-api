/**
 * Mock eSIM provisioning platform (an SM-DP+ stand-in). Profiles move through
 * REQUESTED → DOWNLOADING → INSTALLED, or FAILED, on a clock: nothing runs in the
 * background, so this works on serverless. Status is computed whenever it is read.
 */
import { randomBytes } from 'node:crypto';
import { createService, fault, header, json, luhnCheckDigit, problem, shortId, stageAt, withIdempotency, type Route, type ServiceEnv } from './kit';

type EsimStage = 'REQUESTED' | 'DOWNLOADING' | 'INSTALLED' | 'FAILED';

const OK_TIMELINE: [number, EsimStage][] = [
  [0, 'REQUESTED'],
  [3_000, 'DOWNLOADING'],
  [10_000, 'INSTALLED'],
];
const FAIL_TIMELINE: [number, EsimStage][] = [
  [0, 'REQUESTED'],
  [3_000, 'DOWNLOADING'],
  [8_000, 'FAILED'],
];

export function fictionalIccid() {
  // 89 = telecom, 999 = a country code reserved for testing, then random digits + Luhn.
  const body = `89999${Array.from({ length: 14 }, () => Math.floor(Math.random() * 10)).join('')}`;
  return body + luhnCheckDigit(body);
}

function view(job: { id: string; iccid: string; activationCode: string; outcome: string; failureReason: string | null; createdAt: Date }, env: ServiceEnv) {
  const { stage, index } = stageAt(job.outcome === 'FAIL' ? FAIL_TIMELINE : OK_TIMELINE, job.createdAt, env);
  const timeline = job.outcome === 'FAIL' ? FAIL_TIMELINE : OK_TIMELINE;
  return {
    jobId: job.id,
    iccid: job.iccid,
    activationCode: job.activationCode,
    status: stage,
    failureReason: stage === 'FAILED' ? job.failureReason : null,
    progress: Math.round((index / (timeline.length - 1)) * 100),
    updatedAt: new Date(job.createdAt.getTime() + timeline[index][0] * env.scale).toISOString(),
  };
}

const routes: Route[] = [
  [
    'POST',
    /^\/v1\/profiles$/,
    async (req, _p, env) =>
      withIdempotency(env, 'esim:profile', header(req, 'idempotency-key'), async () => {
        const fail = fault(req) === 'REJECT';
        const job = await env.db.svcEsimJob.create({
          data: {
            id: shortId('esj'),
            iccid: fictionalIccid(),
            activationCode: `LPA:1$smdp.nimbus.example$${randomBytes(8).toString('hex').toUpperCase()}`,
            outcome: fail ? 'FAIL' : 'OK',
            failureReason: fail ? 'The phone lost its connection while downloading the eSIM profile.' : null,
          },
        });
        return json(202, view(job, env));
      }),
  ],
  [
    'GET',
    /^\/v1\/profiles\/([^/]+)$/,
    async (_req, [id], env) => {
      const job = await env.db.svcEsimJob.findUnique({ where: { id } });
      return job ? json(200, view(job, env)) : problem(404, 'profile_not_found', 'Unknown eSIM job.');
    },
  ],
  [
    'POST',
    /^\/v1\/profiles:batchGet$/,
    async (req, _p, env) => {
      const ids = ((req.body as { ids?: string[] })?.ids ?? []).slice(0, 100);
      const jobs = await env.db.svcEsimJob.findMany({ where: { id: { in: ids } } });
      return json(200, { items: jobs.map((j) => view(j, env)) });
    },
  ],
];

export const esimService = createService('esim', routes);
