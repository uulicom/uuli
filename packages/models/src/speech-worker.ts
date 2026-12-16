import { loadParakeet } from './parakeet.ts';
import type { SpeechRequest } from './speech.ts';

async function load(model: SpeechRequest['model']) {
  // Parakeet only needs ONNX Runtime. Keep the Transformers stack off its startup path.
  if (model.engine === 'parakeet') return loadParakeet(model.path);
  return (await import('./whisper.ts')).loadSpeechPipeline(model);
}

let active: { path: string; recognizer: Awaited<ReturnType<typeof load>> } | undefined;
let queue = Promise.resolve();

process.once('disconnect', () => process.exit(0));
process.on('message', ({ id, model, samples, hintUuli }: SpeechRequest) => {
  // A press, a preview and a final recording can arrive while the model loads.
  queue = queue.then(async () => {
    try {
      if (active?.path !== model.path) {
        const previous = active;
        active = undefined;
        await previous?.recognizer.dispose();
        active = { path: model.path, recognizer: await load(model) };
      }
      const text = samples ? await active.recognizer.run(samples, !!hintUuli, model.language) : '';
      process.send?.({ id, text });
    } catch {
      // Keep native errors and paths out of diagnostics.
      process.send?.({ id });
    }
  });
});
