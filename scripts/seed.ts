import { closePool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { ensureSeeded, seedDatabase } from '../src/db/seed.js';

async function main() {
  await runMigrations();
  const force = process.argv.includes('--force');
  if (force) {
    const counts = await seedDatabase();
    console.log(`Force-seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes.`);
    return;
  }
  const counts = await ensureSeeded();
  console.log(
    counts.seededNow
      ? `Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes.`
      : `Seed check skipped (${counts.restaurants} restaurants and ${counts.dishes} dishes already present).`,
  );
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
