// Switches built-in topics on, as a user who turned them on under Settings, Kept from your AI,
// has them saved. Every topic but secrets starts off, so a test of a topic's hold turns it on.
import type { Guardrail, SensitiveCategory } from '@uuli/contract';
import { BUILTIN_GUARDRAILS } from '@uuli/funnel';

type Saves = { saveGuardrail(g: Guardrail): Promise<void> };
type Queries = { db: { query(sql: string): Promise<unknown> } };

/** Saves each named topic's switch on, or every topic's when none is named. */
export async function topicsOn(mem: Saves, categories?: SensitiveCategory[]): Promise<void> {
  for (const b of BUILTIN_GUARDRAILS)
    if (!categories || categories.includes(b.category as SensitiveCategory))
      await mem.saveGuardrail({ ...b, enabled: true });
}

/** Forgets every saved topic switch, so each topic is back to its default. */
export async function topicsDefault(mem: Queries): Promise<void> {
  await mem.db.query(`delete from guardrails where builtin`);
}
