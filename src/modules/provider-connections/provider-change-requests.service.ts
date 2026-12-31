import { randomUUID, timingSafeEqual } from "node:crypto";
import { keyForVersion, type VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import type { VaultSecret } from "../subscription-billing/vault/vault-secret.js";
import { isIndependentConfirmer, reachesProviderChange, type ConfirmerIndependence, type ProviderAuthorityGate, type ProviderNeed } from "./provider-authority.js";
import type { ProviderAssignmentReach } from "./provider-assignments.repository.js";
import { applyProviderChange } from "./provider-change-applier.js";
import {
  listQualifiedConfirmers, writeProviderChangeNotices, writeProviderChangeRequestedNotices,
} from "./provider-change-notices.js";
import {
  PROTECTED_CONTEXT, type ChangeTargetConnection, type ProviderApprovalBasis, type ProviderChangeActor,
  type ProviderChangeRequest, type ProviderChangeTarget, type ProviderChangeTransaction,
} from "./provider-change-requests.repository.js";
import { canonicalJson, sha256, snapshotProviderChange } from "./provider-change-snapshot.js";
import { pickProviderConnectionAuditMetadata } from "./provider-connections.audit.js";
import { matchesEnvironmentPattern, providerCatalog } from "./provider-connections.catalog.js";
import { providerChangeReceipt, providerChangeRequestView } from "./provider-connections.dto.js";
import {
  parseChangeReason, parseChangeStatus, parseProviderChange, type ProviderChangeInput,
} from "./provider-connections.validators.js";
import { openPendingProviderValue, pendingValueMac, sealPendingProviderValue } from "./provider-connections.vault.js";

export function changeRequestError(status: number, code: string): Error {
  return Object.assign(new Error(code), { code, status });
}

/** A confirmação conserva o motivo de negócio da CDC para falta de autoridade. */
function confirmationAuthorityRefusal(error: unknown): never {
  if (error instanceof Error && "status" in error && error.status === 403 && error.message === "forbidden") {
    throw changeRequestError(403, "permission_required");
  }
  throw error;
}

/**
 * Recusa que precisa ser gravada: o pedido venceu ou ficou velho. O serviço a DEVOLVE em vez de lançar, para a transação
 * confirmar o encerramento; quem abriu a transação a transforma em erro depois do commit.
 */
export class CommittedRefusal {
  constructor(readonly status: number, readonly code: string) {}
}

type AppliedRequest = ProviderChangeRequest & { approvalBasis: ProviderApprovalBasis; decidedBy: string };

function requestDigest(input: Omit<ProviderChangeInput, "value" | "clientActionId">): string {
  return sha256(canonicalJson(input));
}

function readableText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= 16 && value.length <= 4096;
}

/**
 * Pedido de mudança da conta de pagamento de produção. Uma instância vale para UMA transação: as leituras, a aplicação,
 * a trilha, o aviso e o encerramento do pedido entram juntos ou não entram.
 */
export class ProviderChangeRequestsService {
  constructor(
    private readonly tx: ProviderChangeTransaction,
    private readonly actor: ProviderChangeActor,
    private readonly keys: VaultKeyProvider,
    private readonly gate: ProviderAuthorityGate,
  ) {}

  async list(query: Record<string, unknown>) {
    const reach = await this.reach("provider_connections:read");
    const status = parseChangeStatus(query.status);
    await this.expireOverdue();
    const visible = (await this.tx.listRequests(status)).filter(request => reachesProviderChange(reach, request));
    const views = [];
    for (const request of visible) {
      if (request.status !== "pending") {
        views.push(providerChangeRequestView(request, null, false));
        continue;
      }
      const reader = this.tx;
      const liveRecipientIds = await listQualifiedConfirmers(reader, request);
      views.push(providerChangeRequestView(request, liveRecipientIds.length > 0 ? "ready" : "no_confirmer", await this.canConfirm(request)));
    }
    return views;
  }

