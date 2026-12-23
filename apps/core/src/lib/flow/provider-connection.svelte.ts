import { api, type ProviderProgress, type WelcomeAgent } from '#lib/api.ts';
import { platform } from '#lib/platform.svelte.ts';

export class ProviderConnection {
  waiting = $state<ProviderProgress>();
  private attempt = 0;

  cancel = () => {
    this.attempt++;
    const id = this.waiting?.pending;
    this.waiting = undefined;
    if (id) void api.providerProgress(id, 'cancel').catch(() => {});
  };

  async connect(
    cli: WelcomeAgent['cli'],
    profileDir: string,
    add = api.connect
  ): Promise<ProviderProgress> {
    const profile = { cli, profileDir };
    return this.follow(add({ ...profile, interactive: platform.interactiveSignIn }), () =>
      add(profile)
    );
  }

  async reconnect(id: string, chat?: string) {
    // Reconnection verifies the account on the server without registering any MCP tools.
    const result = await this.follow(api.reconnect(id, chat));
    if (result.ok) window.dispatchEvent(new Event('uuli-chat-models'));
    return result;
  }

  private async follow(start: Promise<ProviderProgress>, verify?: () => Promise<ProviderProgress>) {
    const attempt = ++this.attempt;
    const cancelled = { ok: false, message: 'Sign-in cancelled.' };
    let result = await start;
    if (!result.pending) return result;
    try {
      while (result.pending) {
        if (this.attempt !== attempt) {
          void api.providerProgress(result.pending, 'cancel').catch(() => {});
          return cancelled;
        }
        this.waiting = result;
        await new Promise((resolve) => setTimeout(resolve, 900));
        if (this.attempt !== attempt) return cancelled;
        result = await api.providerProgress(result.pending);
      }
      if (this.attempt !== attempt) return cancelled;
      if (!result.ok || !verify) return result;
      // A login exit code alone never connects a profile. Recheck without starting a second sign-in.
      const checked = await verify();
      return !checked.signedOut
        ? checked
        : { ok: false, message: 'This profile still appears signed out. Choose it to try again.' };
    } finally {
      if (this.attempt === attempt) this.waiting = undefined;
    }
  }
}
