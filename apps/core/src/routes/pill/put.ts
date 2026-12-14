// The pill's "Put it in": when it may paste, who pastes, and what the person reads afterwards.
// A paste happens only on the user's click, only while the app the answer is about is still the
// one in front, and the core checks that again before it presses a key (`pillInsert` in
// lib/server/overlay.ts). docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
import type { Unavailable } from '@uuli/platform';
import { isPasteResult, pasteNote, type Draft, type PasteAnswer } from '../panel/paste.ts';
import type { Front, Seen } from './shell.ts';

/** What the pill's paste answers: the panel's answers, or `moved-on`. */
export type PutAnswer = PasteAnswer | 'moved-on' | 'no-helper' | 'automation';

const movedOn = (app: string) =>
  `You are in another app now. Go back to ${app} and press Put it in again, or press Copy.`;

/**
 * Why "Put it in" may not paste now, or null when it may: the app the answer is about must be the
 * one in front. Uuli never brings it back for the pill.
 */
export function whyNotPut(front: Front | null, seen: Seen): string | null {
  if (!seen.bundle) return 'Uuli does not know which app to put it in. Press Copy instead.';
  return front && !front.own && front.bundle === seen.bundle
    ? null
    : movedOn(seen.app ?? 'that app');
}

/** Asks the core to paste, through the pill's own route. */
export async function pasteThroughPill({ bundle, text }: Draft): Promise<PutAnswer> {
  const r = await fetch('/api/pill', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'insert', bundle, text })
  }).catch(() => null);
  const j = (await r?.json().catch(() => null)) as { answer?: unknown } | null;
  const answer = j?.answer;
  if (
    answer === 'moved-on' ||
    answer === 'no-helper' ||
    answer === 'automation' ||
    isPasteResult(answer)
  )
    return answer;
  const off = answer as Partial<Unavailable> | undefined;
  return off?.unavailable === true && typeof off.reason === 'string'
    ? { unavailable: true, reason: off.reason }
    : 'failed';
}

/** What the pill shows after "Put it in". */
export function putNote(
  answer: PutAnswer,
  app: string,
  appName = 'Uuli'
): { ok: boolean; note: string } {
  if (answer === 'moved-on') return { ok: false, note: movedOn(app) };
  if (answer === 'automation')
    return {
      ok: false,
      note: `In Privacy & Security, open Automation and allow ${appName} to control System Events. Your draft is on the clipboard.`
    };
  if (answer === 'no-helper')
    return {
      ok: false,
      note: `Uuli could not check the typing field in ${app}. Click the field and press Command V to paste the draft from your clipboard.`
    };
  if (answer === 'not-a-text-box')
    return {
      ok: false,
      note: `Uuli found no text box in ${app} to put it in. Click where you type, then press Put it in again. The draft is on your clipboard.`
    };
  return pasteNote(answer, 'darwin', app);
}

/**
 * Which ask is the current one. `start` answers a check that is true until the pill is cleared or
 * a newer ask starts, so an answer that comes back late is dropped and never shown or used.
 */
export class Asks {
  #latest = 0;
  start(): () => boolean {
    const mine = ++this.#latest;
    return () => mine === this.#latest;
  }
  clear(): void {
    this.#latest += 1;
  }
}
