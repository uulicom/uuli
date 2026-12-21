import type { AgentCli } from '@uuli/contract';
import { isProvider, providers } from '../../chats/providers.ts';

// The recorded outbound path is for cloud providers only. A new local transport
// needs its own verified offline boundary before it can handle any request.
export const isCloudProvider = (cli: unknown): cli is AgentCli =>
  isProvider(cli) && providers[cli].isLocal === false;

export const cloudProviders = Object.keys(providers).filter(isCloudProvider);
