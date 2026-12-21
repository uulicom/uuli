import type { AgentCli } from '@uuli/contract';
import { isProvider, providers } from '../../chats/providers.ts';

// Cloud providers send prompts off this Mac over the recorded CLI path.
// Local providers run strictly over verified loopback HTTP transports on this Mac.
export const isCloudProvider = (cli: unknown): cli is AgentCli =>
  isProvider(cli) && providers[cli].isLocal === false;

export const isLocalProvider = (cli: unknown): cli is AgentCli =>
  isProvider(cli) && providers[cli].isLocal === true;

export const cloudProviders = Object.keys(providers).filter(isCloudProvider);
export const localProviders = Object.keys(providers).filter(isLocalProvider);