  async create(body: unknown): Promise<{ replayed: boolean; request: ReturnType<typeof providerChangeReceipt> }> {
    const { tx, actor } = this;
    const reach = await this.reach("provider_connections:manage");
    const { change, clientActionId, reason, value } = parseProviderChange(body);
    await this.expireOverdue();

    const publicChange = { change, reason };
    const digest = requestDigest(publicChange);
    const existing = await tx.findByAction(actor.userId, clientActionId);
    if (existing) return this.replay(reach, existing, digest, clientActionId, value);

    // O reconhecimento sai do banco, nesta transação. Campo, papel ou cabeçalho do cliente não contam.
    const appliesOnCreation = await this.gate.recognizeGroupManager(); // create
    if (!reachesProviderChange(reach, change)) {
      throw change.yardIds.length ? changeRequestError(404, "yard_not_found") : changeRequestError(403, "forbidden");
    }
    // Quem aplica na hora trava o alvo antes de validar; quem só pede lê sem travar e a confirmação confere de novo.
    const snapshot = await snapshotProviderChange(tx, change, { lock: appliesOnCreation });
    await this.assertProtectedAndValid(change, value);

    const id = randomUUID();
    const sealed = change.operation === "rotate_credential"
      ? this.sealValue(id, clientActionId, change, value as string)
      : { pendingValue: null, valueMac: null, valueMacKeyVersion: null };
    const request = await tx.insertRequest({
      id, clientActionId, ...change, ...sealed, ...snapshot, requestDigest: digest, reason, proposedBy: actor.userId,
    });
    if (!request) {
      const winner = await tx.findByAction(actor.userId, clientActionId);
      if (!winner) throw changeRequestError(409, "change_conflict");
      return this.replay(reach, winner, digest, clientActionId, value);
    }

    if (!appliesOnCreation) await this.recordRequested(tx, request);
    // group manager: straight to apply (E2.6 steps 7 and 8)
    const result = appliesOnCreation ? await this.applyAndClose(request, "group_manager", reason) : request;
    return { replayed: false, request: providerChangeReceipt(result) };
  }

  async confirm(requestId: string, body: unknown): Promise<{ id: string; status: "applied" } | CommittedRefusal> {
    const { tx, gate } = this;
    await gate.authorize("provider_connections:manage").catch(confirmationAuthorityRefusal);
    const input = (body ?? {}) as { reason?: unknown; stateHash?: unknown };
    const decisionReason = parseChangeReason(input.reason);

    const request = await this.lockRequest(requestId);
    // Releia o alcance com a linha travada, antes de consultar estado ou prazo e antes de qualquer escrita.
    await this.assertReach(request, true).catch(confirmationAuthorityRefusal); // confirm
    await this.expireOverdue(request.id);
    if (request.status !== "pending") throw changeRequestError(409, "request_not_pending");
    if (request.overdue) return this.markExpired(request);

    if (request.proposedBy === this.actor.userId) throw changeRequestError(409, "same_actor");
    const independence = await isIndependentConfirmer(gate, request, this.actor, tx);
    if (independence === null) throw changeRequestError(403, "confirmer_not_independent");
    if (input.stateHash !== request.stateHash) throw changeRequestError(409, "hash_mismatch");

    const current = await snapshotProviderChange(tx, request, { lock: true });
    if (current.stateHash !== request.stateHash) return this.markStale(request);

    const applied = await this.applyAndClose(request, "second_user", decisionReason, independence);
    return { id: applied.id, status: "applied" };
  }

  async cancel(requestId: string, body: unknown): Promise<{ id: string; status: "cancelled" }> {
    const { tx, actor, gate } = this;
    await gate.authorize("provider_connections:manage");
    const decisionReason = parseChangeReason((body as { reason?: unknown } | null | undefined)?.reason);
    const request = await this.lockRequest(requestId);
    await this.assertReach(request);
    if (request.status !== "pending" || request.overdue) throw changeRequestError(409, "request_not_pending");
    await this.expireOverdue(request.id);
    if (!await tx.closeRequest(request.id, { status: "cancelled", decidedBy: actor.userId, decisionReason })) {
      throw changeRequestError(409, "request_not_pending");
    }
    await this.record(request, "provider_change.cancelled", { decidedBy: actor.userId, reason: decisionReason });
    return { id: request.id, status: "cancelled" };
  }

  private async canConfirm(request: ProviderChangeRequest): Promise<boolean> {
    try {
      await this.assertReach(request);
      return await this.confirmationRefusal(request) === null;
    } catch (error) {
      if (error instanceof Error && "status" in error &&
          ((error.status === 403 && error.message === "forbidden") ||
           (error.status === 404 && error.message === "change_request_not_found"))) return false;
      throw error;
    }
  }

  private async confirmationRefusal(request: ProviderChangeRequest): Promise<"same_actor" | "confirmer_not_independent" | null> {
    if (request.proposedBy === this.actor.userId) return "same_actor";
    return await isIndependentConfirmer(this.gate, request, this.actor, this.tx) ? null : "confirmer_not_independent";
  }

  private async reach(need: ProviderNeed, lock = false): Promise<ProviderAssignmentReach> {
    return await this.gate.authorize(need, lock) === "organization" ? { type: "organization" } : this.tx.readActorYardScope();
  }

