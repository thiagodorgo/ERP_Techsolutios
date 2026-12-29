import assert from "node:assert/strict";
import test from "node:test";
import type { LegacyImportBatch, Prisma, PrismaClient } from "@prisma/client";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { m08Input } from "./helpers/legacy-m08-input.js";
import type { LegacyImportLeaseIdentity, LegacyImportRepository, ProjectLegacyM08PeopleInput } from "../src/modules/legacy-import/legacy-import.types.js";

import type { M01StatusEntry } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { planM01Projection } from "../src/modules/legacy-import/importers/m01-projection.js";
import { applyLegacyM01Projection } from "../src/modules/legacy-import/importers/m01-projection.import.js";
import { createPrismaM08PeopleTarget, persistM08ProcessRoles } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import {
  LEGACY_M08_ARCHIVED_TABLES, LEGACY_M08_KEY_COLUMNS, LEGACY_M08_TABLES,
  planLegacyEntryParties, type LegacyM08Row, type LegacyM08Table,
} from "../src/modules/legacy-import/importers/m08.js";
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
    async projectM01Processes(organization: string, input: { importBatchId: string }, actualLease: LegacyImportLeaseIdentity, onPlan?: (plan: { sourceSnapshot: string; steps: typeof steps; holds: ReadonlyMap<string, never> }) => void) {
      observe("processos", organization, input, actualLease);
      onPlan?.({ sourceSnapshot: runnerInput.sourceSnapshot, steps, holds: new Map<string, never>() });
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

const archivedOwner = { ve_id: "10", ve_data_entrada: "2019-06-10", ve_prop_nome: "Titular da ficha", ve_prop_cpfcnpj: "52998224725" };
const archivedBuyer = { vea_id: "11", vea_id_veic: "10", vea_comprador_nome: "Comprador da ficha", vea_comprador_cpfcnpj: "52998224725" };

function persistedFicheRole(table: string, key: string, role: string, snapshot: {
  readonly displayName: string; readonly documentKey?: string | null; readonly recordedAt: string;
}) {
  return {
    process_id: PROC_AB, role, effective_at: new Date(snapshot.recordedAt),
    snapshot: { ...snapshot, legacyFicheRef: legacyIssueKeyRef("patio_legacy", table, key) },
  };
}

const ficheOrigins = ["lote atual", "lote anterior concluído", "lote anterior parcial", "outro snapshot"] as const;
type FicheOrigin = typeof ficheOrigins[number];

function coverageHarness(stage: "novo" | "arquivado" | "retomado", hasFiche: boolean, buyerWithoutName = false, ownerFiche?: LegacyM08Row, projectVehicle = true) {
  const lease = { batchId: "same-batch", ownerToken: "same-owner", generation: stage === "novo" ? 1n : 2n };
  const vehicle = ownerFiche ?? (hasFiche ? archivedOwner : { ve_id: "10", ve_data_entrada: "2019-06-10" });
  const archive = [
    { source_table: "veiculos", source_key: "10", payload: vehicle },
    ...(hasFiche ? [{ source_table: "veiculos_adicional", source_key: "11", payload: buyerWithoutName ? { ...archivedBuyer, vea_comprador_nome: "" } : archivedBuyer }] : []),
  ];
  const ficheBatches = new Map<string, FicheOrigin>();
  const originBatches = {
    "lote atual": { id: lease.batchId, source_snapshot: runnerInput.sourceSnapshot, state: "running" },
    "lote anterior concluído": { id: "previous-done", source_snapshot: runnerInput.sourceSnapshot, state: "done" },
    "lote anterior parcial": { id: "previous-partial", source_snapshot: runnerInput.sourceSnapshot, state: "failed" },
    "outro snapshot": { id: "other-snapshot-batch", source_snapshot: "other-snapshot", state: "done" },
  };
  const owner = persistedFicheRole("veiculos", "10", "OWNER", {
    displayName: archivedOwner.ve_prop_nome, documentKey: "52998224725", recordedAt: "2019-06-10T12:00:00.000Z",
  });
  const buyer = persistedFicheRole("veiculos_adicional", "11", "BUYER", {
    displayName: archivedBuyer.vea_comprador_nome, documentKey: "52998224725", recordedAt: "1970-01-01T00:00:00.000Z",
  });
  type Role = {
    process_id: string; role: string; effective_at: Date;
    snapshot: { displayName: string; documentKey?: string | null; legacyFicheRef?: string; recordedAt?: string };
  };
  const roles: Role[] = stage === "retomado" && hasFiche ? [buyer] : [];
  let batch = {
    id: lease.batchId, tenant_id: tenantId, state: stage === "novo" ? "running" : "failed",
    source_snapshot: runnerInput.sourceSnapshot, scope: runnerInput.scope,
    extractor_version: "test", transformer_version: "test", dictionary_version: "test",
    target_yard_legacy_id: null, source_organization_map_version: null, operator_id: actor.userId,
    checkpoint: stage === "novo" ? null : { nextTableIndex: 27 },
    rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
  } as LegacyImportBatch;
  type Issue = { source_table: string; source_key_ref: string; issue_code: string; reason: string; severity: string; state?: string; import_batch_id?: string };
  const issues: Issue[] = [];
  let persistFallback = true;
  let leased = false;
  let mapped = stage === "retomado";
  let storeM08Rows = false;
  const closureReads: string[][] = [];
  const extraProcessMaps = new Map<string, string>();
  const maps = () => (mapped ? [["10", PROC_AB] as const, ...extraProcessMaps] : [])
    .map(([source_key, target_id]) => ({ source_key, target_id, import_batch_id: lease.batchId }));
  const tx = {
    async $executeRaw(parts: TemplateStringsArray) {
      if (parts.join("").includes("DELETE FROM legacy_import_tenant_leases")) leased = false;
      return 1;
    },
    async $queryRaw() { assert.ok(leased); return [{ locked: 1 }]; },
    legacyImportBatch: {
      async findFirst() { return batch; },
      async update({ data }: { data: Partial<LegacyImportBatch> }) {
        batch = { ...batch, ...data };
        return batch;
      },
    },
    legacyRecordMap: {
      async findMany({ where }: { where: Prisma.LegacyRecordMapWhereInput }) {
        const keys = typeof where.source_key === "object" ? where.source_key?.in : undefined;
        return maps().filter(({ source_key }) => !keys || keys.includes(source_key));
      },
      async findFirst({ where }: { where: Prisma.LegacyRecordMapWhereInput }) {
        assert.equal(where.target_model, "Party");
        return { target_id: "party-from-first-pass" };
      },
    },
    historicalRecord: {
      async findMany({ where }: { where: {
        tenant_id: string; source_system: string; import_batch_id?: string;
        import_batch?: { is: { tenant_id: string; source_snapshot: string; state?: string } };
        source_table: { in: string[] };
      } }) {
        const fiches = archive.filter(({ source_table, source_key }) => {
          const origin = originBatches[ficheBatches.get(`${source_table}:${source_key}`) ?? "lote atual"];
          const batchFilter = where.import_batch?.is;
          return where.tenant_id === tenantId &&
            where.source_system === "patio_legacy" &&
            where.source_table.in.includes(source_table) &&
            (where.import_batch_id === undefined || where.import_batch_id === origin.id) &&
            (!batchFilter || (batchFilter.tenant_id === tenantId &&
              batchFilter.source_snapshot === origin.source_snapshot &&
              (batchFilter.state === undefined || batchFilter.state === origin.state)));
        });
        closureReads.push(fiches.map(({ source_table, source_key }) => `${source_table}:${source_key}`));
        return fiches;
      },
    },
    impoundProcess: { async findMany() { return maps().map(({ target_id }) => ({ id: target_id })); } },
    processPartyRole: {
      async findMany() { return roles; },
      async findFirst({ where }: { where: Prisma.ProcessPartyRoleWhereInput }) {
        const index = roles.findIndex((row) => row.process_id === where.process_id && row.role === where.role &&
          (where.effective_at === undefined || Number(row.effective_at) === Number(where.effective_at)) &&
          (!where.snapshot?.path || row.snapshot.legacyFicheRef === where.snapshot.equals));
        return index < 0 ? null : { id: String(index) };
      },
      async create({ data }: { data: Role }) {
        assert.ok(leased);
        roles.push(data);
        return { id: String(roles.length - 1) };
      },
    },
    legacyImportIssue: {
      async findMany({ where }: { where: Prisma.LegacyImportIssueWhereInput }) {
        return issues.filter((issue) => {
          const batchId = issue.import_batch_id ?? lease.batchId;
          const origin = Object.values(originBatches).find(({ id }) => id === batchId)!;
          return issue.state !== "resolved" &&
            (!where.import_batch_id || where.import_batch_id === batchId) &&
            (!where.import_batch || ("is" in where.import_batch &&
              where.import_batch.is?.tenant_id === tenantId &&
              where.import_batch.is?.source_snapshot === origin.source_snapshot));
        });
      },
      async findFirst({ where }: { where: Pick<Issue, "source_table" | "source_key_ref" | "issue_code"> }) {
        const index = issues.findIndex((issue) => issue.source_table === where.source_table &&
          issue.source_key_ref === where.source_key_ref && issue.issue_code === where.issue_code);
        return index < 0 ? null : { id: index, state: issues[index].state ?? "open", reason: issues[index].reason };
      },
      async create({ data }: { data: Issue & {
        tenant_id: string; import_batch_id: string; severity: string; created_by: string;
      } }) {
        assert.ok(leased);
        assert.notEqual(batch.state, "done");
        assert.equal(data.tenant_id, tenantId);
        assert.equal(data.import_batch_id, lease.batchId);
        assert.equal(data.created_by, actor.userId);
        assert.equal(data.severity, data.reason === "sem_veiculo" ? "info" : "review");
        if (persistFallback) issues.push(data);
      },
    },
  };
  const client = { async $transaction(work: (transaction: Prisma.TransactionClient) => unknown) {
    return work(tx as unknown as Prisma.TransactionClient);
  } } as unknown as PrismaClient;
  const prismaRepository = new PrismaLegacyImportRepository(client);
  const m01Holds = new Map<string, { issueCode: "ORPHAN_PARENT"; reason: string }>();
  const linkPlan = {
    sourceSnapshot: runnerInput.sourceSnapshot,
    get steps() {
      const processSteps = planM01Projection(["10", ...extraProcessMaps.keys()]
        .filter((key) => !m01Holds.has(key)).map((sourceKey) => ({ ...records[0]!, sourceKey })), context);
      return [...processSteps, ...[...m01Holds].map(([sourceKey, hold]) => ({ kind: "hold" as const, sourceKey, ...hold }))];
    },
    holds: m01Holds,
  };
  let realLinkResult: Awaited<ReturnType<typeof persistM08ProcessRoles>> | undefined;
  let useRealLinks = false;
  const repository = {
    async createBatchAndAcquireLease() { leased = true; return { batch, lease }; },
    async acquireLeaseForBatch() { leased = true; return lease; },
    async findBatch() { return batch; },
    async commitTable() { return { batch }; },
    async readTenantModules() { return ["patios"]; },
    async projectM08People(_tenant: string, { rows }: ProjectLegacyM08PeopleInput) {
      if (!storeM08Rows) return;
      for (const table of LEGACY_M08_ARCHIVED_TABLES) {
        for (const row of rows[table] ?? []) {
          const key = String(row[LEGACY_M08_KEY_COLUMNS[table]]);
          if (archive.some((entry) => entry.source_table === table && entry.source_key === key)) continue;
          archive.push({ source_table: table, source_key: key, payload: row });
        }
      }
    },
    async projectM01Processes(_tenant: string, _input: unknown, _lease: LegacyImportLeaseIdentity,
      onPlan?: (plan: { sourceSnapshot: string; steps: typeof steps; holds: ReadonlyMap<string, never> }) => void) {
      mapped = projectVehicle;
      onPlan?.({ sourceSnapshot: runnerInput.sourceSnapshot, steps, holds: new Map<string, never>() });
      return { total: 0, projected: 0, held: 0, alreadyLoaded: 0, excluded: 0, pendingByReason: {}, excludedByReason: {}, noticesByReason: {} };
    },
    async linkM08ProcessRoles(_tenant: string, input: ProjectLegacyM08PeopleInput) {
      if (useRealLinks) {
        const target = await createPrismaM08PeopleTarget(client, {
          actor, importBatchId: lease.batchId, lease,
          accessScopeReader: { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } },
        });
        const projection = { ...input, plan: linkPlan };
        realLinkResult = await persistM08ProcessRoles(projection, target);
        const persisted = roles.length;
        assert.deepEqual(await persistM08ProcessRoles(projection, target), realLinkResult);
        assert.equal(roles.length, persisted, "repetir a passada preserva o retrato da própria ficha");
        return realLinkResult;
      }
      if (ownerFiche) {
        for (const row of input.rows.veiculos ?? []) {
          if (row.ve_data_saida) continue;
          for (const party of planLegacyEntryParties([row]).parties) {
            for (const { sourceKey, role, snapshot } of party.links ?? []) {
              roles.push(persistedFicheRole("veiculos", sourceKey, role, snapshot));
            }
          }
        }
      } else if (input.rows.veiculos?.some((row) => row.ve_prop_nome) && !roles.includes(owner)) roles.push(owner);
      if (input.rows.veiculos_adicional?.length && !roles.includes(buyer)) roles.push(buyer);
      return { linked: roles.length, countedByReason: {} };
    },
    async countOpenBlockingIssues() { return 0; },
    finishBatchAndReleaseLease: prismaRepository.finishBatchAndReleaseLease.bind(prismaRepository),
    async failBatchAndReleaseLease() { batch = { ...batch, state: "failed" }; leased = false; },
  } as unknown as LegacyImportRepository;
  return {
    service: new LegacyImportService(new LegacyImportBatchRunner(repository, () => context.cutoverDate)),
    input: { ...runnerInput, existingBatchId: stage === "novo" ? undefined : batch.id },
    state: () => batch.state, leased: () => leased, roles, issues, vehicle, owner,
    setFicheOrigin: (table: string, key: string, origin: FicheOrigin) => ficheBatches.set(`${table}:${key}`, origin),
    addArchivedFiche: (source_table: string, source_key: string, payload: LegacyM08Row) =>
      archive.push({ source_table, source_key, payload }),
    discardFallback: () => { persistFallback = false; },
    storeM08Rows: () => { storeM08Rows = true; },
    closureReads,
    addProcessMap: (key: string, processId: string) => extraProcessMaps.set(key, processId),
    holdVehicle(key: string) {
      const hold = { issueCode: "ORPHAN_PARENT", reason: "perfil_nao_mapeado" } as const;
      m01Holds.set(key, hold);
      issues.push({
        source_table: "veiculos", source_key_ref: legacyIssueKeyRef("patio_legacy", "veiculos", key),
        issue_code: hold.issueCode, reason: hold.reason, severity: "review", state: "open",
      });
    },
    useRealLinks: () => { useRealLinks = true; },
    linkResult: () => realLinkResult,
  };
}

