import { closePool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';

async function main() {
  const applied = await runMigrations();
  console.log(
    applied.length > 0
      ? `Applied migrations: ${applied.join(', ')}`
      : 'All migrations already applied.',
  );
}

main()
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
