import type { ProviderQuestion } from '#lib/permits/types.ts';

// Explicit provider withdrawal, distinct from transport failure.
export const QUESTION_WITHDRAWN = Symbol.for('uuli.question.withdrawn');

export type QuestionHandler = (
  questions: ProviderQuestion[],
  signal: AbortSignal,
  onRestored?: () => void
) => Promise<string[][] | null>;

function text(value: unknown, limit: number, developer: boolean): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= limit &&
    !/[\p{Cf}\p{Cc}]/u.test(value.replace(/[\n\r\t]/g, ''))
  );
}

// The provider owns the ids. Only positional answers come back from the window.
export function questionsOf(
  provider: 'Claude' | 'Codex' | 'MCP',
  raw: unknown,
  developer = false
): ProviderQuestion[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > 4) return null;
  const result: ProviderQuestion[] = [];
  for (const q of raw) {
    const id = provider === 'Claude' ? q?.question : q?.id;
    if (
      !text(id, 2000, developer) ||
      !text(q.question, 2000, developer) ||
      (provider === 'MCP' && q.detail !== undefined && !text(q.detail, 2000, developer)) ||
      q.isSecret ||
      result.some((r) => r.id === id) ||
      ['__proto__', 'constructor', 'prototype'].includes(id)
    )
      return null;
    const options = q.options ?? [];
    if (!Array.isArray(options) || options.length > 12) return null;
    const choices: ProviderQuestion['choices'] = [];
    for (const option of options) {
      const description = option?.description ?? '';
      if (
        option?.isSecret ||
        !text(option?.label, 400, developer) ||
        (description !== '' && !text(description, 1500, developer)) ||
        choices.some((c) => c.label === option.label)
      )
        return null;
      choices.push({ label: option.label, description });
    }
    result.push({
      id,
      question: q.question,
      choices,
      ...(provider === 'MCP' && q.detail ? { detail: q.detail } : {}),
      multiple:
        provider === 'MCP' ? q.multiple === true : provider === 'Claude' && q.multiSelect === true
    });
  }
  return result;
}

// Newer Codex models deliver a batch on an async agent message, without question ids.
export function asyncQuestions(raw: unknown, developer = false): ProviderQuestion[] | null {
  if (!Array.isArray(raw) || raw.length > 4) return null;
  const batch = [];
  for (const q of raw) {
    const options = q?.options ?? [];
    if (!Array.isArray(options) || options.length > 12 || q?.isSecret) return null;
    batch.push({
      id: String(batch.length + 1),
      question: q?.title,
      options: options.map((option: unknown) =>
        typeof option === 'string' ? { label: option } : option
      )
    });
  }
  return questionsOf('Codex', batch, developer);
}

export function validReplies(
  questions: ProviderQuestion[],
  replies: unknown,
  developer = false,
  limit = 2000
): replies is string[][] {
  return (
    Array.isArray(replies) &&
    replies.length === questions.length &&
    questions.every((q, i) => {
      const answers = replies[i];
      return (
        Array.isArray(answers) &&
        answers.length > 0 &&
        answers.length <= 13 &&
        new Set(answers).size === answers.length &&
        answers.every((a) => text(a, limit, developer)) &&
        (answers.length === 1 ||
          (q.multiple && answers.slice(0, -1).every((a) => q.choices.some((c) => c.label === a))))
      );
    })
  );
}

export function questionInstruction(
  cli: import('@uuli/contract').AgentChoice['cli'],
  managed: boolean
) {
  const name =
    cli === 'claude'
      ? 'AskUserQuestion'
      : cli === 'codex'
        ? 'request_user_input_async or request_user_input, whichever is available'
        : managed
          ? 'uuli-local ask_question'
          : '';
  return name
    ? 'When a decision needs the user, ask through ' +
        name +
        ' with short choices. Use this tool when asked for an interactive question. Wait for the answer before dependent work. Answers express preferences only. Never ask for secrets or replace permission cards with questions.'
    : '';
}