test("ordem: G-1 só conclui lote com cobertura persistida de cada ficha", async (t) => {
  for (const stage of ["novo", "arquivado", "retomado"] as const) {
    for (const people of ["cheio", "parcial", "vazio", "ausente"] as const) {
      for (const hasFiche of [true, false]) {
        await t.test(`${stage} / ${people} / ${hasFiche ? "com ficha" : "sem ficha"}`, async () => {
          const h = coverageHarness(stage, hasFiche);
          const full = m08Input({ veiculos: [h.vehicle], veiculos_adicional: hasFiche ? [archivedBuyer] : [] });
          const sources = { cheio: full, parcial: m08Input({ veiculos: [h.vehicle] }), vazio: m08Input(), ausente: undefined };
          const input = { ...h.input, m08People: sources[people] };
          if (people === "ausente") {
            await assert.rejects(async () => h.service.run(actor, input), /legacy_m08_required_for_m01/);
            assert.equal(h.state(), stage === "novo" ? "running" : "failed");
          } else {
            assert.equal((await h.service.run(actor, input)).state, "done");
            const expected = [];
            if (hasFiche && people === "vazio") expected.push(fallbackIssue("veiculos", "10", "OWNER"));
            if (hasFiche && stage !== "retomado" && people !== "cheio") {
              expected.push(fallbackIssue("veiculos_adicional", "11", "BUYER"));
            }
            assert.deepEqual(h.issues.map(issueIdentity), expected);
          }
          assert.equal(h.leased(), false);
        });
      }
    }
  }
});

