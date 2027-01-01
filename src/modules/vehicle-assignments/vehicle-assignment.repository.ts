import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { FieldDispatchActorContext } from "../field-dispatch/field-dispatch.types.js";
import type { VehicleCallHistory } from "../field-dispatch/field-dispatch.types.js";
import { FieldDispatchError } from "../field-dispatch/field-dispatch.types.js";

export type VehicleAssignment = {
  id: string; tenantId: string; vehicleId: string; operatorUserId: string;
  startedAt: Date; startedBy: string; endedAt: Date | null; endedBy: string | null;
  endReason: "replaced" | "released" | "user_inactive" | "vehicle_inactive" | null;
  changed?: boolean;
};
export type FixVehicle = { vehicleId: string; operatorUserId: string; replace: boolean };
export type AssignmentCheck = (tx?: Prisma.TransactionClient) => Promise<void>;
export interface VehicleAssignmentRepository {
  responsibilityHistory(actor: FieldDispatchActorContext, vehicleId: string): Promise<{ fixed: VehicleAssignment[]; calls: VehicleCallHistory }>;
  activeForVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<VehicleAssignment[]>;
  fixedForOperator(tenantId: string, operatorUserId: string): Promise<VehicleAssignment | undefined>;
  fix(actor: FieldDispatchActorContext, input: FixVehicle, check: AssignmentCheck): Promise<VehicleAssignment>;
  release(actor: FieldDispatchActorContext, vehicleId: string): Promise<boolean>;
  history(actor: FieldDispatchActorContext, vehicleId: string): Promise<VehicleAssignment[]>;
}
export const vehicleAlreadyFixed = () => new FieldDispatchError(409, "VEHICLE_ASSIGNMENT_CONFLICT", "vehicle_already_fixed", "Este carro está com outro técnico. Confirme a troca do responsável.");
export const assignmentConflict = () => new FieldDispatchError(409, "VEHICLE_ASSIGNMENT_CONFLICT", "vehicle_assignment_conflict", "O vínculo mudou. Atualize a lista e tente novamente.");

export class InMemoryVehicleAssignmentRepository implements VehicleAssignmentRepository {
  async responsibilityHistory(actor: FieldDispatchActorContext, vehicleId: string): Promise<{ fixed: VehicleAssignment[]; calls: VehicleCallHistory }> {
    return this.serialize(async () => {
      const fixed = await this.history(actor, vehicleId);
      const { getMemoryFieldDispatchRepositoryForTests } = await import("../field-dispatch/field-dispatch.service.js");
      return { fixed, calls: await getMemoryFieldDispatchRepositoryForTests().vehicleHistory(actor.tenantId, vehicleId) };
    });
  }
  private readonly rows: VehicleAssignment[] = [];
  private tail: Promise<unknown> = Promise.resolve();
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  async activeForVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<VehicleAssignment[]> {
    return this.rows.filter(row => row.tenantId === tenantId && row.endedAt === null && vehicleIds.includes(row.vehicleId)).map(row => ({ ...row }));
  }
  async fixedForOperator(tenantId: string, operatorUserId: string): Promise<VehicleAssignment | undefined> {
    const row = this.rows.find(row => row.tenantId === tenantId && row.operatorUserId === operatorUserId && row.endedAt === null);
    return row ? { ...row } : undefined;
  }
  fix(actor: FieldDispatchActorContext, input: FixVehicle, check: AssignmentCheck): Promise<VehicleAssignment> {
    return this.serialize(async () => {
      await check();
      const current = this.rows.find(row => row.tenantId === actor.tenantId && row.vehicleId === input.vehicleId && row.endedAt === null);
      if (current && current.operatorUserId !== input.operatorUserId && !input.replace) throw vehicleAlreadyFixed();
      if (current?.operatorUserId === input.operatorUserId) return { ...current, changed: false };
      const now = new Date();
      for (const row of this.rows) {
        if (row.tenantId === actor.tenantId && row.endedAt === null && (row.vehicleId === input.vehicleId || row.operatorUserId === input.operatorUserId)) {
          row.endedAt = now; row.endedBy = actor.userId; row.endReason = "replaced";
        }
      }
      const created: VehicleAssignment = { id: randomUUID(), tenantId: actor.tenantId, vehicleId: input.vehicleId,
        operatorUserId: input.operatorUserId, startedAt: now, startedBy: actor.userId, endedAt: null, endedBy: null, endReason: null };
      this.rows.push(created);
      return { ...created, changed: true };
    });
  }
  release(actor: FieldDispatchActorContext, vehicleId: string): Promise<boolean> {
    return this.serialize(async () => {
      let changed = false;
      for (const row of this.rows) if (row.tenantId === actor.tenantId && row.vehicleId === vehicleId && row.endedAt === null) {
        row.endedAt = new Date(); row.endedBy = actor.userId; row.endReason = "released";
        changed = true;
      }
      return changed;
    });
  }
  async history(actor: FieldDispatchActorContext, vehicleId: string): Promise<VehicleAssignment[]> {
    return this.rows.filter(row => row.tenantId === actor.tenantId && row.vehicleId === vehicleId).slice().sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()).map(row => ({ ...row }));
  }
}

export type VehicleResponsibilityPeriod = {
  readonly operatorUserId: string | null;
  readonly source: "fixed" | "dispatch" | "unknown";
  readonly startedAt: Date;
  endedAt: Date | null;
  endReason: string | null;
};

