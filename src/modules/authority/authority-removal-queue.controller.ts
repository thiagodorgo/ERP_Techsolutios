import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { FieldDispatchError } from "../field-dispatch/field-dispatch.types.js";
import { parseOptionalIdempotencyKey } from "../field-dispatch/field-dispatch.validators.js";
import { AUTHORITY_REMOVAL_STATUSES, type AuthorityRemovalStatus } from "./authority-removal.types.js";
import { isRemovalTextBlank } from "./authority-removal-text.js";
import { readRemovalPlate, stripUnstorableText } from "./authority-removal.validators.js";
import { parseRemovalAlarmCursor } from "./authority-removal-queue-alarm.js";
import type { AuthorityRemovalQueueService } from "./authority-removal-queue.service.js";
import {
  AuthorityRemovalQueueError,
  removalNotFound,
  type AuthorityRemovalQueueActor,
  type AuthorityRemovalQueueFilter,
  type AuthorityRemovalTriagePatch,
} from "./authority-removal-queue.types.js";

export type AuthorityRemovalQueueServiceResolver = () => Promise<AuthorityRemovalQueueService>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATE_RE = /^[A-Z]{2}$/;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

type RawRecord = Record<string, unknown>;

// Console dos pedidos do órgão (/api/v1). A organização e a pessoa vêm SEMPRE da sessão; `tenant_id` no corpo é ignorado.
export class AuthorityRemovalQueueController {
  constructor(private readonly resolveService: AuthorityRemovalQueueServiceResolver) {}

  async list(request: Request) {
    const page = await (await this.resolveService()).list(actorOf(request), parseFilter(request.query as RawRecord));
    return {
      body: {
        data: page.items,
        pagination: { total: page.total, limit: page.limit, offset: page.offset },
        ...(page.alarm && { alarm: page.alarm }),
      },
    };
  }

  async getPreference(request: Request) {
    return { data: await (await this.resolveService()).getPreference(actorOf(request)) };
  }

  async savePreference(request: Request) {
    const alarmSound = bodyOf(request).alarmSound;
    if (typeof alarmSound !== "boolean") throw invalid("alarm_sound_invalid", "alarmSound must be a boolean.");
    return { data: await (await this.resolveService()).savePreference(actorOf(request), { alarmSound }) };
  }

  async listClaims(request: Request) {
    const actor = requireTenantContext(request);
    const query = request.query as RawRecord;
    const { claims } = await this.resolveService();
    const { items, total, limit, offset } = await claims.list(actor, {
      limit: Math.min(parseCount(query.limit, DEFAULT_LIMIT, 1, "limit"), MAX_LIMIT),
      offset: parseCount(query.offset, 0, 0, "offset"),
    });
    return { body: { data: items, pagination: { total, limit, offset } } };
  }

  async claim(request: Request) {
    const actor = requireTenantContext(request);
    const callId = callIdOf(request);
    const body = bodyOf(request);
    const { claims } = await this.resolveService();
    return { data: await claims.claim(actor, callId, body, body.client_action_id) };
  }

  async get(request: Request) {
    return { data: await (await this.resolveService()).get(actorOf(request), callIdOf(request)) };
  }

  async handoff(request: Request) {
    return { data: await (await this.resolveService()).handoff(actorOf(request), callIdOf(request)) };
  }

  async options(request: Request) {
    return { data: await (await this.resolveService()).options(actorOf(request), callIdOf(request)) };
  }

  async triage(request: Request) {
    const service = await this.resolveService();
    return { data: await service.triage(actorOf(request), callIdOf(request), parseTriage(bodyOf(request))) };
  }

  async receive(request: Request) {
    const service = await this.resolveService();
    const body = bodyOf(request);
    return {
      data: await service.receive(
        actorOf(request), callIdOf(request), optionalDate(body, "expectedUpdatedAt"), receiveKey(body.client_action_id),
      ),
    };
  }

  async merge(request: Request) {
    const service = await this.resolveService();
    const body = bodyOf(request);
    const { targetCallId } = body;
    if (typeof targetCallId !== "string" || !UUID_RE.test(targetCallId)) throw removalNotFound();
    return {
      data: await service.merge(
        actorOf(request),
        callIdOf(request),
        targetCallId.toLowerCase(),
        optionalDate(body, "expectedUpdatedAt"),
        optionalDate(body, "targetExpectedUpdatedAt"),
      ),
    };
  }
}

function actorOf(request: Request): AuthorityRemovalQueueActor {
  const context = requireTenantContext(request);
  return {
    tenantId: context.tenantId,
    userId: context.userId,
    canReceive: context.permissions.includes("authority_removals:receive"),
    canReadPersonal: context.permissions.includes("parties:read_personal"),
  };
}

// Id fora do formato responde como o inexistente.
function callIdOf(request: Request): string {
  const callId = request.params.callId;
  if (typeof callId !== "string" || !UUID_RE.test(callId)) throw removalNotFound();
  return callId.toLowerCase();
}