function issueIdentity({ source_table, source_key_ref, issue_code, reason }: {
  source_table: string; source_key_ref: string; issue_code: string; reason: string;
}) {
  return [source_table, source_key_ref, issue_code, reason];
}

function fallbackIssue(table: string, key: string, ...roles: string[]) {
  return [table, legacyIssueKeyRef("patio_legacy", table, key), "UNKNOWN_CODE",
    roles.map((role) => `papel_pessoa_nao_classificado_no_legado (${role})`).join(";")];
}

const processFicheFixtures = {
  veiculos: {
    role: "OWNER",
    row: (kind: string) => kind === "arquivada" ? { ve_apagado: "S" } : { ...archivedOwner, ve_apagado: "N" },
  },
  veiculos_adicional: {
    role: "BUYER",
    row: (kind: string) => {
      if (kind === "arquivada") return { vea_id_veic: "10" };
      if (kind === "sem veículo") return { vea_id_veic: "" };
      return { ...archivedBuyer, vea_id_veic: "10" };
    },
  },
  veiculos_documentos: {
    role: "RECIPIENT",
    row: (kind: string) => ({
      vd_apagado: kind === "arquivada" ? "S" : "N",
      vd_id_veiculo: kind === "sem veículo" ? "" : "10",
      vd_lib_nome: "Recebedor da ficha", vd_lib_cpfcnpj: "52998224725", vd_data: "2019-06-10",
    }),
  },
} satisfies Partial<Record<LegacyM08Table, { role: string; row: (kind: string) => LegacyM08Row }>>;

