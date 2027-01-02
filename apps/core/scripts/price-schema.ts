// Writes docs/price-catalog.v1.schema.json from the catalog's Zod schema. Format it with prettier.
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { catalogSchema } from '../src/lib/server/ai/prices.ts';

const file = new URL('../../../docs/price-catalog.v1.schema.json', import.meta.url);
writeFileSync(file, JSON.stringify(z.toJSONSchema(catalogSchema, { io: 'input' }), null, 2) + '\n');
