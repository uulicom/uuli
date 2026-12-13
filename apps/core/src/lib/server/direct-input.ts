import { looksSecret, looksLikeOneTimeCode, looksLikeAccessCode } from '@uuli/funnel';

/** Check uncut input before the prompt is built, including a label and value on separate lines. */
export function sensitiveInput(...parts: (string | undefined)[]) {
  const words = parts.filter(Boolean).join('\n');
  return [words, words.replace(/\s+/g, ' ')].some(
    (value) => looksSecret(value) || looksLikeOneTimeCode(value) || looksLikeAccessCode(value)
  );
}