  /** Pedido fora do alcance responde o mesmo que pedido inexistente, como na lista. */
  private async assertReach(request: ProviderChangeRequest, lock = false) {
    if (!reachesProviderChange(await this.reach("provider_connections:manage", lock), request)) {
      throw changeRequestError(404, "change_request_not_found");
    }
  }

  private async lockRequest(id: string) {
    const request = await this.tx.lockRequest(id);
    if (!request) throw changeRequestError(404, "change_request_not_found");
    return request;
  }

  /** Mesma ação do cliente: devolve o pedido original, ou recusa se o conteúdo ou o segredo mudou. */
  private replay(reach: ProviderAssignmentReach, existing: ProviderChangeRequest, digest: string, clientActionId: string, value: unknown) {
    if (!reachesProviderChange(reach, existing)) throw changeRequestError(404, "change_request_not_found");
    if (existing.requestDigest !== digest) throw changeRequestError(409, "idempotency_conflict");
    if (existing.operation === "rotate_credential") {
      const macKey = keyForVersion(this.keys, existing.valueMacKeyVersion!);
      if (macKey === null) throw changeRequestError(503, "vault_unavailable");
      if (typeof value !== "string") throw changeRequestError(409, "idempotency_conflict");
      const mac = pendingValueMac(macKey, this.valueBinding(clientActionId, existing), value);
      const storedMac = Buffer.from(existing.valueMac!);
      if (storedMac.length !== mac.length || !timingSafeEqual(storedMac, mac)) throw changeRequestError(409, "idempotency_conflict"); // secret replay
    }
    return { replayed: true, request: providerChangeReceipt(existing) };
  }

  private valueBinding(clientActionId: string, change: ProviderChangeTarget) {
    return {
      tenantId: this.actor.tenantId, proposedBy: this.actor.userId, clientActionId,
      connectionId: change.connectionId!, credentialKind: change.credentialKind!,
    };
  }

  private sealValue(requestId: string, clientActionId: string, change: ProviderChangeTarget, value: string) {
    const key = this.keys.current();
    if (!key) throw changeRequestError(503, "vault_unavailable");
    return {
      pendingValue: sealPendingProviderValue(value, key, {
        tenantId: this.actor.tenantId, requestId, connectionId: change.connectionId!, credentialKind: change.credentialKind!,
      }),
      valueMac: pendingValueMac(key, this.valueBinding(clientActionId, change), value),
      valueMacKeyVersion: key.version,
    };
  }

  private openValue(request: ProviderChangeRequest): VaultSecret | null {
    if (request.operation !== "rotate_credential") return null;
    const pendingKey = request.pendingValue && keyForVersion(this.keys, request.pendingValue.keyVersion);
    if (!request.pendingValue || !pendingKey) throw changeRequestError(503, "vault_unavailable"); // pending key
    try {
      return openPendingProviderValue(request.pendingValue, pendingKey, {
        tenantId: this.actor.tenantId, requestId: request.id,
        connectionId: request.connectionId!, credentialKind: request.credentialKind!,
      });
    } catch {
      throw changeRequestError(503, "vault_unavailable");
    }
  }

  /** As mesmas validações da rota direta, mais a recusa do que não precisa de segunda confirmação. */
  private async assertProtectedAndValid(change: ProviderChangeTarget, value: unknown) {
    const { tx } = this;
    const notRequired = () => changeRequestError(422, "confirmation_not_required");
    let connection: ChangeTargetConnection | null = null;
    if (change.connectionId) {
      connection = await tx.readConnection(change.connectionId, false);
      if (!connection) throw changeRequestError(404, "connection_not_found");
      if (connection.kind !== PROTECTED_CONTEXT.kind || connection.environment !== PROTECTED_CONTEXT.environment) throw notRequired();
    }

    switch (change.operation) {
      case "activate_connection": {
        if (connection!.status !== "draft") throw changeRequestError(422, "invalid_transition");
        const provider = connection!.provider as keyof typeof providerCatalog;
        if (providerCatalog[provider].apiTokenPattern === null) throw changeRequestError(422, "environment_unverifiable");
        const token = await tx.readLiveApiToken(connection!.id);
        if (!matchesEnvironmentPattern(provider, PROTECTED_CONTEXT.environment, token.reveal())) {
          throw changeRequestError(422, "credential_environment_mismatch");
        }
        return;
      }
      case "set_default":
        if (connection!.status !== "active") throw changeRequestError(422, "connection_not_active");
        if (await tx.readCurrentDefaultId(false) === connection!.id) throw changeRequestError(422, "invalid_transition");
        return;
      case "rotate_credential": {
        // Conexão em rascunho troca a chave pela rota direta, com uma pessoa.
        if (connection!.status === "draft") throw notRequired();
        if (connection!.status !== "active") throw changeRequestError(422, "connection_not_active");
        const provider = connection!.provider as keyof typeof providerCatalog;
        if (!providerCatalog[provider].credentialKinds.includes(change.credentialKind!) || !readableText(value)) {
          throw changeRequestError(422, "invalid_credential");
        }
        if (change.credentialKind !== "api_token") return;
        if (providerCatalog[provider].apiTokenPattern === null) throw changeRequestError(422, "environment_unverifiable");
        if (!matchesEnvironmentPattern(provider, PROTECTED_CONTEXT.environment, value)) {
          throw changeRequestError(422, "credential_environment_mismatch");
        }
        return;
      }
      case "assign_yards":
      case "end_assignments": {
        const yards = await tx.readYards(change.yardIds);
        if (yards.length !== change.yardIds.length) throw changeRequestError(404, "yard_not_found");
        if (change.operation === "assign_yards") {
          if (connection!.status !== "active") throw changeRequestError(422, "connection_not_active");
          if (yards.some(yard => !yard.active)) throw changeRequestError(422, "yard_inactive");
        }
        const live = new Map((await tx.readLiveAssignments(change.yardIds, false)).map(row => [row.yardId, row.connectionId]));
        if (change.yardIds.every(id => (live.get(id) ?? null) === change.connectionId)) throw notRequired();
      }
    }
  }

