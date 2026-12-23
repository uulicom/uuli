import { isClaudeStop, type ClaudeStop } from '../../chats/claude-recovery.ts';

export function accountIssue(message: string) {
  if (
    /authentication[_ ](?:failed|error)|refresh[_ ]token[_ ](?:expired|revoked|reused)|refresh token (?:has |was |is )?(?:expired|revoked|(?:already )?(?:been )?(?:used|reused))|please (?:log|sign) in again|invalid_grant|unexpected status 401\b|not (?:logged|signed) in|please (?:run )?(?:\/login|agy login)|login required|unauthenticated|invalid (?:api key|oauth token)|oauth token (?:has )?expired|api error:\s*401\b/i.test(
      message
    )
  )
    return 'sign-in';
  if (
    /rate[_ -]limit|usage[_ -]limit|unexpected status 429\b|quota[_ -]exceeded|resource[_ ]exhausted|api error:\s*429\b/i.test(
      message
    )
  )
    return 'limit';
  return undefined;
}

// Only classify provider errors. Never inspect normal replies or tool results.
export function claudeIssue(message: string): ClaudeStop | undefined {
  if (isClaudeStop(message)) return message;
  const account = accountIssue(message);
  if (account) return account;
  if (
    /oauth_org_not_allowed|verification_required|cloud_credential_error|org_(?:pin_mismatch|verify_failed|signin_ended)|gateway_signin_required|(?:oauth|refresh)[_ ]token.{0,40}(?:expired|invalid|revoked|reused)|\b401\b/i.test(
      message
    )
  )
    return 'sign-in';
  if (/hit your (?:session |weekly )?limit|\b429\b/i.test(message)) return 'limit';
  const rejected =
    /unsupported|not supported|does(?:n['’]t| not) support|invalid|unknown|unrecognized|not (?:available|found|allowed)|unavailable|not exist|no access|have access|must be|expected one of|isn['’]t supported/i;
  if (/model_not_found|model alias|issue with the selected model/i.test(message))
    return 'claude-model';
  if (rejected.test(message)) {
    if (/effort|reasoning level|\bxhigh\b/i.test(message)) return 'claude-effort';
    if (/model|\bfable\b/i.test(message)) return 'claude-model';
    if (/option|argument|flag|config|setting|permission mode/i.test(message))
      return 'claude-settings';
  }
  if (
    /cli_version_too_old|config_file_invalid|managed_settings_invalid|provider_not_allowed/i.test(
      message
    )
  )
    return 'claude-settings';
  if (
    /cwd_unavailable|worktree_resume_refused|worktree_unverified|resume_target_not_found|session_held_by_background/i.test(
      message
    )
  )
    return 'claude-session';
}

export function claudeEventIssue(event: Record<string, unknown>): ClaudeStop | undefined {
  if (
    event.type === 'rate_limit_event' &&
    (event.rate_limit_info as { status?: string })?.status === 'rejected'
  )
    return 'limit';
  if (event.type === 'system' && event.subtype === 'model_refusal_no_fallback')
    return 'claude-refused';
  if (event.type === 'result' && event.stop_reason === 'refusal') return 'claude-refused';
  if (
    event.type === 'result' &&
    event.is_error &&
    typeof event.error === 'string' &&
    isClaudeStop(event.error)
  )
    return event.error;
  if (event.type === 'auth_status' && event.error) return 'sign-in';
  if (event.type === 'assistant' && event.error && !event.parent_tool_use_id) {
    const blocks = (event.message as { content?: unknown })?.content;
    const texts = Array.isArray(blocks)
      ? blocks.filter((b) => b?.type === 'text').map((b) => b.text)
      : [];
    return claudeIssue([event.error, ...texts].filter((v) => typeof v === 'string').join(' '));
  }
  if (event.type !== 'result' || (!event.is_error && !String(event.subtype).startsWith('error_')))
    return;
  const detail = event.error as { type?: unknown; code?: unknown; message?: unknown } | undefined;
  const errors = Array.isArray(event.errors) ? event.errors : [];
  return (
    claudeIssue(
      [
        event.startup_failure_reason,
        event.error,
        detail?.type,
        detail?.code,
        detail?.message,
        event.result,
        ...errors
      ]
        .filter((v) => typeof v === 'string')
        .join(' ')
    ) ?? (event.startup_failure_reason ? 'claude-startup' : undefined)
  );
}