/** Projeta períodos sem apagar a trilha: chamado aceito vence o fixo; entre chamados, vence o último aceite. */
export function effectiveVehicleHistory(vehicleId: string, fixed: readonly VehicleAssignment[], history: VehicleCallHistory): VehicleResponsibilityPeriod[] {
  type Piece = VehicleResponsibilityPeriod & { sourceId: string; rank: string };
  const pieces: Piece[] = fixed.filter(row => row.vehicleId === vehicleId).map(row => ({ operatorUserId: row.operatorUserId,
    source: "fixed", sourceId: row.id, rank: "", startedAt: row.startedAt, endedAt: row.endedAt, endReason: row.endReason }));
  type State = { vehicleId: string | null; operatorUserId: string | null; accepted: boolean; rank: string; start: Date | null };
  const states = new Map<string, State>();
  const events = [...history.events].sort((a, b) => a.sequence - b.sequence);
  const closedAt = (dispatchId: string) => {
    const row = history.snapshots.find(row => row.id === dispatchId);
    const ends = [row?.completedAt, row?.cancelledAt, row?.failedAt].filter((date): date is Date => Boolean(date));
    return ends.length ? new Date(Math.min(...ends.map(date => date.getTime()))) : null;
  };
  const close = (id: string, state: State, end: Date | null, reason: string | null) => {
    if (state.vehicleId !== vehicleId || !state.operatorUserId || !state.accepted || !state.start) return;
    if (end && end.getTime() <= state.start.getTime()) return;
    pieces.push({ source: "dispatch", sourceId: id, rank: state.rank, operatorUserId: state.operatorUserId,
      startedAt: state.start, endedAt: end, endReason: reason });
  };
  for (const { event, atKey } of events) {
    const state = states.get(event.dispatchId) ?? { vehicleId: null, operatorUserId: null, accepted: false, rank: "", start: null };
    close(event.dispatchId, state, event.createdAt, event.eventType);
    if (event.eventType === "field_dispatch_created") {
      state.vehicleId = typeof event.metadata.towVehicleId === "string" ? event.metadata.towVehicleId : null;
      state.operatorUserId = typeof event.metadata.operatorUserId === "string" ? event.metadata.operatorUserId : null;
    } else if (event.eventType === "field_dispatch_reassigned") {
      if (Object.hasOwn(event.metadata, "towVehicleId")) state.vehicleId = typeof event.metadata.towVehicleId === "string" ? event.metadata.towVehicleId : null;
      state.operatorUserId = typeof event.metadata.operatorUserId === "string" ? event.metadata.operatorUserId : null;
      state.accepted = false;
    } else if (event.eventType === "field_dispatch_vehicle_changed") {
      state.vehicleId = typeof event.metadata.towVehicleId === "string" ? event.metadata.towVehicleId : null;
    }
    if (event.eventType === "field_dispatch_status_changed" && event.toStatus === "accepted") { state.accepted = true; state.rank = atKey; }
    if (event.toStatus === "completed" || event.toStatus === "cancelled" || event.toStatus === "failed") state.accepted = false;
    state.start = state.accepted ? event.createdAt : null;
    states.set(event.dispatchId, state);
  }
  for (const [id, state] of states) close(id, state, closedAt(id), null);
  // Importação antiga sem eventos suficientes não é prova de responsabilidade de uma pessoa.
  for (const row of history.snapshots) {
    if (row.towVehicleId !== vehicleId || !row.acceptedAt || row.status === "draft" || row.status === "assigned" || row.status === "reassigned") continue;
    const own = events.filter(item => item.event.dispatchId === row.id);
    const complete = own.some(item => item.event.eventType === "field_dispatch_created") && own.some(item => item.event.eventType === "field_dispatch_status_changed" && item.event.toStatus === "accepted");
    const active = !["completed", "cancelled", "failed"].includes(row.status);
    if (complete && (!active || states.get(row.id)?.accepted)) continue;
    pieces.push({ source: "unknown", sourceId: row.id, rank: "~", operatorUserId: null, startedAt: row.acceptedAt,
      endedAt: closedAt(row.id), endReason: null });
  }
  const boundaries = [...new Set(pieces.flatMap(piece => [piece.startedAt.getTime(), ...(piece.endedAt ? [piece.endedAt.getTime()] : [])]))].sort((a, b) => a - b);
  const result: Array<VehicleResponsibilityPeriod & { sourceId: string }> = [];
  for (let index = 0; index < boundaries.length; index++) {
    const start = boundaries[index]!;
    const end = boundaries[index + 1];
    const covering = pieces.filter(piece => piece.startedAt.getTime() <= start && (!piece.endedAt || piece.endedAt.getTime() > start));
    const calls = covering.filter(piece => piece.source !== "fixed").sort((a, b) => b.rank.localeCompare(a.rank));
    const choices = calls.length ? calls.filter(piece => piece.rank === calls[0]!.rank) : covering;
    if (!choices.length) continue;
    const ambiguous = new Set(choices.map(piece => piece.operatorUserId)).size > 1 || choices.some(piece => piece.source === "unknown");
    const chosen = choices[0]!;
    const period = { operatorUserId: ambiguous ? null : chosen.operatorUserId,
      source: ambiguous ? "unknown" as const : chosen.source, sourceId: ambiguous ? "unknown" : chosen.sourceId,
      startedAt: new Date(start), endedAt: end === undefined ? null : new Date(end),
      endReason: chosen.endedAt?.getTime() === end ? chosen.endReason : null };
    const previous = result.at(-1);
    if (previous && previous.sourceId === period.sourceId && previous.operatorUserId === period.operatorUserId && previous.source === period.source && previous.endedAt?.getTime() === start) {
      previous.endedAt = period.endedAt; previous.endReason = period.endReason;
    } else result.push(period);
  }
  return result.reverse().slice(0, 50).map(({ sourceId: _sourceId, ...period }) => period);
}
