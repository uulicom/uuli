// These are the only supported destinations. Named Messages drafts resolve locally.
export const destinations = ['messages'] as const;
export type Destination = (typeof destinations)[number];
export function isDestination(value: unknown): value is Destination {
  return destinations.some((d) => d === value);
}
export const labels: Record<Destination, string> = {
  messages: 'Messages'
};

// Matched on this Mac using only the names in the live request.
export type MessageThread = {
  confirm?: boolean;
  names: string[];
  thread: string;
  handles: string[];
  label: string;
};
