// A plain-text follow-up can join this running work request only.
// Never turn an uncertain send into an automatic retry.
export type Delivery = 'sent' | 'queue' | 'unknown';
export type Steer = (text: string) => Promise<Delivery>;
export type BindInput = (send?: Steer) => void;

export function inputStream() {
  let active = true;
  let next = Promise.withResolvers<string | null>();
  let taken = Promise.withResolvers<Delivery>();
  const send: Steer = async (text) => {
    if (!active) return 'queue';
    const delivery = taken.promise;
    next.resolve(text);
    return delivery;
  };
  async function* messages() {
    while (active) {
      const text = await next.promise;
      if (!active || text === null) return;
      next = Promise.withResolvers<string | null>();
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
