import { execSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';

/** Migrates the test database, empties it and seeds the catalogue and demo users. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL || 'postgresql://nimbus:nimbus@localhost:5544/nimbus_test';
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
  const db = new PrismaClient({ datasources: { db: { url } } });
  const tables = await db.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  process.env.DATABASE_URL = url;
  const { seedAll } = await import('../../src/domain/demo.js');
  await seedAll(db);
  await db.$disconnect();
}
