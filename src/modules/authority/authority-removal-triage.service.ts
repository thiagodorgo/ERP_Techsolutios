import type { Prisma, PrismaClient } from "@prisma/client";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { hasRemovalLocation, isRemovalTextBlank } from "./authority-removal-text.js";
import { pendingFieldsOf } from "./authority-removal-queue.dto.js";
import { canReadJoinedEntry } from "./authority-removal-queue.repository.js";
import {
  AuthorityRemovalQueueError,
  removalNotFound,
  type AuthorityRemovalErrorDetails,
  type AuthorityRemovalQueueActor,
  type AuthorityRemovalTriagePatch,
} from "./authority-removal-queue.types.js";
import { runRemovalUnit, type LockedRemoval, type RemovalTriageColumns, type RemovalUnit } from "./authority-removal-unit.js";
import { authorityRemovalReachYards, isActiveRemoval, type JoinedRemovalEntry } from "./authority-removal.types.js";
import { readRemovalPlate } from "./authority-removal.validators.js";

// Triagem, aceite e junção do pedido do órgão. As três travam pela mesma unidade da entrada (placa → pedidos → processo →
// pátios → pessoa) e só decidem depois de reler sob a trava. O alcance é conferido antes do estado: fora dele, o pedido
// aceito, cancelado ou juntado responde igual ao inexistente.

const RECEIVE_ATTEMPTS = 3;

function conflict(reason: string, message: string, details: AuthorityRemovalErrorDetails = {}): AuthorityRemovalQueueError {
  return new AuthorityRemovalQueueError(409, "AUTHORITY_REMOVAL_CONFLICT", reason, message, details);
}

const requestChanged = () => conflict("request_changed", "The removal request changed. Review the current state and try again.");
const alreadyReceived = () => conflict("call_already_received", "The removal request was already received.");

// Sem pátio no alcance do pedido, só quem vê a empresa inteira.
function reaches(scope: EffectiveUserAccessScope | undefined, yardIds: readonly string[]): boolean {
  if (!scope) return false;
  return scope.organizationWide || yardIds.some((yardId) => scope.yardIds.has(yardId)); // TRI:m-07
}

function assertOpen(row: LockedRemoval): void {
  if (row.status === "RECEIVED" || row.status === "DISPATCHED") throw alreadyReceived();
  if (row.status !== "OPEN" || row.mergedIntoId !== null) throw requestChanged();
}