const independentFicheFixtures: Partial<Record<LegacyM08Table, LegacyM08Row>> = {
  veiculos_apresentar: { ve_prop_nome: "Titular da apresentação", ve_prop_cpfcnpj: "52998224725", ve_apagado: "N" },
  veiculos_autorizados: { va_prop_nome: "Transportador da autorização", va_prop_cpfcnpj: "52998224725", va_apagado: "N" },
};

function withoutVehicleIssue(table: string, key: string) {
  return issueIdentity({
    source_table: table, source_key_ref: legacyIssueKeyRef("patio_legacy", table, key),
    issue_code: "ORPHAN_PARENT", reason: "sem_veiculo",
  });
}

function orphanAdditionalIssue(key: string): [string, string, string, string] {
  return ["veiculos_adicional", legacyIssueKeyRef("patio_legacy", "veiculos_adicional", key),
    "ORPHAN_PARENT", "ficha_adicional_sem_veiculo_no_legado (vea_id_veic)"];
}

test("ordem: CA-42 concilia as fichas do snapshot por tabela em dois carregamentos", async (t) => {
  const processFiches: Partial<Record<LegacyM08Table, { role: string; row: (kind: string) => LegacyM08Row }>> = processFicheFixtures;
  for (const table of LEGACY_M08_TABLES) {
    const processFiche = processFiches[table];
    const independentFiche = independentFicheFixtures[table];
    for (const origin of ["inserida agora", "reaproveitada", "metade a metade"]) {
      for (const outcome of ["vinculada", "sem veículo", "veículo em espera", "arquivada"]) {
        await t.test(`${table} / ${origin} / ${outcome}`, async () => {
          const held = outcome === "veículo em espera";
          const h = coverageHarness("arquivado", false, false, undefined, !held);
          if (held) h.holdVehicle("10");
          h.storeM08Rows();
          h.useRealLinks();
          const keyColumn = LEGACY_M08_KEY_COLUMNS[table];
          const rowData = processFiche?.row(outcome) ?? (outcome !== "arquivada" ? independentFiche :
            table === "veiculos_apresentar" ? { ve_apagado: "S" } :
              table === "veiculos_autorizados" ? { va_apagado: "S" } : {});
          const rows: LegacyM08Row[] = [];
          if (LEGACY_M08_ARCHIVED_TABLES.includes(table)) {
            for (const key of ["11", "12"]) rows.push({ ...rowData, [keyColumn]: key });
          }
          const submitted: LegacyM08Row[] = [];
          for (const [index, row] of rows.entries()) {
            const key = String(row[keyColumn]);
            const reused = origin === "reaproveitada" || (origin === "metade a metade" && index === 1);
            if (reused) {
              h.addArchivedFiche(table, key, row);
              h.setFicheOrigin(table, key, index === 0 ? "lote anterior concluído" : "lote anterior parcial");
            }
            if (!reused || outcome === "vinculada") submitted.push(row);
            if (table === "veiculos" && outcome === "vinculada") {
              h.addProcessMap(key, index === 0 ? PROC_HI : "90000000-0000-4000-8000-0000000000c1");
            }
            if (table === "veiculos" && held) h.holdVehicle(key);
          }
          h.addArchivedFiche(table, "99", { ...rowData, [keyColumn]: "99" });
          h.setFicheOrigin(table, "99", "outro snapshot");
          const m08People = m08Input({ [table]: submitted });
          const keys = rows.map((row) => String(row[keyColumn]));
          const expectedLinks = outcome === "vinculada" && processFiche
            ? keys.map((key) => legacyIssueKeyRef("patio_legacy", table, key)).sort() : [];
          const expectedIssues = h.issues.map(issueIdentity);
          for (const key of keys) {
            if (outcome === "sem veículo" && table === "veiculos_adicional") {
              expectedIssues.push(orphanAdditionalIssue(key));
            } else if (processFiche && (held || outcome === "sem veículo")) {
              expectedIssues.push(fallbackIssue(table, key, processFiche.role));
            } else if (independentFiche && outcome !== "arquivada") {
              expectedIssues.push(withoutVehicleIssue(table, key));
            }
          }
          expectedIssues.sort();
          for (let replay = 0; replay < 2; replay += 1) {
            assert.equal((await h.service.run(actor, { ...h.input, m08People })).state, "done");
            assert.deepEqual(h.issues.map(issueIdentity).sort(), expectedIssues);
            assert.deepEqual(h.roles.map(({ snapshot }) => snapshot.legacyFicheRef).sort(), expectedLinks);
            assert.deepEqual(h.closureReads.at(-1)?.filter((key) => key !== "veiculos:10").sort(),
              keys.map((key) => `${table}:${key}`).sort());
          }
        });
      }
    }
  }
});

