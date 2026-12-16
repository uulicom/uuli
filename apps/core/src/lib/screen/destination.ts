// These are the only supported destinations. Named Messages drafts resolve locally.
export const destinations = ['email', 'messages', 'slack', 'whatsapp'] as const;
export type Destination = (typeof destinations)[number];
export function isDestination(value: unknown): value is Destination {
  return destinations.some((d) => d === value);
}
export const labels: Record<Destination, string> = {
  email: 'Email',
  messages: 'Messages',
  slack: 'Slack',
  whatsapp: 'WhatsApp'
};
export const chatApps: Partial<Record<Destination, string>> = {
  slack: 'com.tinyspeck.slackmacgap',
  whatsapp: 'net.whatsapp.WhatsApp'
};

export function canPlace(
  target: Destination,
  front: { bundle: string; pid?: number; own: boolean } | null
) {
  return !!front?.pid && !front.own && chatApps[target] === front.bundle;
}

// Matched on this Mac using only the names in the live request.
export type MessageThread = {
  confirm?: boolean;
  names: string[];
  thread: string;
  handles: string[];
  label: string;
};