function assertVersion(row: LockedRemoval, expectedUpdatedAt: Date | undefined): void {
  if (expectedUpdatedAt === undefined) {
    throw new AuthorityRemovalQueueError(400, "AUTHORITY_REMOVAL_INVALID", "expected_updated_at_required", "Review the removal request before submitting the action.");
  }
  if (row.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw requestChanged();
}

async function assertNoOtherActive(unit: RemovalUnit, plate: string, callId: string, scope: EffectiveUserAccessScope | undefined): Promise<void> {
  const other = (await unit.findActiveIdsByPlate(plate)).find((row) => row.id !== callId && isActiveRemoval(row));
  if (!other) return;
  const visible = reaches(scope, authorityRemovalReachYards(other.status, other.yardId, other.processYardId));
  throw conflict("open_request_same_plate", "There is another open removal request for this plate.", visible ? { openRequestId: other.id } : {});
}

export class AuthorityRemovalTriageService {
  constructor(private readonly prismaClient: PrismaClient) {}

  async triage<T>(
    actor: AuthorityRemovalQueueActor,
    callId: string,
    patch: AuthorityRemovalTriagePatch,
    readSaved: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return runRemovalUnit(this.prismaClient, actor.tenantId, async (unit, tx) => {
      const before = await unit.peek(callId);
      if (!before) throw removalNotFound();
      const plate = patch.plate === undefined ? before.plate : patch.plate;
      await unit.lockPlates([before.plate, plate]); // TRI:m-05d
      const [row] = await unit.lockRemovalRows([callId]);
      if (!row) throw removalNotFound();
      const { reachYardIds, activeYardIds } = await unit.lockCallYards(row, patch.yardId ? [patch.yardId] : []);
      const scope = await unit.lockUserReach(actor.userId);
      if (!reaches(scope, reachYardIds)) throw removalNotFound();
      if (row.plate !== before.plate || row.updatedAt.getTime() !== patch.expectedUpdatedAt.getTime()) throw requestChanged(); // TRI:m-10
      assertOpen(row);
      if (row.workOrderId !== null) throw conflict("call_has_work_order", "The removal request already has a work order.");
      if (patch.yardId === null && !scope?.organizationWide) {
        throw new AuthorityRemovalQueueError(403, "FORBIDDEN", "organization_scope_required", "Organization-wide access is required to remove the yard.");
      }
      if (patch.yardId && (!activeYardIds.has(patch.yardId) || !reaches(scope, [patch.yardId]))) {
        throw new AuthorityRemovalQueueError(404, "AUTHORITY_REMOVAL_NOT_FOUND", "yard_not_found", "Yard not found.");
      }
      if (patch.serviceCatalogId && !(await unit.isRemovalService(patch.serviceCatalogId))) {
        throw new AuthorityRemovalQueueError(404, "AUTHORITY_REMOVAL_NOT_FOUND", "service_not_found", "Removal service not found.");
      }
      if (plate !== null && plate !== row.plate) {
        await assertNoOtherActive(unit, plate, callId, scope);
        await unit.closeFinished(plate);
      }
      const columns: RemovalTriageColumns = {
        ownerName: pick(patch.ownerName, row.ownerName),
        plate,
        vehicleModel: pick(patch.vehicleModel, row.vehicleModel),
        vehicleColor: pick(patch.vehicleColor, row.vehicleColor),
        address: pick(patch.address, row.address),
        city: pick(patch.city, row.city),
        state: pick(patch.state, row.state),
        latitude: pick(patch.latitude, row.latitude),
        longitude: pick(patch.longitude, row.longitude),
        yardId: pick(patch.yardId, row.yardId),
        serviceCatalogId: pick(patch.serviceCatalogId, row.serviceCatalogId),
      };
      await unit.saveTriage(callId, actor.userId, columns, !!scope && row.joinedEntries.every((entry) => canReadJoinedEntry(scope, entry, row)));
      // Só os NOMES dos campos que mudaram: nenhum valor vai à auditoria.
      const changedFields = (Object.keys(columns) as Array<keyof RemovalTriageColumns>).filter((name) => columns[name] !== row[name]);
      await unit.audit({ actorUserId: actor.userId, action: "authority_removal.triaged", callId, metadata: { changedFields } });
      return readSaved(tx);
    });
  }

  // "Aceitar pedido": o chamado nasce completo, com a OS, numa transação só.
  async receive(
    actor: AuthorityRemovalQueueActor,
    callId: string,
    expectedUpdatedAt?: Date,
    clientActionId?: string,
  ): Promise<{ readonly receivedAt: Date; readonly workOrderId: string }> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await runRemovalUnit(this.prismaClient, actor.tenantId, (unit) =>
          acceptCall(unit, actor, callId, expectedUpdatedAt, clientActionId),
        );
      } catch (error) {
        // Outro aceite, de outra placa, pegou o mesmo número de OS: tenta com o seguinte.
        if (!isWorkOrderCodeConflict(error) || attempt >= RECEIVE_ATTEMPTS) throw error;
      }
    }
  }

  async merge(
    actor: AuthorityRemovalQueueActor,
    callId: string,
    targetCallId: string,
    expectedUpdatedAt?: Date,
    targetExpectedUpdatedAt?: Date,
  ): Promise<void> {
    if (callId === targetCallId) {
      throw new AuthorityRemovalQueueError(422, "AUTHORITY_REMOVAL_INVALID", "merge_same_call", "A removal request cannot be merged into itself.");
    }
    await runRemovalUnit(this.prismaClient, actor.tenantId, async (unit) => {
      const [originBefore, targetBefore] = [await unit.peek(callId), await unit.peek(targetCallId)];
      if (!originBefore || !targetBefore) throw removalNotFound();
      await unit.lockPlates([originBefore.plate, targetBefore.plate]);
      const rows = await unit.lockRemovalRows([callId, targetCallId], [callId]); // TRI:m-05h
      const origin = rows.find((row) => row.id === callId);
      const target = rows.find((row) => row.id === targetCallId);
      if (!origin || !target) throw removalNotFound();
      const targetYards = await unit.lockCallYards(target, origin.yardId ? [origin.yardId] : []);
      const scope = await unit.lockUserReach(actor.userId);
      if (!reaches(scope, origin.yardId ? [origin.yardId] : []) || !reaches(scope, targetYards.reachYardIds)) throw removalNotFound();
      if (origin.plate !== originBefore.plate || target.plate !== targetBefore.plate) throw requestChanged();
      assertOpen(origin);
      if (target.status !== "OPEN" || target.mergedIntoId !== null || origin.workOrderId !== null) throw requestChanged();
      assertVersion(origin, expectedUpdatedAt);
      assertVersion(target, targetExpectedUpdatedAt);
      // Quem já apontava para a origem muda junto; se apareceu alguém depois da trava, recomeça.
      const locked = new Set(rows.map((row) => row.id));
      if ((await unit.idsPointingTo(callId)).some((id) => !locked.has(id))) throw requestChanged();
      const writtenPlate = readRemovalPlate(origin.rawInput?.fields.plate);
      if (origin.plate !== null && origin.plate !== target.plate && writtenPlate !== target.plate) {
        throw new AuthorityRemovalQueueError(422, "AUTHORITY_REMOVAL_INVALID", "merge_plate_mismatch", "The two removal requests are for different plates.");
      }
      const entries = [ownContentOf(origin)];
      for (const entry of origin.joinedEntries) {
        const photoTargetRef = entry.photoTargetRef ?? await unit.pinLegacyPhotoTarget(entry, rows);
        entries.push({ ...entry, photoTargetRef });
      }
      await unit.appendEntries(targetCallId, entries);
      await unit.markMerged(callId, targetCallId);
      await unit.audit({ actorUserId: actor.userId, action: "authority_removal.merged", callId, metadata: { targetCallId } });
    });
  }
}