test("ordem: CA-42 impede done quando o motivo nominal sem veículo não persiste", async (t) => {
  const fixtures = {
    veiculos_apresentar: independentFicheFixtures.veiculos_apresentar!,
    veiculos_adicional: { vea_id_veic: "" },
  };
  for (const [table, row] of Object.entries(fixtures)) {
    await t.test(table, async () => {
      const h = coverageHarness("arquivado", false);
      h.addArchivedFiche(table, "11", row);
      h.setFicheOrigin(table, "11", "lote anterior concluído");
      h.discardFallback();
      await assert.rejects(() => h.service.run(actor, { ...h.input, m08People: m08Input() }), /legacy_m08_role_coverage_missing/);
      assert.equal(h.state(), "failed");
    });
  }
});

test("ordem: CA-46 reaproveita a pendência nominal aberta da ficha adicional", async () => {
  const h = coverageHarness("arquivado", false);
  h.addArchivedFiche("veiculos_adicional", "11", { vea_id_veic: "20" });
  h.setFicheOrigin("veiculos_adicional", "11", "lote anterior concluído");
  const [source_table, source_key_ref, issue_code, reason] = orphanAdditionalIssue("11");
  h.issues.push({ source_table, source_key_ref, issue_code, reason, severity: "review", state: "open", import_batch_id: "previous-done" });
  assert.equal((await h.service.run(actor, { ...h.input, m08People: m08Input() })).state, "done");
  assert.deepEqual(h.issues.map(issueIdentity), [orphanAdditionalIssue("11")]);
});

test("ordem: G-1 cada ficha de documento do mesmo recebedor tem retrato próprio ou pendência antes de done", async (t) => {
  const first = { vd_id: "11", vd_id_veiculo: "10", vd_data: "2019-06-10", vd_lib_nome: "Recebedor da ficha", vd_lib_cpfcnpj: "52998224725" };
  const cases = [
    { name: "vigências distintas", date: "2020-06-10", sendSecond: true, linked: 2, pending: 0, archived: 0 },
    { name: "mesma vigência e conteúdo", date: "2019-06-10", sendSecond: true, linked: 2, pending: 0, archived: 0 },
    { name: "segunda ficha anterior ausente do insumo", date: "2020-06-10", sendSecond: false, linked: 1, pending: 1, archived: 0 },
    { name: "segunda ficha ausente com retrato igual ao da primeira", date: "2019-06-10", sendSecond: false, linked: 1, pending: 1, archived: 0 },
    { name: "ficha excluída preservada no acervo", date: "2020-06-10", sendSecond: true, linked: 1, pending: 0, archived: 1 },
    { name: "pendência nominal sem persistência impede done", date: "2020-06-10", sendSecond: false, linked: 1, pending: 1, archived: 0, dropIssue: true },
  ];
  for (const entry of cases) {
    await t.test(entry.name, async () => {
      const h = coverageHarness("arquivado", false);
      const second = {
        ...first, vd_id: "12", vd_data: entry.date,
        ...(entry.archived ? { vd_apagado: "S" } : {}),
      };
      h.addArchivedFiche("veiculos_documentos", "11", first);
      h.addArchivedFiche("veiculos_documentos", "12", second);
      h.setFicheOrigin("veiculos_documentos", "12", "lote anterior parcial");
      h.useRealLinks();
      if (entry.dropIssue) h.discardFallback();
      const m08People = m08Input({ veiculos: [h.vehicle], veiculos_documentos: entry.sendSecond ? [first, second] : [first] });
      const run = () => h.service.run(actor, { ...h.input, m08People });
      if (entry.dropIssue) {
        await assert.rejects(run, /legacy_m08_role_coverage_missing/);
        assert.equal(h.state(), "failed");
        return;
      }
      assert.equal((await run()).state, "done");
      const roles = h.roles.map(({ snapshot, effective_at }) => [snapshot.legacyFicheRef, effective_at?.toISOString()]).sort();
      assert.equal(h.linkResult()?.linked, entry.linked);
      assert.equal(roles.length, entry.linked, "cada vínculo contado precisa de um retrato gravado");
      assert.deepEqual(roles, (entry.linked === 2 ? [first, second] : [first]).map((row) =>
        [legacyIssueKeyRef("patio_legacy", "veiculos_documentos", row.vd_id), `${row.vd_data}T12:00:00.000Z`]).sort());
      assert.deepEqual(h.issues.map(issueIdentity), entry.pending ? [fallbackIssue("veiculos_documentos", "12", "RECIPIENT")] : []);
      assert.equal(roles.length + h.issues.length + entry.archived, 2);
      assert.equal(h.leased(), false);
    });
  }
});

test("ordem: G-1 aceita só a pendência nominal da própria ficha e do próprio papel", async () => {
  const issue = {
    source_table: "veiculos_adicional",
    source_key_ref: legacyIssueKeyRef("patio_legacy", "veiculos_adicional", "11"),
    issue_code: "PESSOA_SEM_NOME",
    reason: "pessoa_sem_nome_no_legado (vea_comprador_nome)",
    severity: "review",
    state: "open",
  };
  const candidates = [
    { ...issue, source_key_ref: legacyIssueKeyRef("patio_legacy", "veiculos_adicional", "12") },
    { ...issue, reason: "pessoa_sem_nome_no_legado (ve_prop_nome)" },
    { ...issue, import_batch_id: "other-snapshot-batch" },
    { ...issue, import_batch_id: "previous-partial" },
    issue,
  ];
  for (const candidate of candidates) {
    const h = coverageHarness("arquivado", true, true);
    h.issues.push(candidate);
    const input = { ...h.input, m08People: m08Input({ veiculos: [h.vehicle] }) };
    assert.equal((await h.service.run(actor, input)).state, "done");
    const covered = candidate === issue || ("import_batch_id" in candidate) && candidate.import_batch_id === "previous-partial";
    const expected = covered ? [] : [fallbackIssue("veiculos_adicional", "11", "BUYER")];
    assert.deepEqual(h.issues.slice(1).map(issueIdentity), expected);
    assert.deepEqual(h.roles.map(({ role }) => role), ["OWNER"]);
  }
});

