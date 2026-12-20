import type { AgentChoice } from '@uuli/contract';
import { MAX_BYTES } from '../chats/attachments.ts';

// The CLIs can resolve a default model at launch. Use a conservative budget for
// unknown configurations. Don't assume every account gets the largest API window.
export function attachmentLimits({ cli, model = '' }: AgentChoice) {
  const largeClaude = /\[1m\]$|^claude-(?:opus|sonnet|fable|haiku)-5(?:-|$)/i.test(model);
  if (cli === 'claude')
    return {
      images: largeClaude ? 600 : 100,
      imageBytes: Math.floor(10_000_000 / 4) * 3, // 10 MB after base64
      context: largeClaude ? 1_000_000 : 200_000
    };
  if (cli === 'codex')
    return {
      images: 1500,
      imageBytes: MAX_BYTES,
      context: /^gpt-5\.[45](?:$|-(?:pro|codex)$)/.test(model) ? 272_000 : 128_000
    };
  return { images: Infinity, imageBytes: 25 * 1024 * 1024, context: 128_000 };
}

export type PictureSize = { width: number; height: number; bytes: number };

// Estimate before launch. Include the sealed conversation, not just file text.
// Leave space for CLI instructions, tool definitions, reasoning and the reply.
export function fitsChat(agent: AgentChoice, textBytes: number, pictures: PictureSize[]) {
  return textBytes <= availableTextBytes(agent, pictures);
}

export function availableTextBytes(agent: AgentChoice, pictures: PictureSize[]) {
  const limit = attachmentLimits(agent);
  if (pictures.length > limit.images) return -1;
  const patch = agent.cli === 'claude' ? 28 : 32;
  let tokens = 16_384;
  let bytes = 0;
  for (const p of pictures) {
    bytes += p.bytes;
    if (p.bytes > limit.imageBytes || bytes > MAX_BYTES) return -1;
    tokens += 128 + Math.ceil(p.width / patch) * Math.ceil(p.height / patch);
  }
  return (limit.context - tokens) * 3;
}
