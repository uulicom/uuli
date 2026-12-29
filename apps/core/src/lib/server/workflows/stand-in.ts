import { WorkflowError } from './errors.ts';
import { randomUUID } from 'node:crypto';
import type { AgentDefinition, SpecialistTarget } from '@uuli/contract';
import { z } from 'zod';
import { hasToken } from '../gate/stand-ins.ts';
import type { Step } from './store-types.ts';
import { gallery } from '../../chats/portraits.ts';

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !hasToken(value) && !/[\p{Cf}\x00-\x09\x0b-\x1f\x7f]/u.test(value));
export const standInSchema = z.strictObject({
  name: text(48).regex(/^[\p{L}][\p{L}\p{M} .’'-]*$/u),
  specialty: text(80).refine((value) => !/[\n·]/u.test(value)),
  responsibilities: text(1200),
  guardrails: text(800),
  portrait: z.number().int().min(1).max(gallery.length).optional()
});

type Identity = Pick<AgentDefinition, 'id' | 'name' | 'icon'>;
type Request = z.infer<typeof standInSchema>;
export type StandIn = Identity & { specialty: string };
export function standInWorker(
  input: Request,
  target: SpecialistTarget,
  used: Identity[] = []
): Step['workers'][number] {
  const { name, specialty, responsibilities, guardrails, portrait } = standInSchema.parse(input);
  if (used.some((a) => sameName(a.name, name)) || !target.profileId)
    throw new WorkflowError(
      'provider_unavailable',
      'Choose a unique specialist name and an available profile.'
    );
  const taken = new Set(used.map((a) => a.icon));
  const start = portrait ? portrait - 1 : Math.floor(Math.random() * gallery.length);
  const icon =
    [...gallery.slice(start), ...gallery.slice(0, start)].find((icon) => !taken.has(icon)) ??
    gallery[start];
  const id = 'standin-' + randomUUID();
  return {
    id,
    target: { ...target },
    instructions: [name + ' · ' + specialty, responsibilities, 'Guardrails', guardrails].join('\n'),
    standIn: { id, name, icon, specialty }
  };
}

const sameName = (a: string, b: string) =>
  a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();

// Bind temporary teammates to the current profile and snapshot them on the run.
// Repeating the same request reuses its identity throughout this proposal.
export function addStandIn(
  agents: AgentDefinition[],
  request: Request,
  target: SpecialistTarget,
  role: AgentDefinition['role']
) {
  const prior = agents.find((a) => sameName(a.name, request.name));
  const worker = standInWorker(request, target, prior ? [] : agents);
  if (prior) {
    if (prior.id.startsWith('standin-') && prior.instructions === worker.instructions)
      return prior.id;
    return;
  }
  const { id, instructions, standIn } = worker;
  agents.push({
    id,
    name: request.name,
    icon: standIn!.icon,
    summary: request.specialty,
    instructions,
    slug: id,
    scope: 'global',
    createdAt: '',
    updatedAt: '',
    role,
    connections: { defaultAccess: 'none' },
    target: worker.target
  });
  return id;
}