test("ordem: G-1 distingue passada vazia de passada ausente com papéis persistidos", async () => {
  for (const ran of [false, true]) {
    const h = coverageHarness("retomado", true);
    h.roles.push(h.owner);
    if (ran) {
      const batch = await h.service.run(actor, { ...h.input, m08People: m08Input() });
      assert.equal(batch.state, "done");
      assert.deepEqual(h.issues, []);
    } else {
      await assert.rejects(async () => h.service.run(actor, { ...h.input, m01Projection: undefined }), /legacy_m08_role_coverage_missing/);
      assert.equal(h.state(), "failed");
    }
    assert.equal(h.leased(), false);
  }
});

test("ordem: G-1 classifica referências do acervo em todas as combinações", async (t) => {
  const documents = {
    CPF: { ve_prop_cpfcnpj: "52998224725" },
    CNPJ: { ve_prop_cpfcnpj: "11222333000181" },
    estrangeiro: { ve_prop_estrangeiro: "S", ve_prop_cod_estrangeiro: "EX-100" },
    ilegível: { ve_prop_cpfcnpj: "ilegível" },
    ausente: {},
  } satisfies Record<string, Record<string, string>>;
  for (const name of ["Titular da ficha", ""]) {
    for (const [document, fields] of Object.entries(documents)) {
      for (const archived of [false, true]) {
        for (const people of ["vazio", "parcial", "completo"]) {
          for (const origin of ficheOrigins) {
            const label = `${name || "sem nome"} / ${document} / ${archived ? "arquivada" : "ativa"} / ${people} / ${origin}`;
            await t.test(label, async () => {
              const fiche = {
                ve_id: "10", ve_data_entrada: "2019-06-10", ve_prop_nome: name,
                ...(archived ? { ve_data_saida: "2019-07-01" } : {}), ...fields,
              };
              const h = coverageHarness("arquivado", false, false, fiche);
              h.setFicheOrigin("veiculos", "10", origin);
              const m08People = people === "completo" ? m08Input({ veiculos: [fiche] })
                : people === "parcial" ? m08Input({ veiculos: [{ ve_id: "99", ve_data_entrada: "2019-06-10" }] })
                  : m08Input();
              const run = () => h.service.run(actor, { ...h.input, m08People });
              if (origin === "outro snapshot") {
                await assert.rejects(run, /legacy_m08_role_coverage_missing/);
                assert.equal(h.state(), "failed");
                assert.deepEqual(h.issues, []);
              } else {
                assert.equal((await run()).state, "done");
                const linked = !archived && people === "completo" && name !== "";
                const referenced = name !== "" || document !== "ausente";
                assert.equal(h.roles.some(({ role }) => role === "OWNER"), linked);
                assert.deepEqual(h.issues.map(issueIdentity), referenced && !linked
                  ? [fallbackIssue("veiculos", "10", "OWNER")]
                  : []);
              }
              assert.equal(h.leased(), false);
            });
          }
        }
      }
    }
  }
});

test("ordem: G-1 cobre o comprador omitido somente quando a ficha é do snapshot", async (t) => {
  for (const origin of ficheOrigins) {
    await t.test(origin, async () => {
      const h = coverageHarness("arquivado", true);
      h.setFicheOrigin("veiculos_adicional", "11", origin);
      const m08People = m08Input({ veiculos: [h.vehicle] });
      assert.equal((await h.service.run(actor, { ...h.input, m08People })).state, "done");
      assert.deepEqual(h.roles.map(({ role }) => role), ["OWNER"]);
      assert.deepEqual(h.issues.map(issueIdentity), origin === "outro snapshot"
        ? []
        : [fallbackIssue("veiculos_adicional", "11", "BUYER")]);
      assert.equal(h.leased(), false);
    });
  }
});

test("ordem: G-2 registra a ficha com pessoa sem processo no snapshot antes de done", async (t) => {
  const cases = [
    { name: "M08 vazio, veículo sem mapa e em espera M01", mapped: false, partial: false, origin: ficheOrigins[0], vehicleKey: "10", sticks: true },
    { name: "M08 parcial, comprador de acervo anterior e veículo ausente", mapped: true, partial: true, origin: ficheOrigins[1], vehicleKey: "20", sticks: true },
    { name: "M08 vazio, documento de acervo anterior sem chave de veículo", mapped: false, partial: false, origin: ficheOrigins[2], vehicleKey: "", sticks: true },
    { name: "M08 vazio, pendência da ficha não persistida", mapped: false, partial: false, origin: ficheOrigins[0], vehicleKey: "10", sticks: false },
  ];
  for (const { name, mapped, partial, origin, vehicleKey, sticks } of cases) {
    await t.test(name, async () => {
      const h = coverageHarness("arquivado", false, false, partial ? archivedOwner : undefined, mapped);
      const table = vehicleKey ? "veiculos_adicional" : "veiculos_documentos";
      const role = vehicleKey ? "BUYER" : "RECIPIENT";
      h.addArchivedFiche(table, "11", vehicleKey
        ? { ...archivedBuyer, vea_id_veic: vehicleKey }
        : { vd_id: "11", vd_lib_nome: "Pessoa da ficha" });
      h.setFicheOrigin(table, "11", origin);
      const m01Issue = {
        source_table: "veiculos", source_key_ref: legacyIssueKeyRef("patio_legacy", "veiculos", "10"),
        issue_code: "ORPHAN_PARENT", reason: "perfil_nao_mapeado", severity: "review", state: "open",
      };
      if (vehicleKey === "10") h.issues.push(m01Issue);
      const originalIssues = h.issues.map(issueIdentity);
      const m08People = partial ? m08Input({ veiculos: [h.vehicle] }) : m08Input();
      if (sticks) {
        assert.equal((await h.service.run(actor, { ...h.input, m08People })).state, "done");
        assert.deepEqual(h.issues.map(issueIdentity), [...originalIssues, fallbackIssue(table, "11", role)]);
      } else {
        h.discardFallback();
        await assert.rejects(() => h.service.run(actor, { ...h.input, m08People }), /legacy_m08_role_coverage_missing/);
        assert.equal(h.state(), "failed");
        assert.deepEqual(h.issues.map(issueIdentity), originalIssues);
      }
      assert.deepEqual(h.roles.map(({ role }) => role), partial ? ["OWNER"] : []);
      assert.equal(h.leased(), false);
    });
  }
});