async function acceptCall(
  unit: RemovalUnit,
  actor: AuthorityRemovalQueueActor,
  callId: string,
  expectedUpdatedAt: Date | undefined,
  clientActionId: string | undefined,
) {
  // Mesmo gerador count+busca para todos os aceites da organização; adquirir antes das travas de placa e linhas.
  await unit.lockWorkOrderNumbers();
  const before = await unit.peek(callId);
  if (!before) throw removalNotFound();
  await unit.lockPlates([before.plate]);
  const [row] = await unit.lockRemovalRows([callId]);
  if (!row) throw removalNotFound();
  const { reachYardIds, activeYardIds } = await unit.lockCallYards(row);
  const scope = await unit.lockUserReach(actor.userId);
  if (!reaches(scope, reachYardIds)) throw removalNotFound();
  // A chave identifica o reenvio do mesmo ator para este pedido, inclusive com a versao original.
  // A mesma chave com a VERSÃO divergente do que foi gravado no aceite é um pedido diferente: 409, sem gravar de novo.
  // Aceite gravado antes de a versão existir na tabela (nula): vale só a chave e o ator, senão o reenvio legítimo ficaria preso no 409.
  if (row.receivedAt && row.workOrderId !== null) {
    const sameAccept = clientActionId !== undefined
      && row.receiveClientActionId === clientActionId
      && row.receivedBy === actor.userId
      && (row.receiveExpectedUpdatedAt === null || row.receiveExpectedUpdatedAt.getTime() === expectedUpdatedAt?.getTime());
    if (sameAccept) {
      return { receivedAt: row.receivedAt, workOrderId: row.workOrderId };
    }
    throw alreadyReceived();
  }
  assertOpen(row);
  if (row.plate !== before.plate) throw requestChanged();
  assertVersion(row, expectedUpdatedAt);
  let workOrderId = row.workOrderId; // TRI:m-11
  if (workOrderId === null) {
    const missing = pendingFieldsOf({
      ...row,
      yardReady: row.yardId !== null && activeYardIds.has(row.yardId),
      serviceReady: row.serviceCatalogId !== null && (await unit.isRemovalService(row.serviceCatalogId)),
      hasLocation: hasRemovalLocation(row.address, row.locationNote, row.latitude, row.longitude),
    });
    if (missing.length > 0) {
      throw new AuthorityRemovalQueueError(422, "AUTHORITY_REMOVAL_INVALID", "triage_incomplete", "The removal request is incomplete.", { pendingFields: missing });
    }
    await assertNoOtherActive(unit, row.plate!, callId, scope);
    workOrderId = await unit.originateWorkOrder({
      plate: row.plate!,
      serviceCatalogId: row.serviceCatalogId!,
      yardId: row.yardId,
      serviceAddress: [row.address, row.locationNote].find((value) => !isRemovalTextBlank(value)) ?? undefined,
      serviceCity: row.city ?? undefined,
      serviceState: row.state ?? undefined,
      serviceLatitude: row.latitude ?? undefined,
      serviceLongitude: row.longitude ?? undefined,
      occurrenceType: row.occurrenceType ?? undefined,
      removalTowType: row.towType ?? undefined,
      removalRequestedAt: row.requestedAt,
      authorityUnitId: row.authorityUnitId,
      vehicleDetail: { ...row.vehicleDetail, model: row.vehicleModel! },
      vehicleModel: row.vehicleModel!,
      vehicleColor: row.vehicleColor!,
      vehicleQuantity: row.vehicleQuantity ?? undefined,
    });
  }
  const receivedAt = await unit.markReceived(callId, actor.userId, workOrderId, clientActionId, expectedUpdatedAt);
  await unit.audit({
    actorUserId: actor.userId,
    action: "authority_removal.received",
    callId,
    metadata: { previousStatus: row.status, receivedAt: receivedAt.toISOString(), workOrderId },
  });
  return { receivedAt, workOrderId };
}

