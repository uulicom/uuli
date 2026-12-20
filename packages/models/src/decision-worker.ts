import { loadDecision } from './decima.ts';

process.on('disconnect', () => process.exit(0));
const loading = loadDecision(process.argv[2]);
process.on('message', async ({ id, words }: { id: number; words: string }) => {
  try {
    const decide = await loading;
    process.send!({ id, score: await decide(words) });
  } catch {
    process.send!({ id, score: null });
  }
});
await loading;
process.send!({ ready: true });
