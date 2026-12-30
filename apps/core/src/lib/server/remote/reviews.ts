import { createHash } from 'node:crypto';
import type { Action, Permit } from '@uuli/remote-protocol';
import type { PermitAsk } from '../../permits/types.ts';
import { proposalFor } from '../live/proposal.ts';
import { pullSteps } from '../../chats/pull-status.ts';
import { answerPermit, rememberPermit } from '../ai/permits.ts';
import { reviewSelection } from '../workflows/chain-schema.ts';
import { allows, envelopeSchema } from '../workflows/envelope.ts';
import { answerHandoff } from '../workflows/proposals.ts';

type Choice = {
  label: string;
  confirm?: string;
  selection?: unknown;
  launchIndex?: number;
  launchScope?: 'chat' | 'always';
  remember?: true | 'chat';
};
type Decision = Extract<Action, { type: 'permits.decide' }>;

// Both phone UIs may approve exactly the displayed Plan assignments. A
// project, a scope change or an older card needs the desktop picker.
export function phonePlan(ask: PermitAsk) {
  const batch = ask.chats;
  if (
    !batch ||
    !ask.id.startsWith('handoff-') ||
    batch.references?.some((f) => f.current) ||
    batch.needsProject ||
    batch.requiresCopy ||
    batch.project ||
    batch.previousEnvelope ||
    !batch.tasks.length
  )
    return;
  const envelope = envelopeSchema.safeParse(batch.envelope).data;
  if (
    !envelope ||
    envelope.posture !== 'plan' ||
    envelope.project ||
    envelope.allowLocalPreviews ||
    (envelope.softBudget?.maxWorkers ?? Infinity) < batch.tasks.length
  )
    return;
  const fields = [];
  for (const task of batch.tasks) {
    if (
      task.sharedBranch ||
      task.sourceTask ||
      task.preview ||
      task.chain ||
      !task.cli ||
      !task.profileId ||
      task.cli === 'acp' ||
      task.mode !== 'plan' ||
      !allows(envelope, { cli: task.cli, profileId: task.profileId })
    )
      return;
    const provider = batch.providers?.find(
      (p) => p.cli === task.cli && p.profileId === task.profileId
    );
    const agent = batch.specialists?.find((a) => a.id === task.agentId);
    if (!provider?.label || (task.agentId && !agent) || agent?.provider === 'ACP') return;
    const who = [agent?.label, provider.label, agent?.spec?.model, agent?.spec?.reasoning]
      .filter(Boolean)
      .join(' · ');
    fields.push({
      name: fields.length + 1 + '. ' + task.title,
      value: [who, task.goal, agent?.instructions, task.brief].filter(Boolean).join('\n\n')
    });
  }
  if (
    envelope.approvedProviders.some(
      (p) => !batch.tasks.some((t) => t.cli === p.cli && t.profileId === p.profileId)
    )
  )
    return;
  const selection = reviewSelection(batch, {
    ...(batch.references?.length && { shareFiles: [] }),
    selected: batch.tasks.map((_, i) => i),
    envelope: {
      ...envelope,
      softBudget: { ...envelope.softBudget, maxWorkers: batch.tasks.length }
    }
  });
  if (!selection) return;
  const detail =
    'Plan only. No worktrees, changes or previews. Adding workers needs another review.';
  return { fields, selection, detail };
}