test("ordem: G-1 falha se a pendência não estiver persistida antes do done", async () => {
  const fiche = { ve_id: "10", ve_prop_estrangeiro: "S", ve_prop_cod_estrangeiro: "EX-100", ve_prop_nome: "" };
  for (const decided of [false, true]) {
    const h = coverageHarness("arquivado", false, false, fiche);
    if (decided) {
      h.issues.push({
        source_table: "veiculos", source_key_ref: legacyIssueKeyRef("patio_legacy", "veiculos", "10"),
        issue_code: "UNKNOWN_CODE", reason: "papel_pessoa_nao_classificado_no_legado (OWNER)", severity: "review", state: "resolved",
      });
    } else {
      h.discardFallback();
    }
    await assert.rejects(async () => h.service.run(actor, { ...h.input, m08People: m08Input() }), /legacy_m08_role_coverage_missing/);
    assert.equal(h.state(), "failed");
    assert.equal(h.leased(), false);
  }
});

test("ordem: G-1 registra cada papel omitido pelo plano na mesma ficha", async () => {
  const fiche = {
    ve_id: "10",
    ve_prop_fone: "123",
    ve_pagador_cpf: "52998224725",
    ve_condutor_cnh: "ref",
    ve_tem_procurador: "S",
  };
  const h = coverageHarness("arquivado", false, false, fiche);
  assert.equal((await h.service.run(actor, { ...h.input, m08People: m08Input() })).state, "done");
  assert.deepEqual(h.issues.map(issueIdentity), [fallbackIssue("veiculos", "10", "OWNER", "PAYER", "DRIVER", "ATTORNEY")]);
});

