import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { LegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { assertLegacyImportIssueDecision } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { parseLegacyImportIssueResolution } from "../src/modules/legacy-import/legacy-import-issues.validators.js";

test("B-LEG-M14-06 C2/C5: decisão exige motivo e devolve somente projeção sem payload", async () => {
  const tenantId = randomUUID();
  const actorUserId = randomUUID();
  const issueId = randomUUID();
  const repository = new MemoryIssueRepository(issueId, tenantId);
  const service = new LegacyImportIssuesService(repository);

  await assert.rejects(
    service.resolve(actor(tenantId, actorUserId), issueId, { state: "resolved", resolutionNote: "" }),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "resolution_note_required",
  );
  const resolved = await service.resolve(actor(tenantId, actorUserId), issueId, {
    state: "resolved",
    resolutionNote: "Data conferida em fonte autorizada.",
  });

  assert.equal(resolved.state, "resolved");
  assert.equal(resolved.resolvedBy, actorUserId);
  assert.equal("payload" in resolved, false);
  assert.deepEqual(repository.audit, {
    actorUserId,
    issueId,
    issueCode: "DATE_IMPOSSIBLE",
    previousState: "open",
    nextState: "resolved",
  });
});

test("B-LEG-M14-06 C2: um único administrador não registra promoção na área de espera", () => {
  assert.throws(
    () => parseLegacyImportIssueResolution({ state: "promoted", resolution_note: "aprovado por um único administrador" }),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "state_invalid",
  );
});

test("B-LEG-M14-06 C4: item blocking aberto impede encerrar o lote", async () => {
  const tenantId = randomUUID();
  const repository = new MemoryIssueRepository(randomUUID(), tenantId);
  repository.openBlocking = 1;
  const service = new LegacyImportIssuesService(repository);
  await assert.rejects(
    service.assertBatchCanClose(tenantId, randomUUID()),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "legacy_import_blocking_issues_open",
  );
});

test("B-LEG-M14-06 C4: MONEY_UNEXPLAINED não pode sair do bloqueio por aceite", async () => {
  const tenantId = randomUUID();
  const issueId = randomUUID();
  const service = new LegacyImportIssuesService(new MemoryIssueRepository(issueId, tenantId, "MONEY_UNEXPLAINED"));
  await assert.rejects(
    service.resolve(actor(tenantId, randomUUID()), issueId, {
      state: "accepted",
      resolutionNote: "Diferença financeira não resolvida.",
    }),
    (error: unknown) => error instanceof Error
      && "reason" in error
      && error.reason === "money_unexplained_cannot_be_accepted",
  );
});

test("B-LEG-M14-06 permissões: financeiro lê, mas não decide; leitura exige permissão de tela", async () => {
  const tenantId = randomUUID();
  const issueId = randomUUID();
  const service = new LegacyImportIssuesService(new MemoryIssueRepository(issueId, tenantId));
  const finance = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["legacy_import:read", "legacy_import:read_holds"] } as never;
  await assert.doesNotReject(service.list(finance, {}));
  await assert.rejects(
    service.resolve(finance, issueId, { state: "accepted", resolutionNote: "Conferência sintética." }),
    (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 403,
  );
  const missingScreen = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["legacy_import:read"] } as never;
  await assert.rejects(
    service.list(missingScreen, {}),
    (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 403,
  );
});

function actor(tenantId: string, userId: string) {
  return { tenantId, userId, roles: ["tenant_admin"], permissions: ["legacy_import:read", "legacy_import:hold_resolve", "legacy_import:read_holds"] } as never;
}

class MemoryIssueRepository implements LegacyImportIssueRepository {
  openBlocking = 0;
  audit?: Record<string, string>;
  constructor(
    private readonly issueId: string,
    private readonly tenantId: string,
    private readonly issueCode: "DATE_IMPOSSIBLE" | "MONEY_UNEXPLAINED" = "DATE_IMPOSSIBLE",
  ) {}

  async list() { return []; }
  async countOpenBlockingIssues() { return this.openBlocking; }
  async resolveIssue(tenantId: string, issueId: string, input: { state: "resolved" | "accepted"; resolutionNote: string; actorUserId: string }) {
    assert.equal(tenantId, this.tenantId);
    assert.equal(issueId, this.issueId);
    assertLegacyImportIssueDecision(this.issueCode, input.state);
    this.audit = {
      actorUserId: input.actorUserId,
      issueId,
      issueCode: this.issueCode,
      previousState: "open",
      nextState: input.state,
    };
    return {
      id: issueId,
      tenant_id: tenantId,
      import_batch_id: randomUUID(),
      source_table: "veiculos",
      source_key_ref: "opaque-reference",
      issue_code: this.issueCode,
      severity: this.issueCode === "MONEY_UNEXPLAINED" ? "blocking" : "review",
      state: input.state,
      reason: "Data inválida preservada para decisão humana.",
      resolution_note: input.resolutionNote,
      resolved_by: input.actorUserId,
      resolved_at: new Date(),
      created_by: null,
      updated_by: input.actorUserId,
      created_at: new Date(),
      updated_at: new Date(),
    } as never;
  }
}
