export const levels = {
  follow: { name: 'Follow the plan', text: 'Ask me before changing the steps I approved.' },
  adapt: {
    name: 'Adapt the plan',
    text: 'Let the team rearrange upcoming work and add read-only checks. Ask before adding builders or specialists.'
  },
  own: {
    name: 'Own the outcome',
    text: 'Let the team add specialists, checks and fixes toward my goal using the access I approved.'
  }
} as const;
export type Autonomy = {
  level: keyof typeof levels;
  changes: number;
  minutes: number;
  tokens: number;
};
export const defaultPolicy = (): Autonomy => ({
  level: 'follow',
  changes: 4,
  minutes: 60,
  tokens: 2000000
});
export type PlanChange = {
  id: string;
  at: string;
  who: string;
  summary: string;
  reason: string;
  outcome: 'applied' | 'declined' | 'policy' | 'stale';
  automatic?: boolean;
  before?: string[];
  after?: string[];
};
