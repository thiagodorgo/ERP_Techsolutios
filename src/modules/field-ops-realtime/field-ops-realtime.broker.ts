import type { DomainEventEnvelope, DomainEventName, DomainEventPayload } from "../../infra/events/domain-event.types.js";

export const FIELD_OPS_REALTIME_EVENT_NAMES = [
  "field_location.updated",
  "field_dispatch.created",
  "field_dispatch.status_changed",
  "field_dispatch.vehicle_changed",
  "field_dispatch.cancelled",
  "field_dispatch.reassigned",
  "work_order.status_changed",
] as const satisfies readonly DomainEventName[];

export type FieldOpsRealtimeEventName = (typeof FIELD_OPS_REALTIME_EVENT_NAMES)[number];

type FieldOpsRealtimeKeys = { readonly publicas: readonly string[]; readonly identidades: readonly string[] };

const DISPATCH_STATUS_KEYS = {
  publicas: ["entity_type", "entity_id", "work_order_id", "from_status", "to_status"],
  identidades: ["operator_user_id"],
} as const satisfies FieldOpsRealtimeKeys;

// B-SEG-USUARIO-ALVO B0 — o que cada evento pode levar. `identidades` são chaves de pessoa: o evento só sai para quem
// alcança todas elas (`field-ops-realtime.subscriber-filter.ts`). Chave fora da lista não sai; evento novo sem lista não compila.
export const FIELD_OPS_REALTIME_ALLOWLIST = {
  "field_location.updated": { publicas: ["entity_type", "entity_id", "source"], identidades: ["operator_user_id"] },
  "field_dispatch.created": { publicas: ["entity_type", "entity_id", "work_order_id", "status"], identidades: ["operator_user_id"] },
  "field_dispatch.status_changed": DISPATCH_STATUS_KEYS,
  "field_dispatch.vehicle_changed": { publicas: ["entity_type", "entity_id", "work_order_id"], identidades: ["operator_user_id"] },
  "field_dispatch.cancelled": DISPATCH_STATUS_KEYS,
  "field_dispatch.reassigned": {
    publicas: ["entity_type", "entity_id", "work_order_id"],
    identidades: ["operator_user_id", "previous_operator_user_id"], // usuario-alvo=sse-reassigned
  },
  "work_order.status_changed": { publicas: ["entity_type", "entity_id", "code", "from_status", "to_status"], identidades: [] },
} as const satisfies Record<FieldOpsRealtimeEventName, FieldOpsRealtimeKeys>;

export type FieldOpsRealtimeEvent = Omit<DomainEventEnvelope<DomainEventPayload>, "actorId"> & {
  readonly name: FieldOpsRealtimeEventName;
  readonly tenantId: string;
};

export type FieldOpsRealtimeSubscriber = (event: FieldOpsRealtimeEvent) => void;

const coordinateKeyPattern = /(^lat$|^lng$|^lon$|latitude|longitude)/i;
const maxRecentEventIds = 250;

export class FieldOpsRealtimeBroker {
  private readonly subscribersByTenant = new Map<string, Set<FieldOpsRealtimeSubscriber>>();
  private readonly recentEventIds: string[] = [];
  private readonly recentEventIdSet = new Set<string>();

  subscribe(tenantId: string, subscriber: FieldOpsRealtimeSubscriber): () => void {
    const tenantSubscribers = this.subscribersByTenant.get(tenantId) ?? new Set<FieldOpsRealtimeSubscriber>();
    tenantSubscribers.add(subscriber);
    this.subscribersByTenant.set(tenantId, tenantSubscribers);

    return () => {
      tenantSubscribers.delete(subscriber);
      if (tenantSubscribers.size === 0) {
        this.subscribersByTenant.delete(tenantId);
      }
    };
  }

  publish(event: DomainEventEnvelope): boolean {
    const sanitized = sanitizeFieldOpsRealtimeEvent(event);
    if (!sanitized || this.recentEventIdSet.has(sanitized.id)) return false;

    this.rememberEventId(sanitized.id);
    const subscribers = this.subscribersByTenant.get(sanitized.tenantId);
    if (!subscribers?.size) return true;

    for (const subscriber of subscribers) {
      try {
        subscriber(sanitized);
      } catch {
        // Realtime delivery is best-effort; domain operations must not fail
        // because a single stream disconnected while an event was being sent.
      }
    }

    return true;
  }

  subscriberCount(tenantId?: string): number {
    if (tenantId) return this.subscribersByTenant.get(tenantId)?.size ?? 0;

    let total = 0;
    for (const subscribers of this.subscribersByTenant.values()) {
      total += subscribers.size;
    }
    return total;
  }

  resetForTests(): void {
    this.subscribersByTenant.clear();
    this.recentEventIds.length = 0;
    this.recentEventIdSet.clear();
  }

  private rememberEventId(eventId: string): void {
    this.recentEventIds.push(eventId);
    this.recentEventIdSet.add(eventId);

    while (this.recentEventIds.length > maxRecentEventIds) {
      const expired = this.recentEventIds.shift();
      if (expired) this.recentEventIdSet.delete(expired);
    }
  }
}

export const fieldOpsRealtimeBroker = new FieldOpsRealtimeBroker();

export function publishFieldOpsRealtimeEvent(event: DomainEventEnvelope): boolean {
  return fieldOpsRealtimeBroker.publish(event);
}

export function isFieldOpsRealtimeEventName(name: DomainEventName): name is FieldOpsRealtimeEventName {
  return FIELD_OPS_REALTIME_EVENT_NAMES.includes(name as FieldOpsRealtimeEventName);
}

export function sanitizeFieldOpsRealtimeEvent(event: DomainEventEnvelope): FieldOpsRealtimeEvent | null {
  if (!isFieldOpsRealtimeEventName(event.name) || !event.tenantId) return null;

  // Quem agiu (`actorId`) fica de fora do que é difundido.
  return {
    id: event.id, // usuario-alvo=sse-envelope
    name: event.name,
    tenantId: event.tenantId,
    correlationId: event.correlationId,
    occurredAt: event.occurredAt,
    payload: sanitizePayload(event.name, event.payload),
  };
}

type DropReporter = (name: FieldOpsRealtimeEventName, key: string) => void;
let dropReporter: DropReporter | undefined;

export function setFieldOpsRealtimeDropReporterForTests(reporter: DropReporter | undefined): void {
  dropReporter = reporter;
}

function sanitizePayload(name: FieldOpsRealtimeEventName, payload: DomainEventPayload): DomainEventPayload {
  const { publicas, identidades } = FIELD_OPS_REALTIME_ALLOWLIST[name];
  const allowed = new Set<string>([...publicas, ...identidades]);
  const kept = Object.entries(payload).filter(([key]) => {
    if (!allowed.has(key)) dropReporter?.(name, key);
    return allowed.has(key);
  });
  return sanitizeValue(Object.fromEntries(kept)) as DomainEventPayload;
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (!isRecord(value)) return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !coordinateKeyPattern.test(key))
      .map(([key, nestedValue]) => [key, sanitizeValue(nestedValue)]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