// Only the desktop can construct a grant. The phone picks a position in
// the reviewed list and can supply text only for an actual question.
function describe(ask: PermitAsk) {
  if (!ask.chat || ask.cut) return;
  const { local, questions, launch, upload, setup, connection } = ask;
  const choices: Choice[] = [];
  const fields = [...ask.fields];
  let title = local?.title ?? [ask.server, ask.tool].join(' · ');
  let detail = local?.detail ?? '';
  let decline = 'Deny';
  const add = (label: string, args: Omit<Choice, 'label'> = {}) => choices.push({ label, ...args });
  if (questions) {
    title = local?.workflowInput?.workerName ?? ask.server + ' needs your input';
    detail = ask.recovered
      ? 'Your answer starts a new turn in Plan mode. Actions require fresh approval.'
      : (local?.workflowInput?.stageName ?? 'Choose an answer or write your own.');
    decline = ask.recovered ? 'Dismiss' : local?.workflowInput ? 'Stop worker' : 'Stop turn';
    add(ask.recovered ? 'Start new turn' : 'Send answer');
  } else if (setup) {
    if (setup.setting === 'connector-reconnect') {
      title = 'Sign in to ' + setup.service + ' again?';
      detail =
        setup.provider +
        ' needs a new sign-in for ' +
        setup.host +
        '. Finish in the browser on your computer. ' +
        (setup.retry ? 'Uuli will retry once.' : 'The action will not be repeated.');
      add('Reconnect', { confirm: detail });
    } else if (setup.setting === 'keychain') {
      title = 'Allow Codex to use the login Keychain?';
      detail =
        'During connected chats the verified Codex app can read the entire login Keychain database file, including other services.';
      add('Allow Keychain access', { confirm: detail + ' Save this setting for future chats?' });
    } else {
      title = 'Enable connected tools for ' + setup.provider + '?';
      detail =
        'Connected tools can change your real accounts. Each service still needs permission.';
      add('Enable connected tools', {
        confirm: 'Change this setting for future ' + setup.provider + ' chats? ' + detail
      });
    }
  } else if (local?.setting || local?.folderSettings) {
    const scope =
      local.setting &&
      {
        liveReads:
          'Chats can read your home and selected folders, repository history and web pages. Personal sources have separate switches.',
        liveWrites:
          'Chats can create, edit, move and delete files in allowed folders. Review settings still apply.',
        liveInstalls:
          'Allow requests for installs and package downloads. Each still needs your permission.'
      }[local.setting];
    add(local.setting ? 'Allow and continue' : 'Save settings', {
      confirm: scope
        ? 'Change Settings for future chats? ' + scope
        : 'Save the displayed folder configuration for future use? ' + detail
    });
  } else if (ask.chats) {
    const plan = phonePlan(ask);
    if (!plan) return;
    title = plan.fields.length === 1 ? 'Start this agent run?' : 'Start this team?';
    detail = plan.detail;
    fields.push(...plan.fields);
    add('Start in Plan mode', { selection: plan.selection });
  } else if (local?.commit) {
    // The live tool supplies this complete selection and rechecks its
    // checkout and file versions after approval.
    if (
      !ask.once ||
      Object.keys(local).some((key) => !['title', 'detail', 'commit'].includes(key)) ||
      fields.length !== 5 ||
      !['Folder', 'Branch', 'Message', 'Reason', 'Files'].every((name) =>
        fields.some(
          (f) => f.name === name && (f.value.trim() || name === 'Branch' || name === 'Reason')
        )
      )
    )
      return;
    detail = 'Includes all current edits to the selected files. Nothing will be pushed.';
    add('Commit locally');
  } else if (launch) {
    title = 'Open ' + launch.app + '?';
    detail = launch.target ? 'Target: ' + launch.target : 'Open this application on your computer.';
    launch.choices.forEach((path, launchIndex) => {
      const label = launch.choices.length > 1 ? 'Open ' + path : 'Open once';
      if (launch.choices.length === 1) fields.push({ name: 'Application', value: path });
      add(label, { launchIndex });
      const suffix = launch.choices.length > 1 ? ' · ' + path : '';
      for (const launchScope of ['chat', 'always'] as const) {
        add((launchScope === 'chat' ? 'Allow in this chat' : 'Always allow this app') + suffix, {
          launchIndex,
          launchScope,
          confirm:
            'Allow direct requests to open ' +
            path +
            ' with any file or folder ' +
            (launchScope === 'chat'
              ? 'in this chat?'
              : 'across chats until you revoke it in Settings?')
        });
      }
    });
  } else if (upload) {
    title = 'Upload ' + upload.marker + ' to Linear?';
    detail = 'This shares the file with Linear. Posting a comment uses your existing permissions.';
    fields.push(
      { name: 'Issue', value: upload.issue },
      { name: 'File', value: upload.format + ' · ' + upload.bytes + ' bytes' }
    );
    add('Upload once');
    if (upload.remember)
      add('Allow uploads to ' + upload.issue, {
        remember: true,
        confirm:
          'Remember permission to share further uploads to Linear issue ' + upload.issue + '?'
      });
  } else if (local?.credential) {
    const credential = local.credential;
    if (credential.cliSetup || credential.reconnect) return;
    if (credential.target) fields.push({ name: 'Destination', value: credential.target });
    fields.push({ name: 'Service', value: credential.service });
    for (const item of credential.saved) {
      const saved = { source: 'saved', id: item.id };
      if (credential.service !== 'preview') {
        add('Use ' + item.label + ' once', {
          selection: { ...saved, scope: 'once' },
          confirm: 'Use this saved credential for the displayed request on your computer?'
        });
        add('Use ' + item.label + ' in this chat', {
          selection: { ...saved, scope: 'chat' },
          confirm: 'Remember this credential for future requests to this destination in this chat?'
        });
      }
      for (const [index, folder] of credential.folders.entries()) {
        for (const children of index
          ? [true]
          : credential.service === 'preview'
            ? [false]
            : [false, true]) {
          const scope = folder.name + (children ? ' and all subfolders' : '');
          add('Use ' + item.label + ' in ' + scope, {
            selection: { ...saved, scope: 'folder', folder: folder.id, children },
            confirm:
              'Allow all chats in ' +
              scope +
              ' to use ' +
              item.label +
              ' for this destination in future? The credential stays on the computer.'
          });
        }
      }
    }
    if (!choices.length) return;
  } else if (local?.preview === 'update-pr') {
    if (!proposalFor(ask)) return;
    add('Push changes', { confirm: 'Push this revision for review. Leave merging to you.' });
  } else if (local?.pullRequest) {
    const descriptions = {
      create: 'Push this commit and open or update the pull request.',
      checks: 'Open or update the pull request and monitor checks. Leave merging to you.',
      merge: 'Push and open or update the pull request, then merge it when checks pass.',
      ci: 'Merge when checks pass and follow the resulting CI runs.'
    };
    for (const [step, label] of Object.entries(pullSteps)) {
      if (step === 'ci' && local.pullRequest.service) continue;
      add(label, { selection: step, confirm: descriptions[step as keyof typeof descriptions] });
    }
  } else if (local?.orchestration) {
    const o = local.orchestration;
    for (const run of o.runs)
      fields.push({
        name: run.title,
        value: [...run.workers, run.skip].filter(Boolean).join('\n')
      });
    if (o.mode) fields.push({ name: 'Mode', value: o.mode });
    if (o.permissions)
      fields.push({
        name: 'Worker permissions',
        value: [
          o.permissions.commands && 'Run commands',
          o.permissions.autoSave && 'Save edits automatically',
          ...(o.permissions.commandPrefixes ?? [])
        ]
          .filter(Boolean)
          .join('\n')
      });
    for (const value of [o.target, o.reason, o.guidance, o.restart && 'Restart affected workers'])
      if (value) fields.push({ name: 'Run details', value });
    add(
      {
        grant_permissions: 'Grant permissions',
        set_mode: 'Change mode',
        advance_gate: 'Advance',
        swap_worker: 'Swap worker',
        retry: 'Retry',
        broadcast: 'Send guidance',
        stop: 'Stop'
      }[o.action],
      { confirm: 'Apply this change to the listed workers?' }
    );
  } else if (local?.commands || local?.downloads) {
    const explanation = local.commands
      ? 'Checks and commands can read and edit files here until the session ends. Downloads need separate approval.'
      : 'Run this command and allow package and Git downloads in this checkout until the session ends.';
    fields.push({ name: 'Work session', value: explanation });
    if (local.downloads && local.enable)
      add('Enable requests and allow downloads', {
        confirm:
          explanation +
          ' Also enable install requests permanently in Settings. Installing tools still requires approval.'
      });
    else add('Allow for session', { confirm: explanation });
  } else if (local?.nativeWork || local?.nativeCli) {
    if (local.nativeWork)
      fields.push({
        name: 'Account access',
        value:
          'Commands can use signed-in accounts, read personal files, deploy or delete remote resources and spend money. File contents and output can go directly to ' +
          local.nativeWork +
          ' without Uuli’s filters or Undo.'
      });
    add('Allow for session', {
      confirm:
        'Allow this tool to use your account for this work session? It may change files and contact other services.'
    });
    if (local.developer)
      add(local.nativeWork ? 'Enable Developer Mode' : 'Allow for this folder', {
        selection: 'always',
        confirm: local.nativeWork
          ? 'Enable Developer Mode for this project, folder and inheriting subfolders? Compatible profiles can run commands with your accounts and connections. New chats use Auto and isolated worktrees. Providers may retain history. Revoke in Folder Settings.'
          : 'Allow the listed CLI access in this folder for future sessions? It runs under your account and can change files or contact other services.'
      });
  } else if (local?.macCommand || local?.nativeCommand) {
    detail +=
      '\n\nThis runs with your account access. It can change files, use network services or spend tokens.';
    add('Allow once');
    if (local.nativeCommand && local.repeat) {
      add('Allow for session', {
        selection: 'session',
        confirm: 'Allow this exact command in this folder for the rest of the session?'
      });
      if (local.repeat.prefix)
        add('Allow command prefix', {
          selection: 'prefix',
          confirm:
            'Allow ' +
            local.repeat.prefix +
            ' with these arguments for the session?\n' +
            (local.repeat.flags ?? '')
        });
    }
  } else if (local?.privatePreview || local?.setupPreview) {
    add(local.setupPreview ? 'Start once' : 'Allow once');
    if (!local.setupPreview)
      add('Allow for session', {
        selection: 'session',
        confirm: 'Allow the displayed access for this session?'
      });
    if (local.setupPreview)
      add('Save and start', {
        selection: 'save',
        confirm:
          'Save this configuration for the folder and start it now? Private access applies only to this run.'
      });
    else if (local.privatePreview && !local.privatePreview.revisionOnly)
      add('Allow for this folder', {
        selection: 'always',
        confirm: local.connectionWrite
          ? 'Allow this tool and account to make changes across this folder, even with different arguments?'
          : 'Allow this configuration across this folder’s chats? Unverified and external pull requests will still ask.'
      });
  } else if (local?.navigation || local?.pages || local?.skills || local?.command) {
    add('Allow once');
    const subject = local.navigation
      ? 'navigation in this app'
      : local.pages
        ? 'public web pages'
        : local.skills
          ? 'skills'
          : 'this command';
    if (local.navigation || local.pages)
      add('Allow in this chat', {
        remember: 'chat',
        confirm: 'Allow ' + subject + ' for the rest of this chat?'
      });
    add('Always allow ' + subject, {
      remember: true,
      confirm: 'Remember permission for ' + subject + ' for future requests? ' + detail
    });
  } else if (
    local?.control ||
    local?.preview ||
    local?.trusted ||
    local?.internet ||
    local?.install
  ) {
    add(local.install ? 'Install' : 'Allow once');
  } else if (!local && connection && ask.once) {
    detail = connection.label + ' · ' + connection.host;
    add('Allow once');
  } else if (!local && !ask.once && !ask.chats && !setup) {
    if (connection)
      fields.push({ name: 'Connection', value: connection.label + '\n' + connection.host });
    detail = 'Applies to matching requests in this chat while the same permission is valid.';
    add('Allow in this chat', { confirm: detail });
  } else return;
  if (connection && !setup && !questions && !local)
    add('Always allow all ' + connection.label + ' tools', {
      remember: true,
      confirm:
        'Allow every ' +
        connection.label +
        ' tool on ' +
        connection.host +
        ' for this ' +
        connection.provider +
        ' profile across chats? This includes pending requests in this turn and future reads, edits and deletions without asking. Revoke in Settings → AI providers.'
    });
  if (!choices.length) return;
  const proposal = proposalFor(ask)?.kind;
  const shown = {
    ...(proposal ? { proposal } : {}),
    chatId: ask.chat,
    title,
    detail,
    fields,
    decline,
    choices: choices.map(({ label, confirm }) => ({ label, confirm })),
    ...(questions ? { questions: questions.map(({ id: _, ...q }) => q) } : {})
  };
  const approvalId = createHash('sha256')
    .update(JSON.stringify([ask, shown, choices]))
    .digest('base64url');
  const permit: Permit = { ...shown, approvalId };
  return { permit, choices };
}

