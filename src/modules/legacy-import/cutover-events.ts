export const CUTOVER_PHASES = ["BEFORE_OPEN", "AFTER_OPEN"] as const;
export type CutoverPhase = (typeof CUTOVER_PHASES)[number];

const approvals = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED"] as const;

export const CUTOVER_EVENT_TYPES_BY_PHASE = {
  BEFORE_OPEN: [
    ...approvals, "PREOPEN_READY", "PREOPEN_EXECUTED", "LEGACY_REOPEN_AUTHORIZED",
    "LEGACY_REOPEN_CONFIRMED", "FINALIZED",
  ],
  AFTER_OPEN: [
    ...approvals, "WRITES_FROZEN", "EVENTS_CAPTURED", "REENTRY_PENDING",
    "REENTRY_CONFIRMED", "RECONCILED", "FINALIZED",
  ],
} as const satisfies Record<CutoverPhase, readonly string[]>;

export type CutoverEventType = (typeof CUTOVER_EVENT_TYPES_BY_PHASE)[CutoverPhase][number];

export function isCutoverEventType(phase: unknown, eventType: unknown): eventType is CutoverEventType {
  if (phase !== "BEFORE_OPEN" && phase !== "AFTER_OPEN") return false;
  return CUTOVER_EVENT_TYPES_BY_PHASE[phase].some((allowed) => allowed === eventType);
}

type MetadataValue = string | number;
type MetadataValidator = (value: unknown) => value is MetadataValue;

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const cents = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);
const digest = (value: unknown): value is string =>
  typeof value === "string" && value.length === 64 && !/[^0-9a-f]/.test(value);
// Produtores fornecem identificadores opacos. Este contrato valida o formato da referência.
const opaqueRef = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 80 && !/[^a-zA-Z0-9_-]/.test(value);
const decision = (value: unknown): value is string =>
  value === "REENTER_OLD" || value === "KEEP_ERP_CONFIRMED" || value === "FIX_FORWARD_ERP";

const metadataByEvent: Record<CutoverEventType, Readonly<Record<string, MetadataValidator>>> = {
  REQUESTED: {},
  PLATFORM_APPROVED: {},
  GROUP_APPROVED: {},
  FINANCE_APPROVED: {},
  PREOPEN_READY: { rehearsalRef: opaqueRef },
  PREOPEN_EXECUTED: {},
  LEGACY_REOPEN_AUTHORIZED: {},
  LEGACY_REOPEN_CONFIRMED: { confirmationRef: opaqueRef },
  WRITES_FROZEN: {},
  EVENTS_CAPTURED: {
    eventCount: count, totalCents: cents, captureDigest: digest, captureRef: opaqueRef,
    financeRequired: count,
  },
  REENTRY_PENDING: { decisionCode: decision, factRef: opaqueRef },
  REENTRY_CONFIRMED: { decisionCode: decision, factRef: opaqueRef, destinationRef: opaqueRef },
  RECONCILED: { reportRef: opaqueRef, reportDigest: digest, blockerCount: count },
  FINALIZED: {},
};

export function validateCutoverEventMetadata(eventType: unknown, metadata: unknown): Record<string, MetadataValue> {
  if (!isCutoverEventType("BEFORE_OPEN", eventType) && !isCutoverEventType("AFTER_OPEN", eventType)) {
    throw new TypeError("invalid_cutover_event_type");
  }
  if (metadata === null || typeof metadata !== "object" || Object.getPrototypeOf(metadata) !== Object.prototype) {
    throw new TypeError("invalid_cutover_event_metadata");
  }

  const rules = metadataByEvent[eventType];
  const accepted: Record<string, MetadataValue> = {};
  for (const key of Reflect.ownKeys(metadata)) {
    if (typeof key !== "string" || !Object.hasOwn(rules, key)) {
      throw new TypeError("invalid_cutover_event_metadata");
    }
    const property = Object.getOwnPropertyDescriptor(metadata, key);
    const validate = rules[key];
    if (!property?.enumerable || !Object.hasOwn(property, "value") || !validate(property.value)) {
      throw new TypeError("invalid_cutover_event_metadata");
    }
    accepted[key] = property.value;
  }
  return accepted;
}
