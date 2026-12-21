import type { AgentChoice } from '@uuli/contract';
import { MAX_BYTES } from '../chats/attachments.ts';
import { providers } from '../chats/providers.ts';

export function attachmentLimits({ cli, model = '' }: AgentChoice) {
  const provider = providers[cli];
  return {
    images: provider.images(model),
    imageBytes: provider.imageBytes,
    context: provider.contextWindow(model)
  };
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
  const patch = providers[agent.cli].patch;
  let tokens = 16_384;
  let bytes = 0;
  for (const p of pictures) {
    bytes += p.bytes;
    if (p.bytes > limit.imageBytes || bytes > MAX_BYTES) return -1;
    tokens += 128 + Math.ceil(p.width / patch) * Math.ceil(p.height / patch);
  }
  return (limit.context - tokens) * 3;
}
