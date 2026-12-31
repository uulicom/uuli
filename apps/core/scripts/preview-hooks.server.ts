import type { Handle } from '@sveltejs/kit/hooks';
import { capabilities } from '@uuli/platform';
import type { DefenderReport, Finding } from '#lib/server/defender.ts';
import { handle as core } from '../src/hooks.server.ts';

const findings: Finding[] = [
  {
    id: 'lock',
    area: 'protection',
    level: 'bad',
    title: 'The sample Mac stays unlocked after sleep',
    detail: 'Fictional preview. This computer was not checked.',
    why: 'Anyone who wakes the screen could open your files.',
    fix: ['Open Lock Screen in System Settings.', 'Require a password immediately after sleep.']
  },
  {
    id: 'sharing',
    area: 'exposure',
    level: 'warn',
    title: 'File sharing is on',
    detail: 'The studio shares a folder on the local network.',
    items: ['Market stall menus', 'Studio proofs'],
    why: 'People on the same network may have access to shared files.',
    fix: ['Review the shared folders.', 'Remove any folders you no longer share.']
  },
  {
    id: 'extensions',
    area: 'software',
    level: 'info',
    title: 'Two extensions can read web pages',
    detail: 'Review their permissions if you no longer use them.',
    extensions: [{ browser: 'Safari', names: ['Garden Clipper', 'Studio Palette'] }]
  },
  {
    id: 'firewall',
    area: 'protection',
    level: 'good',
    firewall: 'on',
    title: 'The firewall is on',
    detail: 'Unwanted incoming connections are blocked.'
  },
  {
    id: 'keys',
    area: 'secrets',
    level: 'good',
    title: 'Private keys have restricted access',
    detail: 'Only the owner can read them.'
  }
];

export function sampleReport(): DefenderReport {
  const score = { good: 0, warn: 0, bad: 0, info: 0 };
  for (const finding of findings) score[finding.level]++;
  return { at: new Date().toISOString(), findings, score };
}

// Core runs its usual Host check, sign-in and cookie lock before calling this resolver.
// Match the router's ID, never a raw URL that might decode to a different handler.
export const preview: Handle = ({ event, resolve }) => {
  const id = event.route.id;
  if (event.request.method === 'GET') {
    switch (id) {
      case '/':
        return new Response(null, { status: 303, headers: { location: '/defender' } });
      case '/api/platform':
        return Response.json({ ...capabilities('darwin'), sample: true });
      case '/api/defender':
        return Response.json(sampleReport(), { headers: { 'cache-control': 'no-store' } });
      case '/(app)/defender':
      case '/(app)/list':
      case '/api/keepers/order':
      case '/api/keepers':
      case '/api/watch':
      case '/api/events':
      case '/api/unfinished':
      case '/api/health':
        return resolve(event);
    }
  }
  return new Response('Unavailable in the read-only preview.', { status: 403 });
};

export const handle: Handle = ({ event, resolve }) => {
  if (
    !import.meta.env?.DEV ||
    process.env.UULI_SANDBOX !== '1' ||
    process.env.UULI_NO_WATCH !== '1'
  )
    return new Response(null, { status: 403 });
  return core({ event, resolve: async (event) => preview({ event, resolve }) });
};