function bodyOf(request: Request): RawRecord {
  const body: unknown = request.body ?? {};
  if (typeof body !== "object" || Array.isArray(body)) throw invalid("body_invalid", "The request body must be an object.");
  return body as RawRecord;
}

function receiveKey(value: unknown): string | undefined {
  try {
    return parseOptionalIdempotencyKey(value);
  } catch (error) {
    if (!(error instanceof FieldDispatchError)) throw error;
    throw invalid(error.reason, error.message);
  }
}

function invalid(reason: string, message: string): AuthorityRemovalQueueError {
  return new AuthorityRemovalQueueError(400, "AUTHORITY_REMOVAL_INVALID", reason, message);
}

function parseFilter(query: RawRecord): AuthorityRemovalQueueFilter {
  const status = queryText(query.status);
  if (status !== undefined && !(AUTHORITY_REMOVAL_STATUSES as readonly string[]).includes(status)) {
    throw invalid("status_invalid", "status is invalid.");
  }
  const pending = queryText(query.pending);
  if (pending !== undefined && pending !== "true" && pending !== "false") throw invalid("pending_invalid", "pending must be true or false.");
  const receivedSince = queryText(query.receivedSince);
  return {
    status: status as AuthorityRemovalStatus | undefined,
    pending: pending === undefined ? undefined : pending === "true",
    receivedSince: receivedSince === undefined ? undefined : parseDate(receivedSince, "receivedSince"),
    ...(query.alarm === "true" && { alarm: { cursor: parseRemovalAlarmCursor(query.alarmCursor) } }),
    limit: Math.min(parseCount(query.limit, DEFAULT_LIMIT, 1, "limit"), MAX_LIMIT),
    offset: parseCount(query.offset, 0, 0, "offset"),
  };
}

function queryText(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function parseCount(value: unknown, fallback: number, min: number, name: string): number {
  const text = queryText(value);
  if (text === undefined) return fallback;
  const count = Number(text);
  if (!Number.isSafeInteger(count) || count < min) throw invalid(`${name}_invalid`, `${name} is invalid.`);
  return count;
}

function parseDate(value: unknown, name: string): Date {
  const date = typeof value === "string" ? new Date(value) : new Date(NaN);
  if (Number.isNaN(date.getTime())) throw invalid(`${name}_invalid`, `${name} must be a date.`);
  return date;
}

function optionalDate(body: RawRecord, name: string): Date | undefined {
  const value = body[name];
  return value === undefined ? undefined : parseDate(value, name);
}

function parseTriage(body: RawRecord): AuthorityRemovalTriagePatch {
  return {
    expectedUpdatedAt: parseDate(body.expectedUpdatedAt, "expectedUpdatedAt"),
    ownerName: text(body, "ownerName", 160),
    plate: plate(body.plate),
    vehicleModel: text(body, "vehicleModel", 60),
    vehicleColor: text(body, "vehicleColor", 30),
    address: text(body, "address", 500),
    city: text(body, "city", 80),
    state: state(body),
    ...coordinates(body),
    yardId: id(body, "yardId", "yard_not_found"),
    serviceCatalogId: id(body, "serviceCatalogId", "service_not_found"),
  };
}

// Ausente = não mexe; nulo ou texto invisível = esvazia.
function text(body: RawRecord, name: string, max: number): string | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") throw invalid(`${name}_invalid`, `${name} must be text.`);
  const trimmed = stripUnstorableText(value).trim();
  if (isRemovalTextBlank(trimmed)) return null;
  if (trimmed.length > max) throw invalid(`${name}_too_long`, `${name} is too long.`);
  return trimmed;
}

function plate(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value === "string" && isRemovalTextBlank(value)) return null;
  const read = readRemovalPlate(value);
  if (read === undefined) throw invalid("plate_invalid", "plate is invalid.");
  return read;
}

function state(body: RawRecord): string | null | undefined {
  const value = text(body, "state", 2)?.toUpperCase() ?? (body.state === undefined ? undefined : null);
  if (value && !STATE_RE.test(value)) throw invalid("state_invalid", "state must have two letters.");
  return value;
}

function coordinates(body: RawRecord): { latitude?: number | null; longitude?: number | null } {
  const { latitude, longitude } = body;
  if (latitude === undefined && longitude === undefined) return {};
  if (latitude === null && longitude === null) return { latitude: null, longitude: null };
  if (typeof latitude !== "number" || typeof longitude !== "number" || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw invalid("coordinates_invalid", "latitude and longitude must be valid together.");
  }
  return { latitude, longitude };
}

function id(body: RawRecord, name: string, notFound: string): string | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new AuthorityRemovalQueueError(404, "AUTHORITY_REMOVAL_NOT_FOUND", notFound, "Resource not found.");
  }
  return value.toLowerCase();
}
