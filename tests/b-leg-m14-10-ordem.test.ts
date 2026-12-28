import assert from "node:assert/strict";
import test from "node:test";
import type { LegacyImportBatch } from "@prisma/client";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { m08Input } from "./helpers/legacy-m08-input.js";
import type { LegacyImportLeaseIdentity, LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";

import type { M01StatusEntry } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { planM01Projection } from "../src/modules/legacy-import/importers/m01-projection.js";
import { planProcessPartyLinks } from "../src/modules/legacy-import/importers/m08-process-links.js";

// B-LEG-M14-10 · F10-ORDEM · classificador puro planProcessPartyLinks.
// T-42-PLANO e T-47-PLANO: os passos vêm do projetor real (planM01Projection) sobre
// fixture sintética; os vínculos chegam já particionados pelo chamador.

const status = (entry: Partial<M01StatusEntry> & Pick<M01StatusEntry, "code" | "modeA">): M01StatusEntry => ({
  label: entry.code,
  classWithExit: entry.modeA ? "trabalho" : "historico",
  classWithoutExit: entry.modeA ? "trabalho" : "espera",
  holdReason: entry.modeA ? null : "sem_data_saida_fisica",
  physicalPresence: entry.modeA ? "presente" : "encerrado",
  impoundStatus: entry.modeA ? "ACTIVE_CUSTODY" : null,
  dependency: null,
  ...entry,
});

const context = {
  actorTenantId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  statusMap: new Map([
    ["1", status({ code: "1", modeA: true })],
    ["2", status({ code: "2", modeA: false })],
  ]),
  yardMap: new Map([
    ["P1", "11111111-1111-1111-1111-111111111111"],
    ["P3", "55555555-5555-5555-5555-555555555555"],
  ]),
  testYardKeys: new Set<string>(),
  branchMap: new Map([["E1", "22222222-2222-2222-2222-222222222222"]]),
  // P3 está no mapa de pátios mas NÃO tem perfil: pátio sem perfil vai para a espera.
  profileByYardMap: new Map([["P1", "33333333-3333-3333-3333-333333333333"]]),
  originAuthorityMap: new Map([["O1", "Órgão de origem"]]),
  cutoverDate: "2026-11-18",
};

const records = [
  { sourceKey: "V-AB-1", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2019-06-10", ve_hora_entrada: "14:30", ve_data_saida: null },
  { sourceKey: "V-HI-1", ve_apagado: "N", ve_status: "2", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2018-05-01", ve_data_saida: "2019-01-01" },
  { sourceKey: "V-EX-1", ve_apagado: "S", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2019-06-10" },
  { sourceKey: "V-PER-1", ve_apagado: "N", ve_status: "1", ve_patio: "P3", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2019-06-10" },
  { sourceKey: "V-ORI-1", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "OUTRA", ve_data_entrada: "2019-06-10" },
  { sourceKey: "V-FAL-1", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2019-07-10" },
  { sourceKey: "V-PEN-1", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2019-08-10" },
];

// Passos REAIS do projetor sobre a fixture sintética (âncora do plano M01).
const steps = planM01Projection(records, context);

const PROC_AB = "90000000-0000-4000-8000-0000000000a1";
const PROC_HI = "90000000-0000-4000-8000-0000000000b1";

// IDs de processo resolvidos pelo de-para no contexto da passada.
const processIds = new Map<string, string>([
  ["V-AB-1", PROC_AB],
  ["V-HI-1", PROC_HI],
]);

// Pendências abertas do lote, por veículo (chave do veículo → motivo classificado).
const openIssues = new Map<string, string>([["V-PEN-1", "sem_saida"]]);

// Vínculo real do chamador traz tabela, papel e retrato; o classificador usa só a chave.
const SENTINEL_NAME = "SENTINELA-NOME-PESSOAL";
const SENTINEL_DOC = "999.888.777-66";
type FichaLink = { readonly vehicleKey: string | null; readonly tabela: string; readonly papel: string; readonly retrato: { readonly nome: string; readonly documento: string } };
const ficha = (vehicleKey: string | null, tabela: string, papel: string): FichaLink => ({
  vehicleKey,
  tabela,
  papel,
  retrato: { nome: SENTINEL_NAME, documento: SENTINEL_DOC },
});

test("ordem: T-42-PLANO a fixture produz os passos reais esperados no projetor", () => {
  const byKey = new Map(steps.map((step) => [step.sourceKey, step]));
  assert.equal(byKey.get("V-AB-1")?.kind, "process");
  assert.equal(byKey.get("V-HI-1")?.kind, "process");
  assert.equal(byKey.get("V-EX-1")?.kind, "excluded");
  const perfil = byKey.get("V-PER-1");
  assert.equal(perfil?.kind === "hold" && perfil.reason, "perfil_nao_mapeado");
  const origem = byKey.get("V-ORI-1");
  assert.equal(origem?.kind === "hold" && origem.reason, "origem_nao_mapeada");
  assert.equal(byKey.get("V-FAL-1")?.kind, "process");
  assert.equal(byKey.get("V-PEN-1")?.kind, "process");
});

test("ordem: T-42-PLANO cada vinculo recebe um destino, na ordem de entrada", () => {
  const links: readonly FichaLink[] = [
    ficha("V-AB-1", "veiculos", "dono"),
    ficha(null, "veiculos_apresentar", "apresentado"),
    ficha("V-EX-1", "veiculos", "dono"),
    ficha("V-PER-1", "veiculos_adicional", "condutor"),
    ficha("V-ORI-1", "veiculos_documentos", "procurador"),
    ficha("V-HI-1", "veiculos", "comprador"),
    ficha("V-PEN-1", "veiculos", "dono"),
    ficha("V-NAO-EXISTE", "veiculos_adicional", "condutor"),
    ficha("V-AB-1", "veiculos_documentos", "pagador"),
  ];
  const destinies = planProcessPartyLinks(links, steps, openIssues, processIds);
  // Uma saída por vínculo, ordem de entrada preservada, destinos separados.
  assert.deepEqual(destinies, [
    { kind: "linked", processId: PROC_AB },
    { kind: "counted", reason: "sem_veiculo" },
    { kind: "counted", reason: "excluido" },
    { kind: "counted", reason: "perfil_nao_mapeado" },
    { kind: "counted", reason: "origem_nao_mapeada" },
    { kind: "linked", processId: PROC_HI },
    { kind: "counted", reason: "sem_saida" },
    { kind: "counted", reason: "veiculo_inexistente" },
    { kind: "linked", processId: PROC_AB },
  ]);
});

test("ordem: T-42-PLANO processo esperado sem mapa nem pendência interrompe; pendência de outro veículo não fecha a falta", () => {
  // V-FAL-1: o projetor pediu processo, o de-para não tem o ID e NÃO há pendência do
  // lote para ESTE veículo. openIssues não está vazio (tem V-PEN-1): controle de que
  // pendência de outro veículo não fecha a falta.
  const links: readonly FichaLink[] = [ficha("V-FAL-1", "veiculos", "dono")];
  assert.throws(
    () => planProcessPartyLinks(links, steps, openIssues, processIds),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      // CA-47: só o código; nenhuma chave antiga nem dado pessoal na mensagem.
      assert.equal(err.message, "legacy_m08_process_missing");
      assert.ok(!err.message.includes("V-FAL-1"));
      assert.ok(!err.message.includes(SENTINEL_NAME));
      assert.ok(!err.message.includes(SENTINEL_DOC));
      return true;
    },
  );
  // Controle distinto: a pendência do PRÓPRIO veículo explica a falta e a carga segue.
  const explained = planProcessPartyLinks([ficha("V-PEN-1", "veiculos", "dono")], steps, openIssues, processIds);
  assert.deepEqual(explained, [{ kind: "counted", reason: "sem_saida" }]);
});

test("ordem: T-47-PLANO excluído não ganha vínculo nem com processo no mapa, e nada pessoal aparece na saída", () => {
  // Mapa adversarial: há ID de processo para o veículo excluído; o excluído vence.
  const adversarial = new Map(processIds).set("V-EX-1", "90000000-0000-4000-8000-0000000000e1");
  const links: readonly FichaLink[] = [
    ficha("V-EX-1", "veiculos", "dono"),
    ficha("V-PER-1", "veiculos", "dono"),
    ficha(null, "veiculos_autorizados", "autorizado"),
    ficha("V-NAO-EXISTE", "veiculos", "dono"),
  ];
  const destinies = planProcessPartyLinks(links, steps, openIssues, adversarial);
  assert.deepEqual(destinies, [
    { kind: "counted", reason: "excluido" },
    { kind: "counted", reason: "perfil_nao_mapeado" },
    { kind: "counted", reason: "sem_veiculo" },
    { kind: "counted", reason: "veiculo_inexistente" },
  ]);
  // CA-47: nenhuma sentinela de nome/documento, nenhuma chave antiga nos destinos contados.
  const serialized = JSON.stringify(destinies);
  assert.ok(!serialized.includes(SENTINEL_NAME));
  assert.ok(!serialized.includes(SENTINEL_DOC));
  assert.ok(!serialized.includes("V-EX-1"));
  assert.ok(!serialized.includes("V-PER-1"));
  assert.ok(!serialized.includes("V-NAO-EXISTE"));
  assert.ok(destinies.every((destiny) => destiny.kind === "counted"));
});

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const actor = { tenantId, userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab", roles: ["tenant_admin"], permissions: ["legacy_import:run"], explicitPermissions: true } as const;
const tables = Array.from({ length: 27 }, (_, index) => ({ name: `table_${index}`, keyColumns: ["id"], rows: [] }));
const runnerInput: RunLegacyImportInput = {
  tenantId, sourceSystem: "patio_legacy", scope: "archive", sourceSnapshot: "ordem",
  extractorVersion: "test", transformerVersion: "test", dictionaryVersion: "test",
  tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
  columns: tables.map(({ name }) => ({ table: name, column: "id", destination: "structure_only" })) as RunLegacyImportInput["columns"],
  m01Projection: { ...context, branchMap: new Map(), excludedSignals: new Map() },
};

function orderHarness() {
  const calls: string[] = [];
  const lease = { batchId: "same-batch", ownerToken: "same-owner", generation: 1n };
  const batch = { id: lease.batchId, checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n } as LegacyImportBatch;
  let creations = 0;
  function observe(name: string, organization: string, input: { importBatchId: string }, actualLease: LegacyImportLeaseIdentity) {
    assert.equal(organization, tenantId);
    assert.equal(input.importBatchId, batch.id);
    assert.strictEqual(actualLease, lease);
    calls.push(name);
  }
  const repository = {
    async createBatchAndAcquireLease() { creations += 1; return { batch, lease }; },
    async findBatch() { return batch; },
    async commitTable() { return { batch }; },
    async readTenantModules() { return ["patios"]; },
    async projectM08People(organization: string, input: { importBatchId: string; actor: unknown }, actualLease: LegacyImportLeaseIdentity) {
      observe("pessoas e acervo", organization, input, actualLease);
      assert.strictEqual(input.actor, actor);
    },
    async projectM01Processes(organization: string, input: { importBatchId: string }, actualLease: LegacyImportLeaseIdentity, onPlan?: (plan: { steps: typeof steps; holds: ReadonlyMap<string, never> }) => void) {
      observe("processos", organization, input, actualLease);
      onPlan?.({ steps, holds: new Map<string, never>() });
      return { total: 0, projected: 0, held: 0, alreadyLoaded: 0, excluded: 0, pendingByReason: {}, excludedByReason: {}, noticesByReason: {} };
    },
    async linkM08ProcessRoles(organization: string, input: { importBatchId: string; actor: unknown; plan: { steps: typeof steps } }, actualLease: LegacyImportLeaseIdentity) {
      observe("vínculos", organization, input, actualLease);
      assert.strictEqual(input.actor, actor);
      assert.strictEqual(input.plan.steps, steps);
      return { linked: 0, countedByReason: {} };
    },
    async countOpenBlockingIssues() { return 0; },
    async finishBatchAndReleaseLease() { return batch; },
    async failBatchAndReleaseLease() {},
  } as unknown as LegacyImportRepository;
  return {
    service: new LegacyImportService(new LegacyImportBatchRunner(repository, () => context.cutoverDate)),
    calls, creations: () => creations,
  };
}

test("ordem: executor usa o mesmo lote e lease para pessoas, processos e vínculos", async () => {
  const h = orderHarness();
  const input = { ...runnerInput, m08People: m08Input() };
  await h.service.run(actor, input);
  assert.deepEqual(h.calls, ["pessoas e acervo", "processos", "vínculos"]);
  assert.equal(h.creations(), 1);
});

test("ordem: M01 sem insumo M08 é recusado antes da criação", async () => {
  const h = orderHarness();
  await assert.rejects(async () => h.service.run(actor, runnerInput), /legacy_m08_required_for_m01/);
  assert.equal(h.creations(), 0);
  assert.deepEqual(h.calls, []);
});

test("ordem: ator e origem do M08 são conferidos antes da criação", async () => {
  const h = orderHarness();
  const input = { ...runnerInput, m08People: m08Input() };
  const foreignActor = { ...actor, tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", roles: ["platform_admin"], permissions: ["platform:legacy-import:run"] } as const;
  await assert.rejects(async () => h.service.run(foreignActor, input), /legacy_m08_actor_tenant_mismatch/);
  await assert.rejects(async () => h.service.run(actor, { ...input, sourceSystem: "other" }), /legacy_m08_source_invalid/);
  assert.equal(h.creations(), 0);
});

test("ordem: lote sem M01 não usa M08", async () => {
  const h = orderHarness();
  await h.service.run(actor, { ...runnerInput, m01Projection: undefined, sourceSystem: "other" });
  assert.equal(h.creations(), 1);
  assert.deepEqual(h.calls, []);
});

test("ordem: ponto de parada e contadores do executor", async () => {
  const people = { total: 6, written: 3, held: 2, skipped: 1, links: 0 };
  const initialCheckpoint = { nextTableIndex: tables.length, m02: { total: 4, projected: 4, held: 0 } };
  const input = { ...runnerInput, m08People: m08Input(), existingBatchId: "checkpoint-m08" };

  function load() {
    let batch = {
      id: input.existingBatchId, checkpoint: initialCheckpoint, operator_id: actor.userId,
      target_yard_legacy_id: null, source_organization_map_version: null,
      source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
      transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
      rows_read: 4n, rows_written: 4n, rows_held: 0n, rows_skipped_structure_only: 0n,
    } as LegacyImportBatch;
    let activeLease: LegacyImportLeaseIdentity | undefined;
    let generation = 0n;
    let interruption: "after-people" | "during-links" | undefined;
    const roles = new Set<number>();
    const lostLease = new Error("Legacy import lease was lost or expired.");

    function assertLease(lease: LegacyImportLeaseIdentity) {
      if (lease !== activeLease) throw lostLease;
    }

    const repository = {
      async findBatch() { return batch; },
      async acquireLeaseForBatch() {
        generation += 1n;
        activeLease = { batchId: batch.id, ownerToken: `owner-${generation}`, generation };
        return activeLease;
      },
      async readTenantModules() { return ["patios"]; },
      async projectM08People(_tenant: string, _input: unknown, lease: LegacyImportLeaseIdentity) {
        assertLease(lease);
        const checkpoint = batch.checkpoint as typeof initialCheckpoint & { m08?: typeof people };
        // O repositório confirma só a diferença da primeira passada sob a lease vigente.
        if (!checkpoint.m08) {
          batch = { ...batch, checkpoint: { ...checkpoint, m08: people }, rows_read: 10n,
            rows_written: 7n, rows_held: 2n, rows_skipped_structure_only: 1n };
        }
      },
      async projectM01Processes(_tenant: string, _input: unknown, lease: LegacyImportLeaseIdentity,
        onPlan: (plan: { steps: []; holds: Map<string, never> }) => void) {
        assertLease(lease);
        if (interruption === "after-people") throw new Error("interrupção após pessoas");
        onPlan({ steps: [], holds: new Map() });
        return { total: 2, projected: 2, held: 0, alreadyLoaded: 0, excluded: 0,
          pendingByReason: {}, excludedByReason: {}, noticesByReason: {} };
      },
      async linkM08ProcessRoles(_tenant: string, _input: unknown, lease: LegacyImportLeaseIdentity) {
        assertLease(lease);
        roles.add(1);
        if (interruption === "during-links") activeLease = undefined;
        assertLease(lease);
        roles.add(2);
        batch = { ...batch, checkpoint: { ...batch.checkpoint as object, m08: { ...people, links: roles.size } } };
        return { linked: roles.size, countedByReason: {} };
      },
      async countOpenBlockingIssues() { return 0; },
      async failBatchAndReleaseLease(_tenant: string, _batchId: string, lease: LegacyImportLeaseIdentity) {
        assertLease(lease);
        activeLease = undefined;
      },
      async finishBatchAndReleaseLease(_tenant: string, _batchId: string,
        { checkpoint, counters }: import("../src/modules/legacy-import/legacy-import.types.js").ResumeLegacyImportBatchInput,
        lease: LegacyImportLeaseIdentity) {
        assertLease(lease);
        activeLease = undefined;
        batch = { ...batch, checkpoint: checkpoint as LegacyImportBatch["checkpoint"], rows_read: counters.rowsRead,
          rows_written: counters.rowsWritten, rows_held: counters.rowsHeld,
          rows_skipped_structure_only: counters.rowsSkippedStructureOnly };
        return batch;
      },
    } as unknown as LegacyImportRepository;
    const runner = new LegacyImportBatchRunner(repository, () => context.cutoverDate);
    return {
      run(at?: typeof interruption) { interruption = at; return runner.run(input, actor); },
      saved: () => batch,
      roles,
    };
  }

  const clean = await load().run();
  const resumed = load();
  await assert.rejects(resumed.run("after-people"), /interrupção após pessoas/);
  assert.deepEqual(resumed.saved().checkpoint, { ...initialCheckpoint, m08: people });
  const afterPeople = resumed.saved();
  await assert.rejects(resumed.run("during-links"), /lease was lost or expired/);
  assert.deepEqual(resumed.saved(), afterPeople);
  assert.deepEqual([...resumed.roles], [1]);
  assert.deepEqual(await resumed.run(), clean);
  assert.deepEqual(await resumed.run(), clean);
  assert.deepEqual([...resumed.roles], [1, 2]);
  assert.deepEqual(clean.checkpoint, { ...initialCheckpoint, complete: true,
    m08: { ...people, links: 2 },
    m01: { total: 2, projected: 2, held: 0, alreadyLoaded: 0, excluded: 0,
      pendingByReason: {}, excludedByReason: {}, noticesByReason: {} },
  });
  assert.deepEqual([clean.rows_read, clean.rows_written, clean.rows_held, clean.rows_skipped_structure_only], [12n, 9n, 2n, 1n]);
});
