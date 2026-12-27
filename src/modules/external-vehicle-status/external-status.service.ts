import { createHmac } from "node:crypto";

import { IMPOUND_STATUSES } from "../impound/impound.types.js";

import type { AppendPortalAccessLogInput, PortalAccessLogRepository, PortalOutcome } from "../portal-shared/portal-access-log.types.js";
import { ipHash, normalizePlateKey } from "../portal-shared/portal-crypto.js";
import type { AuthenticatedExternalCredential } from "./external-status.auth.js";
import { projectExternalStatus, type ExternalStatusProjection } from "./external-status.projection.js";
import type { ExternalStatusProcess, ExternalStatusRepository } from "./external-status.repository.js";

const WINDOW_MS = 5 * 60 * 1000;

type WindowState = {
  endsAt: number;
  used: number;
  blockWrite?: Promise<void>;
};

class FixedWindowBucket {
  private readonly windows = new Map<string, WindowState>();
  private sweepAt = 0;

  constructor(private readonly limit: number) {}

  take(key: string, nowMs: number): boolean {
    if (nowMs >= this.sweepAt) {
      for (const [expiredKey, state] of this.windows) {
        if (nowMs >= state.endsAt) this.windows.delete(expiredKey);
      }
      this.sweepAt = nowMs + WINDOW_MS;
    }

    let state = this.windows.get(key);
    if (!state || nowMs >= state.endsAt) {
      state = { endsAt: nowMs + WINDOW_MS, used: 0 };
      this.windows.set(key, state);
    }
    if (state.used === this.limit) return false;
    state.used++;
    return true;
  }

  recordBlock(key: string, write: () => Promise<void>): Promise<void> {
    const state = this.windows.get(key)!;
    state.blockWrite ??= Promise.resolve().then(write).catch((error: unknown) => {
      state.blockWrite = undefined;
      throw error;
    });
    return state.blockWrite;
  }
}

type Query = { workOrderCode: string; plateKey?: string };
type ExternalErrorCode = "invalid_request" | "unauthorized" | "rate_limited" | "internal_error";

const NOT_FOUND = { found: false } as const;

export type ExternalStatusResult =
  | { status: 200; body: ExternalStatusProjection | typeof NOT_FOUND }
  | { status: 400 | 401 | 429 | 500; body: { error: { code: ExternalErrorCode } } };

export function errorResult(status: 400 | 401 | 429 | 500, code: ExternalErrorCode): ExternalStatusResult {
  return { status, body: { error: { code } } };
}

export type ExternalStatusServiceOptions = {
  tenantId: string;
  logSecret: string;
  repository: ExternalStatusRepository;
  accessLog: PortalAccessLogRepository;
  now?: () => number;
};

function parseQuery(body: unknown): Query | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (Object.keys(body).some((key) => key !== "workOrderCode" && key !== "plate")) return null;
  const { workOrderCode, plate } = body as { workOrderCode?: unknown; plate?: unknown };
  if (typeof workOrderCode !== "string" || /\p{Cc}/u.test(workOrderCode)) return null;
  const code = workOrderCode.trim();
  if (!code || [...code].length > 256) return null;
  if (plate == null) return { workOrderCode: code };
  if (typeof plate !== "string") return null;
  if (!plate.trim()) return { workOrderCode: code };
  const plateKey = normalizePlateKey(plate);
  return plateKey.length === 7 ? { workOrderCode: code, plateKey } : null;
}

function matchesPlate(process: ExternalStatusProcess, plateKey: string): boolean {
  return process.vehiclePlate !== null && normalizePlateKey(process.vehiclePlate) === plateKey;
}

function externalQueryFingerprint(logSecret: string, workOrderCode: string, plateKey: string): string {
  return createHmac("sha256", logSecret)
    .update(JSON.stringify(["external-status:v1", workOrderCode, plateKey]), "utf8")
    .digest("hex");
}

export class ExternalStatusService {
  private readonly credentialBucket = new FixedWindowBucket(60);
  private readonly ipBucket = new FixedWindowBucket(30);

  constructor(private readonly options: ExternalStatusServiceOptions) {}

  async query(
    credential: AuthenticatedExternalCredential | null,
    address: string,
    readBody: () => Promise<unknown>,
  ): Promise<ExternalStatusResult> {
    const { tenantId: portalTenantId, logSecret, repository, accessLog } = this.options;
    if (!portalTenantId) return errorResult(401, "unauthorized");
    if (credential && credential.tenantId !== portalTenantId) credential = null;

    const nowMs = this.options.now?.() ?? Date.now();
    const ipKey = ipHash(logSecret, address);
    const recordAttempt = (outcome: PortalOutcome, evidence: Pick<AppendPortalAccessLogInput, "queryFingerprint" | "processId"> = {}) =>
      accessLog.append({
        tenantId: portalTenantId,
        portal: "EXTERNAL",
        action: "EXTERNAL_STATUS_QUERIED",
        outcome,
        occurredAt: new Date(nowMs),
        ipHash: ipKey,
        ...(credential && { sessionId: credential.id }),
        ...evidence,
      });

    if (!credential && !this.ipBucket.take(ipKey, nowMs)) {
      await this.ipBucket.recordBlock(ipKey, () => recordAttempt("RATE_LIMITED"));
      return errorResult(429, "rate_limited");
    }
    if (!credential) {
      await recordAttempt("CREDENTIAL_INVALID");
      return errorResult(401, "unauthorized");
    }
    if (!this.credentialBucket.take(credential.id, nowMs)) {
      await this.credentialBucket.recordBlock(credential.id, () => recordAttempt("RATE_LIMITED"));
      return errorResult(429, "rate_limited");
    }

    const input = parseQuery(await readBody());
    if (!input) {
      await recordAttempt("INVALID_REQUEST");
      return errorResult(400, "invalid_request");
    }

    const evidence = input.plateKey
      ? { queryFingerprint: externalQueryFingerprint(logSecret, input.workOrderCode, input.plateKey) }
      : {};
    const notFound = async (): Promise<ExternalStatusResult> => {
      await recordAttempt("NOT_FOUND", evidence);
      return { status: 200, body: NOT_FOUND };
    };
    if (!input.plateKey) return await notFound();

    const order = await repository.findOrder(portalTenantId, input.workOrderCode);
    const process = order?.process;
    if (
      !order ||
      !process ||
      process.tenantId !== portalTenantId ||
      process.serviceOrderId !== order.id ||
      process.enteredAt == null ||
      process.yardId == null ||
      process.voidedAt != null ||
      process.status === "CANCELLED" ||
      !matchesPlate(process, input.plateKey)
    ) {
      return await notFound();
    }

    // Valide o rótulo apenas depois de comprovar a passagem e seus dois fatores.
    const status = IMPOUND_STATUSES.find((value) => value === process.status);
    if (!status) throw new Error("Estado de custódia desconhecido.");
    const yard = await repository.findYard(portalTenantId, process.yardId);
    const body = projectExternalStatus({ status, enteredAt: process.enteredAt }, yard);
    await recordAttempt("FOUND", { ...evidence, processId: process.id });
    return { status: 200, body };
  }
}
