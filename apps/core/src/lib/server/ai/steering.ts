import type { ChatAttachment } from '../chat-attachments.ts';
// A follow-up can join this running work request only.
// Never turn an uncertain send into an automatic retry.
export type Delivery = 'sent' | 'queue' | 'unknown';
export type Steer = (text: string, files?: ChatAttachment[]) => Promise<Delivery>;
export type BindInput = (send?: Steer) => void;

export function inputStream() {
  type Message = { text: string; files?: ChatAttachment[] };
  let active = true;
  let next = Promise.withResolvers<Message | null>();
  let taken = Promise.withResolvers<Delivery>();
  const send: Steer = async (text, files) => {
    if (!active) return 'queue';
    const delivery = taken.promise;
    next.resolve({ text, files });
    return delivery;
  };
  async function* messages() {
    while (active) {
      const text = await next.promise;
      if (!active || text === null) return;
      next = Promise.withResolvers<Message | null>();
      const received = taken;
      taken = Promise.withResolvers<Delivery>();
      received.resolve('sent');
      yield text;
    }
  }
  return {
    send,
    messages,
    close() {
      active = false;
      next.resolve(null);
      taken.resolve('queue');
    }
  };
}
