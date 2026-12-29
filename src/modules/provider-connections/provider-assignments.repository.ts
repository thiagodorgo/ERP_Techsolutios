import type { ProviderConnection } from "./provider-connections.repository.js";
import { containsLikelyProviderKey } from "./provider-key-text.js";

export type ProviderAssignmentContext = Pick<ProviderConnection, "kind" | "environment">;

export interface ProviderAssignmentActor {
  tenantId: string;
  userId: string;
  roles: readonly string[];
}

export type ProviderAssignmentReach =
  | { type: "organization" }
  | { type: "yards"; yardIds: readonly string[] };

export interface ProviderAssignmentView {
  yardId: string;
  yardName: string;
  kind: ProviderAssignmentContext["kind"];
  connectionId: string;
  assignedAt: Date;
  source: "yard";
}

interface ProviderAssignmentBatch {
  kind: ProviderAssignmentContext["kind"];
  yardIds: readonly string[];
  reason: string;
}

export type AssignProviderYards = ProviderAssignmentBatch & { connectionId: string };
export type EndProviderAssignments = ProviderAssignmentBatch & ProviderAssignmentContext;

export interface ProviderAssignmentSlot extends ProviderAssignmentContext {
  yardId: string;
  connectionId: string;
}

export interface LiveProviderAssignment extends ProviderAssignmentSlot {
  id: string;
}

export interface ProviderAssignmentAudit extends ProviderAssignmentContext {
  assignmentId: string;
  action: "provider_assignment.changed" | "provider_assignment.ended";
  yardId: string;
  connectionId: string;
  fromConnectionId: string | null;
  toConnectionId: string | null;
  reason: string;
}

// Each transaction is bound to the same organization and actor, including the scope and audit queries.
export type ProviderAssignmentConnection = Pick<ProviderConnection, "id" | "kind" | "environment" | "status">;

export interface ProviderAssignmentsTransaction {
  readActorYardScope(): Promise<ProviderAssignmentReach>;
  readYards(yardIds: readonly string[]): Promise<readonly { id: string; active: boolean }[]>;
  readConnection(id: string): Promise<ProviderAssignmentConnection | null>;
  listLive(context: ProviderAssignmentContext, reach: ProviderAssignmentReach): Promise<ProviderAssignmentView[]>;
  readLive(context: ProviderAssignmentContext, yardIds: readonly string[]): Promise<readonly LiveProviderAssignment[]>;
  endLive(assignment: LiveProviderAssignment, endedAt: Date, reason: string): Promise<boolean>;
  insertLive(assignment: ProviderAssignmentSlot, assignedAt: Date): Promise<string | null>;
  appendAudit(entry: ProviderAssignmentAudit): Promise<void>;
}

export type ResolveProviderAssignmentScope = (
  reader: Pick<ProviderAssignmentsTransaction, "readActorYardScope">,
) => Promise<ProviderAssignmentReach>;

export interface ProviderAssignmentsRepository {
  listAssignments(actor: ProviderAssignmentActor, context: ProviderAssignmentContext,
    resolveScope: ResolveProviderAssignmentScope): Promise<ProviderAssignmentView[]>;
  assignYards(actor: ProviderAssignmentActor, input: AssignProviderYards,
    resolveScope: ResolveProviderAssignmentScope): Promise<{ changed: number }>;
  endAssignments(actor: ProviderAssignmentActor, input: EndProviderAssignments,
    resolveScope: ResolveProviderAssignmentScope): Promise<{ changed: number }>;
}

export function providerAssignmentError(code: string, status: 404 | 409 | 422): never {
  throw Object.assign(new Error(code), { code, status });
}

type RunAssignmentTransaction = <T>(actor: ProviderAssignmentActor,
  work: (tx: ProviderAssignmentsTransaction) => Promise<T>) => Promise<T>;

/** `confirmed` só é usado pelo aplicador do pedido confirmado: a rota direta sempre recusa a mudança protegida. */
export function createProviderAssignmentsRepository(run: RunAssignmentTransaction,
  { confirmed = false }: { confirmed?: boolean } = {}): ProviderAssignmentsRepository {
  function change(actor: ProviderAssignmentActor, input: AssignProviderYards | EndProviderAssignments,
    resolveScope: ResolveProviderAssignmentScope) {
    return run(actor, async tx => {
      const reach = await resolveScope({ readActorYardScope: () => tx.readActorYardScope() });
      const yardIds = [...new Set(input.yardIds)];
      if (yardIds.length === 0) providerAssignmentError("empty_yards", 422);
      if (yardIds.length > 200) providerAssignmentError("too_many_yards", 422);

      const reason = input.reason.trim();
      if (!reason || containsLikelyProviderKey(reason)) providerAssignmentError("invalid_reason", 422);

      if (reach.type === "yards") {
        const allowed = new Set(reach.yardIds);
        if (yardIds.some(id => !allowed.has(id))) providerAssignmentError("yard_not_found", 404);
      }
      const yards = await tx.readYards(yardIds);
      if (yards.length !== yardIds.length) providerAssignmentError("yard_not_found", 404);

      const kind = input.kind;
      let environment: ProviderAssignmentContext["environment"];
      let connectionId: string | null = null;
      if ("connectionId" in input) {
        if (yards.some(yard => !yard.active)) providerAssignmentError("yard_inactive", 422);
        const connection = await tx.readConnection(input.connectionId);
        if (!connection) providerAssignmentError("connection_not_found", 404);
        if (connection.kind !== kind) providerAssignmentError("kind_mismatch", 422);
        if (connection.status !== "active") providerAssignmentError("connection_not_active", 422);
        environment = connection.environment;
        connectionId = connection.id;
      } else {
        environment = input.environment;
      }

      const context = { kind, environment };
      const live = new Map((await tx.readLive(context, yardIds)).map(row => [row.yardId, row]));
      const changedYards = yardIds.filter(id => (live.get(id)?.connectionId ?? null) !== connectionId);
      if (!confirmed && changedYards.length && kind === "payment" && environment === "production") {
        providerAssignmentError("second_confirmation_required", 422);
      }

      const timestamp = new Date();
      for (const yardId of changedYards) {
        const previous = live.get(yardId);
        if (previous && !await tx.endLive(previous, timestamp, reason)) {
          providerAssignmentError("assignment_conflict", 409);
        }
        const assignmentId = connectionId === null
          ? previous?.id
          : await tx.insertLive({ ...context, yardId, connectionId }, timestamp);
        const fromConnectionId = previous?.connectionId ?? null;
        const auditedConnectionId = connectionId ?? fromConnectionId;
        if (!assignmentId || !auditedConnectionId) providerAssignmentError("assignment_conflict", 409);

        await tx.appendAudit({
          ...context, assignmentId, yardId, reason,
          action: connectionId === null ? "provider_assignment.ended" : "provider_assignment.changed",
          connectionId: auditedConnectionId,
          fromConnectionId,
          toConnectionId: connectionId,
        });
      }
      return { changed: changedYards.length };
    });
  }

  return {
    listAssignments: (actor, context, resolveScope) => run(actor, async tx => {
      const reach = await resolveScope({ readActorYardScope: () => tx.readActorYardScope() });
      return tx.listLive(context, reach);
    }),
    assignYards: change,
    endAssignments: change,
  };
}
