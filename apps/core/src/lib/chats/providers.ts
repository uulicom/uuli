import type { AgentCli } from '@uuli/contract';
import { MAX_BYTES } from './attachments.ts';

// Chat transport and budgets known before a call. A CLI running on the Mac
// still sends prompts away. Locality is never inferred from a model name.
export interface ProviderCapabilities {
  transport: 'claude-sdk' | 'codex-app' | 'cli' | 'local-http';
  isLocal: boolean;
  supportsNativeWork: boolean;
  supportsThreadResume: boolean;
  supportsStructuredOutput: boolean;
  contextWindow(model: string): number;
  images(model: string): number;
  imageBytes: number;
  patch: number;
}

// Use conservative limits for unknown models and CLI-selected defaults.
const largeClaude = (model: string) =>
  /\[1m\]$|^claude-(?:opus|sonnet|fable|haiku)-5(?:-|$)/i.test(model);

const local = {
  transport: 'local-http',
  isLocal: true,
  supportsNativeWork: false,
  supportsThreadResume: false,
  supportsStructuredOutput: true,
  contextWindow: () => 32_768,
  images: () => 20,
  imageBytes: 10 * 1024 * 1024,
  patch: 32
} as const;

export const providers = {
  claude: {
    transport: 'claude-sdk',
    isLocal: false,
    supportsNativeWork: true,
    supportsThreadResume: true,
    supportsStructuredOutput: true,
    contextWindow: (model) => (largeClaude(model) ? 1_000_000 : 200_000),
    images: (model) => (largeClaude(model) ? 600 : 100),
    imageBytes: Math.floor(10_000_000 / 4) * 3, // 10 MB after base64
    patch: 28
  },
  codex: {
    transport: 'codex-app',
    isLocal: false,
    supportsNativeWork: true,
    supportsThreadResume: true,
    supportsStructuredOutput: true,
    contextWindow: (model) => (/^gpt-5\.[45](?:$|-(?:pro|codex)$)/.test(model) ? 272_000 : 128_000),
    images: () => 1500,
    imageBytes: MAX_BYTES,
    patch: 32
  },
  grok: {
    transport: 'cli',
    isLocal: false,
    supportsNativeWork: true,
    supportsThreadResume: true,
    supportsStructuredOutput: true,
    contextWindow: (model: string) => (/^grok-4\.[567](?:-|$)/i.test(model) ? 256_000 : 128_000),
    images: () => Infinity,
    imageBytes: 25 * 1024 * 1024,
    patch: 32
  },
  agy: {
    transport: 'cli',
    isLocal: false,
    supportsNativeWork: true,
    supportsThreadResume: true,
    supportsStructuredOutput: true,
    contextWindow: (model) => (/claude/i.test(model) ? 200_000 : 1_000_000),
    images: () => 100,
    imageBytes: 10 * 1024 * 1024,
    patch: 32
  },
  acp: {
    transport: 'cli',
    isLocal: false,
    supportsNativeWork: false,
    supportsThreadResume: false,
    supportsStructuredOutput: true,
    contextWindow: () => 32_768,
    images: () => 20,
    imageBytes: 10 * 1024 * 1024,
    patch: 32
  },
  ollama: local,
  lmstudio: local
} as const satisfies Record<AgentCli, ProviderCapabilities>;

export const isProvider = (value: unknown): value is AgentCli =>
  typeof value === 'string' && Object.hasOwn(providers, value);
