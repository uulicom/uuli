import { infer, type Input } from './inference.ts';

// Only fixed outcomes cross the pipe on failure. Native errors can include paths or text.
process.once('disconnect', () => process.exit(0));
process.on('message', async ({ id, input }: { id: number; input: Input }) => {
  try {
    const result = await infer(input);
    process.send?.({ id, result });
  } catch {
    process.send?.({ id, error: true });
  }
});
