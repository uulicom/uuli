// Fixed copy only. Errors can contain prompt text, paths and account details.
export const claudeRecovery = {
  'sign-in': {
    title: 'Claude sign-in needs attention',
    help: 'Reconnect Claude under AI providers in Settings, then try again.'
  },
  limit: {
    title: 'Claude reached a usage limit',
    help: 'Try again when the limit resets, or choose another AI for this chat.'
  },
  'claude-profile': {
    title: 'This chat’s Claude profile changed',
    help: 'Choose an available AI profile in the message box, then try again.'
  },
  'claude-token': {
    title: 'Claude needs your Claude Code sign-in',
    help: 'Remove the injected OAuth token and reopen Uuli.'
  },
  'claude-model': {
    title: 'Claude couldn’t use this model with your account',
    help: 'Refresh models or choose another model in the message box and try again.'
  },
  'claude-effort': {
    title: 'Claude doesn’t support this reasoning level',
    help: 'Lower the reasoning level in the message box or update Claude Code.'
  },
  'claude-settings': {
    title: 'Claude Code rejected a setting',
    help: 'Update Claude Code and check your profile settings before trying again.'
  },
  'claude-startup': {
    title: 'Uuli couldn’t start Claude Code',
    help: 'Check that Claude Code is installed and opens in Terminal, then try again.'
  },
  'claude-session': {
    title: 'Claude couldn’t continue this session',
    help: 'Check any changes already made, then start a new chat in the right folder.'
  },
  'claude-refused': {
    title: 'Claude declined this request',
    help: 'Review your request and describe what you need in a new message.'
  },
  'claude-stopped': {
    title: 'Claude stopped before finishing',
    help: 'Check your connection and any changes already made before trying again.'
  }
};

export type ClaudeStop = keyof typeof claudeRecovery;

export function isClaudeStop(reason: string): reason is ClaudeStop {
  return Object.hasOwn(claudeRecovery, reason);
}

export function claudeMessage(reason: ClaudeStop) {
  const { title, help } = claudeRecovery[reason];
  return title + '. ' + help;
}
