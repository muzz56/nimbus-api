// Vercel build: generate the Prisma client, apply migrations and seed the demo data.
// Migrations need a direct (unpooled) connection; Neon's integration provides one.
import { execSync } from 'node:child_process';

const run = (cmd, env = {}) => execSync(cmd, { stdio: 'inherit', env: { ...process.env, ...env } });

run('npx prisma generate');

if (!process.env.DATABASE_URL) {
  console.warn('DATABASE_URL is not set: skipping migrations and seed. Connect a Neon database, then redeploy.');
} else {
  const direct = process.env.DATABASE_URL_UNPOOLED || process.env.POSTGRES_URL_NON_POOLING || process.env.DATABASE_URL;
  run('npx prisma migrate deploy', { DATABASE_URL: direct });
  if (process.env.SKIP_SEED !== 'true') run('npx tsx prisma/seed.ts', { DATABASE_URL: direct });
}
run('npx tsc --noEmit');
