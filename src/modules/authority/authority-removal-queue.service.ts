import type { Prisma, PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { FieldDispatchError, FieldDispatchIdempotencyKeyTakenError } from "../field-dispatch/field-dispatch.types.js";
import { parseOptionalIdempotencyKey } from "../field-dispatch/field-dispatch.validators.js";
import { createDefaultTenantSettingService, type TenantSettingService } from "../tenant-settings/tenant-setting.service.js";
import { TenantSettingError, type TenantSettingActorContext } from "../tenant-settings/tenant-setting.types.js";
import {
  buildRemovalClaimEligibility, buildRemovalClaimScope, PrismaAuthorityRemovalQueueRepository,
} from "./authority-removal-queue.repository.js";
import { parseClaimInput } from "./authority-removal-queue.validators.js";
import { runRemovalClaimUnit, type RemovalClaimUnit, type RunRemovalClaimUnit } from "./authority-removal-unit.js";
import {
  AuthorityRemovalQueueError,
  removalNotFound,
  type AuthorityRemovalAlarmPreference,
  type AuthorityRemovalClaimResult,
  type AuthorityRemovalClaimsFilter,
  type AuthorityRemovalClaimsPage,
  type AuthorityRemovalDetail,
  type AuthorityRemovalOptions,
  type AuthorityRemovalQueueActor,
  type AuthorityRemovalQueueFilter,
  type AuthorityRemovalQueuePage,
  type AuthorityRemovalTriagePatch,
  type RemovalAssignmentMode,
} from "./authority-removal-queue.types.js";
import { AuthorityRemovalTriageService } from "./authority-removal-triage.service.js";
import { authorityRemovalReachYards } from "./authority-removal.types.js";

const removalAssignmentModeKey = "dispatch.removal.assignment_mode";
const defaultRemovalAssignmentMode: RemovalAssignmentMode = "ASSIGN";

export async function readRemovalAssignmentMode(
  actor: TenantSettingActorContext,
  reader?: Pick<TenantSettingService, "get">,
): Promise<RemovalAssignmentMode> {
  const settings = reader ?? await createDefaultTenantSettingService();
  try {
    const setting = await settings.get(actor, removalAssignmentModeKey);
    return setting.value === "CLAIM" ? "CLAIM" : defaultRemovalAssignmentMode;
  } catch (error) {
    if (error instanceof TenantSettingError && error.statusCode === 404 && error.code === "TENANT_SETTING_NOT_FOUND") {
      return defaultRemovalAssignmentMode;
    }
    throw error;
  }
}

// Trava o processo e depois os pátios do chamado, do processo e da escrita (`alsoLock`), em ordem de id.
// O alcance vem do pátio explícito do chamado ativo quando ele já tem pátio.
export async function resolveCallYardCandidatesInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  callYardId: string | null,
  workOrderId: string | null,
  status: string,
  alsoLock: readonly string[] = [],
): Promise<readonly string[]> {
  let processYardId: string | null = null;
  if (workOrderId) {
    const processes = await tx.$queryRaw<Array<{ yard_id: string | null }>>`
      SELECT yard_id FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND service_order_id = ${workOrderId}::uuid
      FOR SHARE
    `;
    processYardId = processes[0]?.yard_id ?? null;
  }
  const locked = [...new Set([callYardId, processYardId, ...alsoLock].filter((value): value is string => value !== null))];
  if (locked.length > 0) {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${locked}::uuid[]) ORDER BY id FOR SHARE
    `;
  }
  return authorityRemovalReachYards(status, callYardId, processYardId);
}

function preferenceFrom(value: unknown): AuthorityRemovalAlarmPreference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { alarmSound: false };
  const nested = (value as Record<string, unknown>).authorityRemovals;
  if (!nested || typeof nested !== "object" || Array.isArray(nested)) return { alarmSound: false };
  return { alarmSound: (nested as Record<string, unknown>).alarmSound === true };
}

export class AuthorityRemovalClaimService {
  constructor(private readonly runUnit: RunRemovalClaimUnit) {}

  list(actor: TenantSettingActorContext, filter: AuthorityRemovalClaimsFilter): Promise<AuthorityRemovalClaimsPage> {
    return this.runUnit(actor, async (unit) => {
      const driver = await unit.resolveDriver();
      if (!driver?.yardIds.length) return { items: [], total: 0, limit: filter.limit, offset: filter.offset };
      const scope = buildRemovalClaimScope(actor.tenantId, driver.yardIds);
      return unit.list(buildRemovalClaimEligibility(scope), filter);
    }, true);
  }

  async claim(
    actor: TenantSettingActorContext,
    callId: string,
    body?: unknown,
    clientActionId?: unknown,
  ): Promise<AuthorityRemovalClaimResult> {
    let estimates: ReturnType<typeof parseClaimInput>;
    try {
      estimates = parseClaimInput(body);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      throw new AuthorityRemovalQueueError(400, "AUTHORITY_REMOVAL_INVALID", "invalid_claim_input", error.message);
    }
    const actionId = parseOptionalIdempotencyKey(clientActionId);
    try {
      return await this.runUnit(actor, async (unit) => {
        const driver = await unit.resolveDriver();
        if (!driver) {
          throw new AuthorityRemovalQueueError(403, "FORBIDDEN", "driver_not_found", "An active tow driver link is required.");
        }
        const scope = buildRemovalClaimScope(actor.tenantId, driver.yardIds);
        if (await unit.readMode() === "ASSIGN") {
          if (!(await unit.findCurrent(callId, scope))) throw removalNotFound();
          throw new AuthorityRemovalQueueError(409, "AUTHORITY_REMOVAL_CONFLICT", "assignment_mode_assign", "This organization uses dispatcher assignment.");
        }
        const workOrderId = await unit.markClaimed(callId, buildRemovalClaimEligibility(scope));
        if (!workOrderId) return this.resolveUnclaimed(unit, actor.userId, callId, scope);

        const receipt = await unit.createAcceptedDispatch({
          callId, workOrderId, clientActionId: actionId,
          metadata: { towDriverId: driver.id, towDriverName: driver.name, towVehiclePlate: driver.vehiclePlate, ...estimates },
        });
        return { ...receipt, kind: "accepted" };
      });
    } catch (error) {
      if (error instanceof FieldDispatchIdempotencyKeyTakenError) {
        throw new AuthorityRemovalQueueError(409, "AUTHORITY_REMOVAL_CONFLICT", "client_action_already_used", "This action identifier is already in use.");
      }
      if (!(error instanceof FieldDispatchError) || error.reason !== "active_dispatch_exists") throw error;
      // The unique index can reject an INSERT racing a dispatcher. Re-read only after rollback.
      return this.runUnit(actor, async (unit) => {
        const driver = await unit.resolveDriver();
        const scope = buildRemovalClaimScope(actor.tenantId, driver?.yardIds ?? []);
        return this.resolveUnclaimed(unit, actor.userId, callId, scope, error);
      });
    }
  }

  private async resolveUnclaimed(
    unit: RemovalClaimUnit,
    userId: string,
    callId: string,
    scope: Prisma.AuthorityRemovalRequestWhereInput,
    collision?: FieldDispatchError,
  ): Promise<AuthorityRemovalClaimResult> {
    const current = await unit.findCurrent(callId, scope);
    if (!current) throw removalNotFound();
    if (current.status === "CANCELLED" || current.workOrderStatus === "cancelled") {
      throw new AuthorityRemovalQueueError(409, "AUTHORITY_REMOVAL_CONFLICT", "call_cancelled", "The removal call is cancelled.");
    }
    if (current.activeDispatch) {
      if (current.activeDispatch.operatorUserId === userId) {
        return { ...current.activeDispatch.receipt, kind: "already_applied" };
      }
      throw new AuthorityRemovalQueueError(409, "AUTHORITY_REMOVAL_CONFLICT", "call_already_taken", "The removal call already has an active dispatch.", {
        operatorName: current.activeDispatch.operatorName,
      });
    }
    if (collision) {
      throw new AuthorityRemovalQueueError(409, "AUTHORITY_REMOVAL_CONFLICT", "call_already_taken", collision.message);
    }
    throw removalNotFound();
  }
}

export class AuthorityRemovalQueueService {
  readonly claims: AuthorityRemovalClaimService;
  private readonly repository: PrismaAuthorityRemovalQueueRepository;
  private readonly writer: AuthorityRemovalTriageService;

  constructor(private readonly prismaClient: PrismaClient) {
    this.repository = new PrismaAuthorityRemovalQueueRepository(prismaClient);
    this.writer = new AuthorityRemovalTriageService(prismaClient);
    this.claims = new AuthorityRemovalClaimService(
      (actor, run, consistentRead) => runRemovalClaimUnit(prismaClient, actor, run, consistentRead),
    );
  }

  list(actor: AuthorityRemovalQueueActor, filter: AuthorityRemovalQueueFilter): Promise<AuthorityRemovalQueuePage> {
    return this.repository.list(actor, filter);
  }

  get(actor: AuthorityRemovalQueueActor, callId: string): Promise<AuthorityRemovalDetail> {
    return this.read(actor, callId, true);
  }

  async handoff(actor: AuthorityRemovalQueueActor, callId: string) {
    const handoff = await this.repository.handoff(actor, callId);
    if (!handoff) throw removalNotFound();
    return handoff;
  }

  async options(actor: AuthorityRemovalQueueActor, callId: string): Promise<AuthorityRemovalOptions> {
    const options = await this.repository.options(actor, callId);
    if (!options) throw removalNotFound();
    return options;
  }

  async triage(actor: AuthorityRemovalQueueActor, callId: string, patch: AuthorityRemovalTriagePatch): Promise<AuthorityRemovalDetail> {
    return this.withCurrentState(actor, callId, () => this.writer.triage(actor, callId, patch, async (tx) => {
      const saved = await this.repository.findInTx(tx, actor, callId, false);
      if (!saved) throw removalNotFound();
      return saved;
    }));
  }

  async receive(
    actor: AuthorityRemovalQueueActor,
    callId: string,
    expectedUpdatedAt?: Date,
    clientActionId?: string,
  ): Promise<AuthorityRemovalDetail> {
    await this.withCurrentState(actor, callId, () => this.writer.receive(actor, callId, expectedUpdatedAt, clientActionId));
    return this.read(actor, callId, false);
  }

  async merge(
    actor: AuthorityRemovalQueueActor,
    callId: string,
    targetCallId: string,
    expectedUpdatedAt?: Date,
    targetExpectedUpdatedAt?: Date,
  ): Promise<AuthorityRemovalDetail> {
    await this.withCurrentState(actor, callId, () => this.writer.merge(actor, callId, targetCallId, expectedUpdatedAt, targetExpectedUpdatedAt));
    return this.read(actor, targetCallId, false);
  }

  async getPreference(actor: AuthorityRemovalQueueActor): Promise<AuthorityRemovalAlarmPreference> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ ui_preferences: unknown }>>`
        SELECT ui_preferences FROM users
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid
      `;
      return preferenceFrom(rows[0]?.ui_preferences);
    });
  }

  async savePreference(
    actor: AuthorityRemovalQueueActor,
    preference: AuthorityRemovalAlarmPreference,
  ): Promise<AuthorityRemovalAlarmPreference> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const value = JSON.stringify({ alarmSound: preference.alarmSound });
      const rows = await tx.$queryRaw<Array<{ ui_preferences: unknown }>>`
        UPDATE users
        SET ui_preferences = jsonb_set(coalesce(ui_preferences, '{}'::jsonb), '{authorityRemovals}', ${value}::jsonb, true),
            updated_at = now()
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid
        RETURNING ui_preferences
      `;
      return preferenceFrom(rows[0]?.ui_preferences);
    });
  }

  private async read(actor: AuthorityRemovalQueueActor, callId: string, open: boolean): Promise<AuthorityRemovalDetail> {
    const detail = await this.repository.find(actor, callId, open);
    if (!detail) throw removalNotFound();
    return detail;
  }

  // Quem perdeu a corrida recebe o estado novo junto, para revisar sem recarregar a tela.
  private async withCurrentState<T>(actor: AuthorityRemovalQueueActor, callId: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof AuthorityRemovalQueueError) || error.reason !== "request_changed") throw error;
      const current = await this.repository.find(actor, callId, false);
      throw new AuthorityRemovalQueueError(error.statusCode, error.code, error.reason, error.message, { ...error.details, current });
    }
  }
}

let singleton: Promise<AuthorityRemovalQueueService> | undefined;

// A fila só existe no banco: em memória a resposta é 503 explícito, nunca uma lista vazia que esconde pedidos.
export async function createDefaultAuthorityRemovalQueueService(): Promise<AuthorityRemovalQueueService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new AuthorityRemovalQueueError(503, "SERVICE_UNAVAILABLE", "removal_queue_unavailable", "The removal queue requires the database.");
  }
  singleton ??= import("../../database/prisma.js").then(({ prisma }) => new AuthorityRemovalQueueService(prisma));
  return singleton;
}

export function resetAuthorityRemovalQueueRuntimeForTests(): void {
  singleton = undefined;
}