export function reviewCard(ask: PermitAsk) {
  return describe(ask)?.permit;
}

export async function answerReview(ask: PermitAsk, action: Decision, verify?: () => Promise<void>) {
  const review = describe(ask);
  if (!review || review.permit.approvalId !== action.approvalId || ask.chat !== action.chatId)
    throw Error();
  const allow = action.decision === 'allow';
  const index = action.choice;
  if (!allow && (index !== undefined || action.replies)) throw Error();
  const option = index === undefined ? undefined : review.choices[index];
  if (allow && !option) throw Error();
  if (!!option?.confirm !== !!action.confirmed) throw Error();
  if (!!action.replies !== (allow && !!ask.questions)) throw Error();
  if (
    allow &&
    (ask.local?.commit || ask.local?.pullRequest || ask.local?.preview === 'update-pr')
  ) {
    if (!verify || !review.permit.proposal || !action.proposalRevision) throw Error();
    await verify();
  } else if (action.proposalRevision) throw Error();
  const { id, code } = ask;
  if (ask.chats) {
    const result = await answerHandoff(id, code, allow, option?.selection);
    if (result !== 'started' && result !== 'declined') throw Error();
  } else if (id.startsWith('workflow-')) {
    const { answerWorkflowInput } = await import('../workflows/input.ts');
    if (!ask.questions || !(await answerWorkflowInput(id, code, allow, action.replies)))
      throw Error();
  } else if (id.startsWith('recovered-')) {
    const { answerRecovery } = await import('../ai/answer-recovery.ts');
    if (!ask.recovered || !(await answerRecovery(id, code, action.chatId, allow, action.replies)))
      throw Error();
  } else if (option?.remember) {
    if (!(await rememberPermit(id, code, option.remember === 'chat'))) throw Error();
  } else if (
    !answerPermit(
      id,
      code,
      allow,
      option?.launchScope,
      option?.launchIndex,
      action.replies ?? option?.selection
    )
  )
    throw Error();
}
