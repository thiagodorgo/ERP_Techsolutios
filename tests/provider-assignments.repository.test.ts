import assert from "node:assert/strict";
import test from "node:test";
import {
  createProviderAssignmentsRepository,
  type ProviderAssignmentAudit,
  type LiveProviderAssignment,
  type ProviderAssignmentSlot,
  type ProviderAssignmentsTransaction,
} from "../src/modules/provider-connections/provider-assignments.repository.js";

const actor = { tenantId: "tenant", userId: "operator", roles: ["tenant_admin"] };
const sandbox = { kind: "payment", environment: "sandbox" } as const;
const production = { kind: "payment", environment: "production" } as const;
const organization = async () => ({ type: "organization" } as const);
const original = { id: "old", yardId: "yard-b", connectionId: "previous", ...sandbox, ended: false };
const liveProduction = { ...original, id: "live", connectionId: "production", ...production };

function setup(options: { failAudit?: boolean; conflict?: boolean } = {}) {
  let rows: (LiveProviderAssignment & { ended: boolean })[] = [original, liveProduction];
  const audit: ProviderAssignmentAudit[] = [];
  const yards = ["yard-a", "yard-b", ...Array.from({ length: 98 }, (_, i) => `yard-${i}`)];
  let transactionCount = 0;
  let writes = 0;

  const repository = createProviderAssignmentsRepository(async (identity, work) => {
    assert.deepEqual(identity, actor);
    transactionCount++;
    let pending = rows.map(row => ({ ...row }));
    const pendingAudit: ProviderAssignmentAudit[] = [];
    const matches = (row: ProviderAssignmentSlot, scope: Pick<ProviderAssignmentSlot, "kind" | "environment">) =>
      row.kind === scope.kind && row.environment === scope.environment;
    const tx: ProviderAssignmentsTransaction = {
      async readActorYardScope() { return { type: "yards", yardIds: ["yard-b"] }; },
      async readYards(yardIds) {
        return yards.filter(id => yardIds.includes(id)).map(id => ({ id, active: true }));
      },
      async readConnection(id) {
        if (id === "next") return { id, ...sandbox, status: "active" };
        if (id === "production") return { id, ...production, status: "active" };
        return null;
      },
      async readLive(scope, yardIds) {
        return pending.filter(row => !row.ended && matches(row, scope) && yardIds.includes(row.yardId));
      },
      async listLive(scope, reach) {
        return pending.filter(row => !row.ended && matches(row, scope)
          && (reach.type === "organization" || reach.yardIds.includes(row.yardId)))
          .sort((left, right) => left.yardId.localeCompare(right.yardId))
          .map(row => ({
            yardId: row.yardId, yardName: row.yardId, kind: row.kind, connectionId: row.connectionId,
            assignedAt: new Date(0), source: "yard",
          }));
      },
      async endLive(previous) {
        writes++;
        pending = pending.map(row => row.id === previous.id ? { ...row, ended: true } : row);
        return true;
      },
      async insertLive(draft) {
        writes++;
        if (options.conflict) return null;
        const id = `new-${draft.yardId}`;
        pending.push({ id, yardId: draft.yardId, connectionId: draft.connectionId,
          kind: draft.kind, environment: draft.environment, ended: false });
        return id;
      },
      async appendAudit(entry) {
        writes++;
        if (options.failAudit) throw new Error("audit unavailable");
        pendingAudit.push(entry);
      },
    };
    const result = await work(tx);
    audit.push(...pendingAudit);
    rows = pending;
    return result;
  });
  return {
    repository, audit,
    get rows() { return rows; },
    get writes() { return writes; },
    get transactionCount() { return transactionCount; },
  };
}

const batch = { kind: "payment", yardIds: ["yard-b", "yard-a"], reason: "Troca de conta", connectionId: "next" } as const;

