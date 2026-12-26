import { closePool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';

async function main() {
  await runMigrations();
  const counts = await seedDatabase();
  console.log(`Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes.`);
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