  /** Aplica a mudança, grava a trilha e o aviso e encerra o pedido. Qualquer falha desfaz a transação inteira. */
  private async applyAndClose(
    request: ProviderChangeRequest, approvalBasis: ProviderApprovalBasis, decisionReason: string,
    independence: ConfirmerIndependence = { via: "group_manager", designationId: null },
  ): Promise<ProviderChangeRequest> {
    const { tx, actor } = this;
    const decidedBy = actor.userId;
    const confirmation = { confirmedVia: independence.via, confirmerDesignationId: independence.designationId };
    await applyProviderChange(tx, { request, decidedBy, approvalBasis, ...confirmation, pendingValue: this.openValue(request) });
    const applied: AppliedRequest = { ...request, status: "applied", approvalBasis, decidedBy, decisionReason, ...confirmation };
    await this.record(applied, "provider_change.applied", { decidedBy, approvalBasis, ...confirmation, reason: decisionReason });
    await writeProviderChangeNotices(tx, applied); // applied
    // O prazo é conferido de novo pelo relógio do banco no próprio UPDATE.
    if (!await tx.closeRequest(request.id, { status: "applied", approvalBasis, decidedBy, decisionReason, confirmerDesignationId: independence.designationId })) {
      throw changeRequestError(409, "request_not_pending");
    }
    return applied;
  }

  private async recordRequested(tx: ProviderChangeTransaction, request: ProviderChangeRequest) {
    const recipientIds = await listQualifiedConfirmers(tx, request);
    await this.record(request, "provider_change.requested", { reason: request.reason, confirmationRecipientUserIds: recipientIds });
    await writeProviderChangeRequestedNotices(tx, request, recipientIds); // requested
  }

  private async markExpired(request: ProviderChangeRequest): Promise<CommittedRefusal> {
    await this.tx.closeRequest(request.id, { status: "expired" });
    await this.record(request, "provider_change.expired", {}, null);
    return new CommittedRefusal(409, "request_expired");
  }

  private async markStale(request: ProviderChangeRequest): Promise<CommittedRefusal> {
    await this.tx.closeRequest(request.id, { status: "stale" });
    await this.record(request, "provider_change.stale", {});
    return new CommittedRefusal(409, "state_changed");
  }

  private async expireOverdue(exceptId?: string) {
    for (const request of await this.tx.expireOverdue(exceptId)) await this.record(request, "provider_change.expired", {}, null);
  }

  private record(
    request: ProviderChangeRequest, action: string, extra: Record<string, unknown>, actorUserId: string | null = this.actor.userId,
  ) {
    const auditRaw = {
      action, changeRequestId: request.id, operation: request.operation, kind: request.kind, environment: request.environment,
      connectionId: request.connectionId, yardIds: request.yardIds, credentialKind: request.credentialKind,
      proposedBy: request.proposedBy, ...(actorUserId === null ? {} : { actorRoles: [...this.actor.roles] }), ...extra,
    };
    return this.tx.appendRequestAudit({
      requestId: request.id, action, actorUserId,
      metadata: pickProviderConnectionAuditMetadata(auditRaw), // provider_change audit
    });
  }
}
