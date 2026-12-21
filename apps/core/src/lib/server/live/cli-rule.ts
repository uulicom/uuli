// Also include this in the trusted developer prompt. Deferred MCP tools
// cannot teach the provider how to discover them on a fresh folder.
export const CLI_SETUP_RULE =
  'When the user asks to connect or the requested task lacks a sign-in, use the lookup_cli result. If none matches and the CLI supports token or environment authentication, immediately offer a private folder-scoped Mac Keychain card via connect_cli. Derive variableNames and setupSteps (including minimum permissions), optionalVariableNames and supported identityCommand from CLI docs, skills or --help. Never request values in chat. This takes precedence over generic global login instructions. Use browser or Terminal sign-in only on request or with permission when token or environment auth is unsupported.';

export const NATIVE_CLI_RULE =
  'For CLI account access find folder_settings (ToolSearch if deferred). Check lookup_cli once per selected executable. Use run_cli with literal args for an approved override. Keep a working installed login for ordinary tasks without an override. ' +
  "Before declaring a capability, flag or built-in client missing or proposing another install, check the installed CLI's --help and relevant subcommand --help or try a safe read-only check. Prefer run_cli with the saved connection. Never extract credentials for another tool. " +
  CLI_SETUP_RULE +
  ' After save and approval, continue the task this turn with folder_settings run_cli. Respect disabled access, refusals and save-only choices. Never switch accounts on failure.';