test("T-F3-03: a troca guarda histórico e de/para na ordem do lote, sem duplicar no reenvio", async () => {
  const fixture = setup();
  const { repository, audit } = fixture;
  assert.deepEqual(await repository.assignYards(actor, batch, organization), { changed: 2 });
  assert.deepEqual(await repository.assignYards(actor, batch, organization), { changed: 0 });
  assert.deepEqual(audit.map(({ action, yardId, fromConnectionId, toConnectionId }) =>
    [action, yardId, fromConnectionId, toConnectionId]), [
    ["provider_assignment.changed", "yard-b", "previous", "next"],
    ["provider_assignment.changed", "yard-a", null, "next"],
  ]);
  assert.deepEqual(await repository.listAssignments(actor, sandbox, organization),
    ["yard-a", "yard-b"].map(yardId => ({
      yardId, yardName: yardId, kind: "payment", connectionId: "next", assignedAt: new Date(0), source: "yard",
    })));
  assert.deepEqual(fixture.rows.filter(row => row.ended), [{ ...original, ended: true }]);
});

test("T-F3-06: o último pátio de um lote de 100 inválido impede qualquer escrita", async () => {
  const fixture = setup();
  const yardIds = ["yard-b", ...Array.from({ length: 98 }, (_, i) => `yard-${i}`), "missing"];
  await assert.rejects(fixture.repository.assignYards(actor, { ...batch, yardIds }, organization),
    { code: "yard_not_found", status: 404 });
  assert.equal(fixture.writes, 0);
  assert.deepEqual(fixture.rows, [original, liveProduction]);
  assert.deepEqual(fixture.audit, []);
});

test("T-F3-06: falha na trilha reverte encerramento e inserção juntos", async () => {
  const fixture = setup({ failAudit: true });
  await assert.rejects(fixture.repository.assignYards(actor, batch, organization), { message: "audit unavailable" });
  assert.equal(fixture.writes, 3);
  assert.equal(fixture.transactionCount, 1);
  assert.deepEqual(fixture.rows, [original, liveProduction]);
  assert.deepEqual(fixture.audit, []);
});

test("T-F3-09/17: encerrar retira só a viva do ambiente correto e mantém seu histórico", async () => {
  const fixture = setup();
  const input = { ...sandbox, yardIds: batch.yardIds, reason: "Voltar ao padrão" };
  assert.deepEqual(await fixture.repository.endAssignments(actor, input, organization), { changed: 1 });
  assert.deepEqual(await fixture.repository.endAssignments(actor, input, organization), { changed: 0 });
  assert.deepEqual(await fixture.repository.listAssignments(actor, sandbox, organization), []);
  assert.deepEqual(fixture.rows, [{ ...original, ended: true }, liveProduction]);
  assert.deepEqual(fixture.audit.map(({ action, fromConnectionId, toConnectionId }) =>
    [action, fromConnectionId, toConnectionId]), [["provider_assignment.ended", "previous", null]]);
});

test("T-F3-10: conflito ao gravar a nova viva reverte o encerramento", async () => {
  const fixture = setup({ conflict: true });
  await assert.rejects(fixture.repository.assignYards(actor, batch, organization),
    { code: "assignment_conflict", status: 409 });
  assert.deepEqual(fixture.rows, [original, liveProduction]);
  assert.deepEqual(fixture.audit, []);
});

test("E1.3: o alcance lido na unidade restringe a leitura e rejeita o lote inteiro", async () => {
  const fixture = setup();
  const delegate = (scope: Pick<ProviderAssignmentsTransaction, "readActorYardScope">) => scope.readActorYardScope();
  assert.deepEqual((await fixture.repository.listAssignments(actor, sandbox, delegate)).map(row => row.yardId), ["yard-b"]);
  await assert.rejects(fixture.repository.assignYards(actor, batch, delegate), { code: "yard_not_found", status: 404 });
  assert.equal(fixture.writes, 0);
});

test("E1.5: pagamento de produção aceita lote sem mudança e recusa mudança real", async () => {
  const fixture = setup();
  const input = { ...batch, connectionId: "production" };
  assert.deepEqual(await fixture.repository.assignYards(actor, { ...input, yardIds: ["yard-b"] }, organization), { changed: 0 });
  await assert.rejects(fixture.repository.assignYards(actor, input, organization),
    { code: "second_confirmation_required", status: 422 });
  await assert.rejects(fixture.repository.endAssignments(actor, { ...production, yardIds: batch.yardIds, reason: batch.reason }, organization),
    { code: "second_confirmation_required", status: 422 });
  assert.equal(fixture.writes, 0);
});
