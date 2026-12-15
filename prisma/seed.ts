import { PrismaClient } from '@prisma/client';
import { seedAll } from '../src/domain/demo';

const db = new PrismaClient();

seedAll(db)
  .then(() => console.log('Seeded catalogue and demo customers (alex@, jo@, sam@nimbus.example).'))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
