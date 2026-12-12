// The shipment status webhook. When a shipment changes status, every
// subscription that asked for `shipment.status_changed` gets one event.
// This file builds the event and queues one job per subscription. The
// POST itself happens later, off the request path.

import { randomUUID } from 'node:crypto';
import type { Db } from '../db.ts';

export const STATUS_EVENT = 'shipment.status_changed';

export type ShipmentStatus =
  | 'booked'
  | 'collected'
  | 'in_transit'
  | 'at_depot'
  | 'out_for_delivery'
  | 'delivered'
  | 'exception';

export interface Shipment {
  id: string;
  accountId: string;
  reference: string;
  status: ShipmentStatus;
  depot: string | null;
  eta: Date | null;
  updatedAt: Date;
}

export interface StatusEvent {
  id: string;
  type: typeof STATUS_EVENT;
  created_at: string;
  data: {
    shipment_id: string;
    reference: string;
    previous_status: ShipmentStatus;
    status: ShipmentStatus;
    depot: string | null;
    eta: string | null;
  };
}

/** The event a receiver gets. Field names are snake_case, as in the public API. */
export function buildStatusEvent(shipment: Shipment, previous: ShipmentStatus): StatusEvent {
  return {
    id: randomUUID(),
    type: STATUS_EVENT,
    created_at: shipment.updatedAt.toISOString(),
    data: {
      shipment_id: shipment.id,
      reference: shipment.reference,
      previous_status: previous,
      status: shipment.status,
      depot: shipment.depot,
      eta: shipment.eta?.toISOString() ?? null,
    },
  };
}

/**
 * Queue the event for each active subscription on the shipment's account, and
 * return how many jobs were queued. A save that keeps the status queues none.
 */
export async function queueStatusWebhooks(
  db: Db,
  shipment: Shipment,
  previous: ShipmentStatus,
): Promise<number> {
  if (shipment.status === previous) return 0;
  const event = buildStatusEvent(shipment, previous);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO webhook_jobs (id, subscription_id, event_id, payload)
     SELECT gen_random_uuid(), s.id, $3, $4 FROM webhook_subscriptions s
     WHERE s.account_id = $1 AND s.active AND $2 = ANY (s.events)
     RETURNING id`,
    [shipment.accountId, STATUS_EVENT, event.id, JSON.stringify(event)],
  );
  return rows.length;
}