test("ordem: G-1 cobre os veículos elegíveis do snapshot até o done", async (t) => {
  const baseVehicle = { ...records[0], ve_id: "20" };
  const previous = "lote-anterior";
  const sourceSystem = runnerInput.sourceSystem;
  const branchId = context.branchMap.get("E1")!;
  const cases = [
    { name: "só novo", archivedBefore: false, mapped: false, retainIssue: true, profileExists: true },
    { name: "misto", archivedBefore: true, mapped: false, retainIssue: true, profileExists: true },
    { name: "misto com pendência nominal", archivedBefore: true, mapped: false, retainIssue: true, profileExists: false },
    { name: "misto M08 com mapa reutilizado", archivedBefore: true, mapped: true, retainIssue: true, profileExists: false },
    { name: "misto M01 com pendência anterior", archivedBefore: true, mapped: false, retainIssue: false, profileExists: false, priorIssueSnapshot: runnerInput.sourceSnapshot },
    { name: "pendência de outro snapshot", archivedBefore: true, mapped: false, retainIssue: false, profileExists: false, priorIssueSnapshot: "outro-snapshot" },
    { name: "sem evidência persistida", archivedBefore: true, mapped: false, retainIssue: false, profileExists: false },
  ];
  for (const { name, archivedBefore, mapped, retainIssue, profileExists, priorIssueSnapshot } of cases) {
    await t.test(name, async () => {
      const lease = { batchId: "lote-atual", ownerToken: "titular", generation: 1n };
      const batch = {
        id: lease.batchId, tenant_id: tenantId, source_snapshot: runnerInput.sourceSnapshot, state: "running",
        extractor_version: runnerInput.extractorVersion, transformer_version: runnerInput.transformerVersion,
        dictionary_version: runnerInput.dictionaryVersion, scope: runnerInput.scope, checkpoint: null,
      };
      const archive = (key: string, batchId: string, snapshot = batch.source_snapshot,
        table = "veiculos", payload: LegacyM08Row = { ...baseVehicle, ve_id: key }, source = sourceSystem) => ({
        id: `arquivo-${key}`, source_key: key, source_table: table, payload, import_batch_id: batchId,
        payload_schema_version: `${table}@2`, source_system: source, tenant_id: tenantId,
        import_batch: { tenant_id: tenantId, source_snapshot: snapshot },
      });
      const physical = [
        archive("20", lease.batchId),
        archive("21", archivedBefore ? previous : lease.batchId, batch.source_snapshot, "veiculos_adicional", {
          vea_id: "21", vea_id_veic: "20", vea_empresa: baseVehicle.ve_empresa,
        }),
        archive("30", "outro-lote", "outro-snapshot"),
        archive("40", lease.batchId, batch.source_snapshot, "veiculos", undefined, "outra-origem"),
        ...(archivedBefore ? [archive("10", previous, batch.source_snapshot, "veiculos", {
          ...baseVehicle, ve_id: "10", ...(mapped ? { ve_prop_nome: "Titular da ficha reutilizada" } : {}),
        })] : []),
      ];
      const newMap = (source_key: string, import_batch_id: string) => ({
        source_key, import_batch_id, target_id: `processo-${source_key}`,
        tenant_id: tenantId, source_system: sourceSystem, source_table: "veiculos", target_model: "ImpoundProcess",
      });
      const maps = profileExists && !mapped ? [] : [newMap("20", lease.batchId)];
      if (mapped) maps.push(newMap("10", previous));
      const created: string[] = [];
      const snapshots = new Map([[lease.batchId, batch.source_snapshot], [previous, batch.source_snapshot]]);
      if (priorIssueSnapshot) snapshots.set("lote-com-pendencia", priorIssueSnapshot);
      type Issue = { source_table: string; source_key_ref: string; issue_code: string; reason: string; state: string; import_batch_id: string };
      const issues: Issue[] = priorIssueSnapshot ? [{
        source_table: "veiculos", source_key_ref: legacyIssueKeyRef(sourceSystem, "veiculos", "10"),
        issue_code: "ORPHAN_PARENT", reason: "perfil_nao_mapeado", state: "open", import_batch_id: "lote-com-pendencia",
      }] : [];
      const tx = {
        $executeRaw: async () => 1,
        $queryRaw: async (sql: TemplateStringsArray) => sql.join("").includes("legacy_import_tenant_branch_bindings")
          ? [{ branch_id: branchId }] : [{ locked: 1 }],
        historicalRecord: {
          async findMany({ where, orderBy }: {
            where: Prisma.HistoricalRecordWhereInput; orderBy?: { source_key: "asc" };
          }) {
            const found = physical.filter((row) =>
              (where.import_batch_id === undefined || where.import_batch_id === row.import_batch_id) &&
              (where.source_system === undefined || where.source_system === row.source_system) &&
              (where.tenant_id === undefined || where.tenant_id === row.tenant_id) &&
              (typeof where.source_table === "string" ? where.source_table === row.source_table : where.source_table?.in?.includes(row.source_table)) &&
              (where.payload_schema_version === undefined || where.payload_schema_version === row.payload_schema_version) &&
              (!where.import_batch || ("is" in where.import_batch &&
                where.import_batch.is?.source_snapshot === row.import_batch.source_snapshot &&
                where.import_batch.is?.tenant_id === row.import_batch.tenant_id)));
            return orderBy?.source_key === "asc" ? found.sort((a, b) => a.source_key.localeCompare(b.source_key)) : found;
          },
        },
        historicalLink: { findMany: async () => [] },
        yard: { findMany: async () => [{ id: context.yardMap.get("P1"), branch_id: branchId, timezone: "UTC" }] },
        jurisdictionProfile: { findFirst: async () => profileExists ? { release_requirements: [] } : null },
        legacyRecordMap: {
          findMany: async ({ where }: { where: Prisma.LegacyRecordMapWhereInput }) =>
            maps.filter((map) => (!where.source_key || (typeof where.source_key === "object" && where.source_key.in?.includes(map.source_key))) &&
              (!where.import_batch_id || map.import_batch_id === where.import_batch_id) && map.source_system === where.source_system &&
              (!where.import_batch || ("is" in where.import_batch &&
                where.import_batch.is?.tenant_id === map.tenant_id &&
                where.import_batch.is?.source_snapshot === snapshots.get(map.import_batch_id)))),
          create: async ({ data }: { data: (typeof maps)[number] }) => {
            maps.push(data);
            created.push(data.source_key);
          },
        },
        impoundProcess: {
          create: async () => ({ id: `processo-novo-${created.length + 1}` }),
          findMany: async ({ where }: { where: { id: { in: string[] } } }) => maps
            .filter(({ target_id }) => where.id.in.includes(target_id)).map(({ target_id }) => ({ id: target_id })),
        },
        processPartyRole: { findMany: async () => [] },
        legacyImportIssue: {
          findFirst: async () => null,
          create: async ({ data }: { data: Omit<Issue, "state"> }) => {
            if (retainIssue) issues.push({ ...data, state: "open" });
          },
          findMany: async ({ where }: { where: Prisma.LegacyImportIssueWhereInput }) => issues.filter((issue) =>
            (!where.state || issue.state === where.state) &&
            (!where.import_batch_id || issue.import_batch_id === where.import_batch_id) &&
            (!where.OR || where.OR.some(({ source_key_ref, issue_code }) =>
              source_key_ref === issue.source_key_ref && issue_code === issue.issue_code)) &&
            (!where.import_batch || ("is" in where.import_batch &&
              where.import_batch.is?.tenant_id === tenantId &&
              where.import_batch.is?.source_snapshot === snapshots.get(issue.import_batch_id)))),
        },
        legacyImportBatch: { findFirst: async () => batch, update: async ({ data }: { data: object }) => Object.assign(batch, data) },
      };
      const client = { $transaction: async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx) } as unknown as PrismaClient;
      const run = async () => {
        const counters = await applyLegacyM01Projection(client, tenantId, {
          ...context, sourceSystem, importBatchId: lease.batchId, actorUserId: actor.userId, excludedSignals: new Map(),
        }, lease);
        await new PrismaLegacyImportRepository(client).finishBatchAndReleaseLease(tenantId, lease.batchId, {
          ...runnerInput, state: "done", m08LinkPassRan: true, checkpoint: { m01: counters },
          counters: { rowsRead: BigInt(counters.total), rowsWritten: BigInt(counters.projected),
            rowsHeld: BigInt(counters.held), rowsSkippedStructureOnly: 0n },
        }, lease);
      };
      if (!retainIssue && priorIssueSnapshot !== batch.source_snapshot) {
        await assert.rejects(run, /legacy_m01_vehicle_coverage_missing/);
        assert.equal(batch.state, "running");
        return;
      }
      await run();
      assert.equal(batch.state, "done");
      assert.deepEqual(created, profileExists ? (archivedBefore ? ["10", "20"] : ["20"]) : []);
      assert.deepEqual(maps.map(({ source_key }) => source_key).sort(),
        archivedBefore && (mapped || profileExists) ? ["10", "20"] : ["20"]);
      assert.deepEqual(issues.map(({ source_key_ref, reason }) => [source_key_ref, reason]), profileExists ? [] : [
        [legacyIssueKeyRef(sourceSystem, "veiculos", "10"), mapped ? "duplicado_destino_existente" : "perfil_nao_mapeado"],
        ...(mapped ? [[legacyIssueKeyRef(sourceSystem, "veiculos", "10"), "papel_pessoa_nao_classificado_no_legado (OWNER)"]] : []),
      ]);
    });
  }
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