function pick<T>(patched: T | undefined, current: T): T {
  return patched === undefined ? current : patched;
}

function ownContentOf(row: LockedRemoval): JoinedRemovalEntry {
  return {
    id: row.id,
    receivedAt: row.requestedAt.toISOString(),
    credentialId: row.credentialId,
    authorityUnitId: row.authorityUnitId,
    yardId: row.yardId,
    clientActionId: row.rawInput?.clientActionId ?? null,
    fields: { ...row.rawInput?.fields, ...triagedFields(row) },
    truncated: row.rawInput?.truncated ?? [],
    hash: row.rawInput?.hash ?? "",
    photoTargetRef: row.photoTargetRef,
    joined: false,
  };
}

// O que a triagem já tinha completado na origem segue junto, ao lado do que o órgão escreveu.
function triagedFields(row: LockedRemoval): Record<string, string> {
  const written = row.rawInput?.fields ?? {};
  const current: Record<string, string | null> = {
    plate: row.plate,
    ownerName: row.ownerName,
    vehicleModel: row.vehicleModel,
    vehicleColor: row.vehicleColor,
    address: row.address,
    city: row.city,
    state: row.state,
  };
  return Object.fromEntries(
    Object.entries(current).filter((item): item is [string, string] => item[1] !== null && written[item[0]] === undefined),
  );
}

function isWorkOrderCodeConflict(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("Unique constraint") && text.includes("code");
}
