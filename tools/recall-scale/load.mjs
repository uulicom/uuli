import { grow, m } from './db.mjs';
try {
  await grow(Number(process.argv[3]));
} finally {
  await m.close();
}
process.exit(0);
