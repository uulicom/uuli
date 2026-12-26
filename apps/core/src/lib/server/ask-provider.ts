import { memory } from '@uuli/memory';
import { catalog, chatAgent, chatChoiceKey, modelOptions } from './chat-models.ts';
import { providerHealth } from './ai/health.ts';
import type { ChatProfile } from '../chats/models.ts';
import { defaultEfforts } from '../chats/models.ts';

const key = 'ask-uuli-provider';
type Preference = { profile: string; effort: string };
const defaults: Preference = { profile: '', effort: '' };
const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

// Leave model selection with the provider. Never use a chat's saved override.
export function askLevels(p: Pick<ChatProfile, 'models' | 'inherited' | 'cli'>) {
  const model = p.models.find((m) => m.id === p.inherited.model);
  if (model) return levels.filter((level) => defaultEfforts(model).includes(level));
  if (p.inherited.model) return [];
  if (p.cli === 'claude') return ['low', 'medium', 'high'];
  if (!p.models.length) return [];
  return levels.filter((level) => p.models.every((m) => m.efforts.includes(level)));
}

export async function askSettings() {
  const { primary, profiles } = await catalog();
  const choice = (await (await memory()).getSetting<Preference>(key)) ?? defaults;
  return {
    primary,
    choice,
    profiles: profiles.map((p) => ({
      id: p.id,
      label: p.label,
      cli: p.cli,
      efforts: askLevels(p),
      disabled: !!p.signInId
    }))
  };
}
export async function saveAskSettings(profile: unknown, effort: unknown) {
  if (typeof profile !== 'string' || typeof effort !== 'string') return false;
  if (profile || effort) {
    const settings = await askSettings();
    const selected = settings.profiles.find((p) => p.id === (profile || settings.primary));
    if (!selected || selected.disabled || (effort && !selected.efforts.includes(effort)))
      return false;
  }
  await (await memory()).setSetting(key, { profile, effort });
  return true;
}
export async function askTarget() {
  const pref = (await (await memory()).getSetting<Preference>(key)) ?? defaults;
  const selected = await chatAgent({ profile: pref.profile });
  if (!selected) return;
  const { primary, agent } = selected;
  if (pref.profile && providerHealth(agent)?.issue === 'sign-in') return;
  const options = await modelOptions(agent);
  const supported = askLevels({ ...options, cli: agent.cli });
  return {
    primary,
    agent,
    model: 'model' in agent ? agent.model : undefined,
    effort: (supported.includes(pref.effort) ? pref.effort : supported[0]) || undefined
  };
}

// Keep HUD follow-ups with the same login. Never overwrite an existing chat choice.
export async function bindAskChat(id: string, profile: string) {
  const mem = await memory();
  const key = chatChoiceKey(id);
  await mem.db.query(
    `insert into settings (key,value)
 select $1,$2::jsonb from chats c where c.id=$3 and c.folder_id is null and c.context is null
 and c.archived_at is null and not exists(select 1 from chat_messages m where m.chat_id=c.id)
 on conflict (key) do nothing`,
    [key, JSON.stringify({ profile }), id]
  );
  return (await mem.getSetting<{ profile: string }>(key))?.profile === profile;
}
