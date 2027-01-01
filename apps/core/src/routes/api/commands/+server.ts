import { json, error } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { z } from 'zod';

const key = 'chat-commands';
const command = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
    description: z.string().max(120),
    prompt: z
      .string()
      .max(32000)
      .refine((value) => !!value.trim())
  })
  .strict();
type Command = z.infer<typeof command>;
const headers = { 'cache-control': 'no-store' };

export async function GET() {
  return json((await (await memory()).getSetting<Command[]>(key)) ?? [], { headers });
}

export async function PUT({ request }) {
  const edit = z
    .object({ previous: command.optional(), next: command.optional() })
    .strict()
    .safeParse(await request.json());
  if (!edit.success) error(400, 'Check the command fields.');
  const { previous, next } = edit.data;
  if (!previous && !next) error(400, 'Choose a command.');
  const mem = await memory();
  const saved = (await mem.getSetting<Command[]>(key)) ?? [];
  const original = saved.find((c) => c.name === previous?.name);
  if (
    previous &&
    (!original ||
      original.prompt !== previous.prompt ||
      original.description !== previous.description)
  )
    error(409, 'This command has changed.');
  const updated = saved.filter((c) => c.name !== previous?.name);
  if (next) {
    if (updated.some((c) => c.name === next.name)) error(409, 'Choose another name.');
    updated.unshift(next);
  }
  await mem.setSetting(key, updated);
  return json(updated, { headers });
}
