import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { PrismaClient } from "@prisma/client";

import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, type M04ProveSource, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";

import { planM04FinancialInstitutions } from "../src/modules/legacy-import/importers/m04.import.js";

const financeiras = [
  { fn_id: "001", fn_nome: "  Aurora  " },
  { fn_id: "002", fn_nome: " Horizonte " },
  { fn_id: "003", fn_nome: "HORIZONTE" },
  { fn_id: "004", fn_nome: "  " },
];

test("T-10-FINANCEIRAS planeja cadastros sem inferir nome ausente", () => {
  const plan = planM04FinancialInstitutions(financeiras);
  assert.deepEqual(plan.create, [{ sourceKey: "001", name: "Aurora" }]);
  assert.deepEqual(plan.hold, [
    { sourceKey: "002", motive: "conflito_de_cadastro" },
    { sourceKey: "003", motive: "conflito_de_cadastro" },
    { sourceKey: "004", motive: "par_incompleto" },
  ]);

  assert.deepEqual(planM04FinancialInstitutions([{ fn_id: 5, fn_nome: null }, { fn_id: 6 }]), {
    create: [],
    hold: [
      { sourceKey: "5", motive: "par_incompleto" },
      { sourceKey: "6", motive: "par_incompleto" },
    ],
  });
});

test("T-11 instituição reusa planejador e mantém as duas origens ambíguas em espera", () => {
  const plan = planM04FinancialInstitutions(financeiras);
  assert.deepEqual(plan.create.map(({ sourceKey }) => sourceKey), ["001"]);
  assert.deepEqual(plan.hold.map(({ sourceKey }) => sourceKey), ["002", "003", "004"]);
});

test("T-11 conserva fn_id textual com zeros, mesmo quando outro id tem a mesma forma numérica", () => {
  const plan = planM04FinancialInstitutions([
    { fn_id: "007", fn_nome: "Instituição Um" },
    { fn_id: 7, fn_nome: "Instituição Dois" },
  ]);
  assert.deepEqual(plan.create, [
    { sourceKey: "007", name: "Instituição Um" },
    { sourceKey: "7", name: "Instituição Dois" },
  ]);
  assert.deepEqual(plan.hold, []);
});

type Row = Record<string, unknown>;
type Query = { where: Row };

function classificationExecutor() {
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const records: Row[] = [];
  const maps: Row[] = [];
  const issues: Row[] = [];
  const accounts: Row[] = [];
  const customers: Row[] = [];
  const suppliers: Row[] = [];
  const yards = [{ id: "yard", tenant_id: tenantId }, { id: "alheio", tenant_id: "other" }];
  const links: Row[] = [];
  const audits: Row[] = [];
  const institutions = [{ id: "institution", tenant_id: tenantId, name: "Banco sintético", is_active: true }];
  const centers: Row[] = [{ id: "other", tenant_id: "other", name: "Oficina", is_active: true }];
  const categories: Row[] = [
    { id: "common", tenant_id: null, kind: "HISTORICO", name: "Serviço", is_active: true },
    { id: "local", tenant_id: tenantId, kind: "HISTORICO", name: "Serviço", is_active: true },
  ];
  const matches = (item: Row, where: Row) => Object.entries(where).every(([key, value]) => {
    if (key === "OR") return (value as Row[]).some((part) => matches(item, part));
    if (typeof value === "object" && value && "in" in value) {
      return (value as { in: string[] }).in.includes(String(item[key]));
    }
    if (key === "reason" && typeof value === "object") {
      return String(item.reason).startsWith((value as { startsWith: string }).startsWith.replace("\\_", "_"));
    }
    if (key === "name" && typeof value === "object") {
      return String(item.name).toLowerCase() === (value as { equals: string }).equals.toLowerCase();
    }
    return item[key] === value;
  });
  const delegate = (store: Row[], prefix: string) => ({
    findMany: async ({ where }: Query) => store.filter((item) => matches(item, where)),
    findFirst: async ({ where }: Query) => store.find((item) => matches(item, where)) ?? null,
    count: async ({ where }: Query) => store.filter((item) => matches(item, where)).length,
    create: async ({ data }: { data: Row }) => {
      const item = { id: prefix + store.length, is_active: true, created_at: new Date(0), updated_at: new Date(0), ...data };
      store.push(item);
      return item;
    },
  });
  let batch: Row;
  const client = {
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      return work({
        $executeRaw: async () => 0,
        $queryRaw: async () => [{ locked: 1 }],
        legacyImportBatch: {
          findFirst: async () => batch,
          update: async ({ data }: { data: Row }) => (batch = { ...batch, ...data }),
        },
        historicalRecord: {
          ...delegate(records, "archive"),
          findUnique: async ({ where }: Query) => {
            const item = records.find((record) => matches(record, where.tenant_id_source_table_source_key as Row));
            return item ? { ...item, links: [] } : null;
          },
        },
        legacyRecordMap: {
          ...delegate(maps, "map"),
          findUnique: async ({ where }: Query) => maps.find((item) =>
            matches(item, where.tenant_id_source_system_source_table_source_key_target_model_target_id as Row)) ?? null,
        },
        legacyImportIssue: {
          ...delegate(issues, "issue"),
          create: ({ data }: { data: Row }) => delegate(issues, "issue").create({ data: { state: "open", ...data } }),
        },
        costCenter: delegate(centers, "center"),
        financialCategory: delegate(categories, "category"),
        financialInstitution: delegate(institutions, "institution"),
        financialAccount: delegate(accounts, "account"),
        customer: delegate(customers, "customer"),
        supplier: delegate(suppliers, "supplier"),
        yard: delegate(yards, "yard"),
        supplierAccessScope: delegate(links, "link"),
        auditLog: delegate(audits, "audit"),
      });
    },
  };
  const prove: M04ProveSource = ({ origin }) => {
    if (origin.table === "bancos" && origin.sourceKey === "bank") {
      return { bankAccount: { institutionSourceKey: "001", agency: "0010", accountNumber: "0200-1" } };
    }
    if (origin.table === "pessoas" && origin.sourceKey !== "unknown") return { financialPartyRole: "Customer" };
    if (origin.table === "auto_socorro" && origin.sourceKey !== "sem-patio") {
      return { supplierYards: ["1", ...(origin.sourceKey === "patio-alheio" ? ["2"] : [])] };
    }
    return {};
  };
  const repository = new PrismaLegacyImportRepository(client as unknown as PrismaClient,
    undefined, undefined, undefined, undefined, undefined, prove);
  repository.findBatch = async () => batch as unknown as Awaited<ReturnType<typeof repository.findBatch>>;
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
  const project = repository.projectM04Archive.bind(repository);
  let calls = 0;
  repository.projectM04Archive = (...args) => {
    calls++;
    return project(...args);
  };
  repository.createBatchAndAcquireLease = async (_, input) => {
    const batchId = input.sourceSnapshot;
    batch = {
      id: batchId, tenant_id: tenantId, source_snapshot: input.sourceSnapshot,
      extractor_version: input.extractorVersion, transformer_version: input.transformerVersion,
      dictionary_version: input.dictionaryVersion, source_organization_map_version: null,
      target_yard_legacy_id: null, scope: input.scope, checkpoint: { m04: input.m04Checkpoint },
      rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
    };
    return { batch: (await repository.findBatch(tenantId, batchId))!, lease: { batchId, ownerToken: "owner", generation: 1n } };
  };
  repository.finishBatchAndReleaseLease = async (_, id, data) => {
    batch = { ...batch, state: data.state, checkpoint: data.checkpoint };
    return (await repository.findBatch(tenantId, id))!;
  };
  repository.failBatchAndReleaseLease = async (_, id) => (await repository.findBatch(tenantId, id))!;
  const runner = new LegacyImportBatchRunner(repository);
  async function run(importBatchId: string, name = "Oficina", additional?: Record<string, M04SourceRow[]>) {
    const rows: Record<string, M04SourceRow[]> = {
      ...Object.fromEntries(inventory.map(({ itemId }) => [itemId.split(".")[0]!, []])),
      centro_custo: [
        { sourceKey: "001", row: { cc_id: "001", cc_empresa: "2", cc_descricao: name, cc_apagado: "N" } },
        { sourceKey: "002", row: { cc_id: "002", cc_empresa: "2", cc_descricao: "  ", cc_apagado: "N" } },
      ],
      historico: [
        { sourceKey: "001", row: { ht_id: "001", ht_empresa: "2", ht_cod: "7", ht_descricao: "Serviço", ht_apagado: "N" } },
        { sourceKey: "002", row: { ht_id: "002", ht_empresa: "2", ht_descricao: "Sem código", ht_apagado: "N" } },
      ],
      origem_conta: [
        { sourceKey: "001", row: { oc_id: "001", oc_empresa: "2", oc_descricao: "Serviço", oc_apagado: "N" } },
        { sourceKey: "002", row: { oc_id: "002", oc_empresa: "2", oc_descricao: "Indefinida" } },
      ],
      ...additional,
    };
    return runner.run({
      tenantId, sourceSystem: "synthetic-m04-classifications", sourceSnapshot: importBatchId, actorUserId: "operador",
      extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture",
      scope: "finance", manifest: {}, tables: [], columns: [],
      m04Projection: {
        inventory, rows, financialClassifications: true, ...(additional && { financialAccountsAndParties: true }),
        manifest: Object.fromEntries(Object.entries(rows).map(([table, items]) => [table, items.length])),
      },
    });
  }
  async function runBlocked(...args: Parameters<typeof run>) {
    await assert.rejects(run(...args), /legacy_import_blocking_issues_open/);
    const result = (await repository.findBatch(tenantId, args[0]))!;
    assert.equal(result.state, "failed");
    return result;
  }
  return { run, runBlocked, centers, categories, accounts, customers, suppliers, links, audits, records, issues, maps, tenantId, get calls() { return calls; } };
}

test("T-10/T-15/T-20 · três classificações no recorte local e replay por chave exata", async () => {
  const memory = classificationExecutor();
  const first = await memory.runBlocked("first");
  assert.equal(memory.calls, 1);
  assert.equal(first.rows_held, 3n);
  assert.equal(first.rows_written, 3n);
  assert.equal(memory.records.length, 6);
  assert.deepEqual(memory.issues.map(({ source_table, reason }) => [source_table, reason]), [
    ["m04fin__centro_custo", "m04_par_incompleto"],
    ["m04fin__historico", "m04_par_incompleto"],
    ["m04fin__origem_conta", "m04_par_incompleto"],
  ]);
  assert.deepEqual(memory.centers.slice(1).map(({ name }) => name), ["Oficina"]);
  assert.deepEqual(memory.categories.slice(2).map(({ kind, name }) => [kind, name]), [["ORIGEM", "Serviço"]]);
  const targets = memory.maps.filter(({ relation_type }) => relation_type === "1:1");
  assert.deepEqual(targets.map(({ source_table, source_key, target_model, target_id }) =>
    [source_table, source_key, target_model, target_id]), [
    ["centro_custo", "001", "CostCenter", memory.centers[1]?.id],
    ["historico", "001", "FinancialCategory", "local"],
    ["origem_conta", "001", "FinancialCategory", memory.categories[2]?.id],
  ]);
  const before = structuredClone(memory.maps);
  const second = await memory.runBlocked("second");
  assert.equal(memory.calls, 2);
  assert.equal(m04CheckpointOf(second.checkpoint)?.replayed, 3);
  assert.deepEqual(memory.maps, before);
  assert.equal(memory.issues.length, 3);
  assert.equal(memory.centers.length, 2);
  assert.equal(memory.categories.length, 3);
});

test("T-10/T-17 · banco comprovado, papel explícito e documentos inválidos ou repetidos em espera", async () => {
  const memory = classificationExecutor();
  memory.maps.push({
    tenant_id: memory.tenantId, source_system: "synthetic-m04-classifications", source_table: "financeiras",
    source_key: "001", target_model: "FinancialInstitution", target_id: "institution", relation_type: "1:1",
  }, ...[["1", "yard"], ["2", "alheio"]].map(([source_key, target_id]) => ({
    tenant_id: memory.tenantId, source_system: "synthetic-m04-classifications", source_table: "patios", source_key, target_model: "Yard", target_id,
  })));
  const person = (id: string, document: string) => ({
    sourceKey: id, row: { pe_id: id, pe_empresa: "2", pe_razao: `Pessoa ${id}`, pe_cpfcnpj: document,
      pe_email: "synthetic@example.invalid", pe_ativo: "S", pe_apagado: "N" },
  });
  const provider = (id: string, active: string, document = "12.345.678/0001-95") => ({
    sourceKey: id, row: { as_id: id, as_empresa: "2", as_razao: `Prestador ${id}`, as_cpfcnpj: document,
      as_email: "synthetic@example.invalid", as_ativo: active, as_apagado: "N" },
  });
  const sources = {
    bancos: [
      { sourceKey: "bank", row: { bc_id: "bank", bc_empresa: "2", bc_descricao: "Conta sintética", bc_apagado: "N" } },
      { sourceKey: "unknown", row: { bc_id: "unknown", bc_empresa: "2", bc_descricao: "Conta sem prova", bc_apagado: "N" } },
      { sourceKey: "old-gateway", row: { bc_id: "old-gateway", bc_empresa: "2", bc_descricao: "Boleto antigo",
        bc_apagado: "N", bc_path_impr: "synthetic-gateway-path" } },
    ],
    pessoas: [
      person("customer", "123.456.789-09"), person("invalid", "111.111.111-11"),
      person("duplicate1", "529.982.247-25"), person("duplicate2", "52998224725"),
      person("unknown", "987.654.321-00"),
    ],
    auto_socorro: [provider("active", "S"), provider("inactive", "N"),
      provider("sem-patio", "S", "11.222.333/0001-81"), provider("patio-alheio", "S", "11.444.777/0001-61")],
  };
  await memory.runBlocked("first", undefined, sources);
  assert.deepEqual(memory.accounts.map(({ tenant_id, name, bank_name, agency, account_number }) =>
    [tenant_id, name, bank_name, agency, account_number]), [[memory.tenantId, "Conta sintética", "Banco sintético", "0010", "0200-1"]]);
  assert.deepEqual(memory.customers.map(({ name, document }) => [name, document]), [["Pessoa customer", "12345678909"]]);
  assert.deepEqual(memory.suppliers.map(({ name }) => name), ["Prestador active"], "sem pátio, ou com pátio que não é da organização, não nasce");
  assert.deepEqual(memory.links.map(({ tenant_id, supplier_id, scope_type, yard_id, branch_id, created_by }) =>
    [tenant_id, supplier_id, scope_type, yard_id, branch_id, created_by]), [[memory.tenantId, memory.suppliers[0]!.id, "YARD", "yard", null, "operador"]]);
  assert.deepEqual(memory.audits.map(({ action, entity_id, actor_user_id }) => [action, entity_id, actor_user_id]),
    [["supplier.access_scopes_reconciled", memory.suppliers[0]!.id, "operador"]]);
  assert.equal(memory.issues.filter(({ source_table }) => source_table === "m04fin__bancos").length, 2);
  assert.equal(memory.issues.filter(({ source_table }) => source_table === "m04fin__pessoas").length, 4);
  assert.equal(memory.issues.filter(({ source_table }) => source_table === "m04fin__auto_socorro").length, 3);
  const evidence = memory.records.filter(({ source_table }) => source_table === "m04fin__pessoas");
  assert.equal(evidence.length, 5);
  assert.ok(evidence.every(({ payload }) => !Object.hasOwn(payload as object, "pe_cpfcnpj")));
  assert.equal(JSON.stringify(memory.records).includes("synthetic-gateway-path"), false);
  const maps = structuredClone(memory.maps);
  const issues = structuredClone(memory.issues);
  const second = await memory.runBlocked("second", undefined, sources);
  // Seis destinos reaproveitados e uma revisão estrutural reaproveitada que continua em espera.
  assert.equal(m04CheckpointOf(second.checkpoint)?.replayed, 7);
  assert.equal(second.rows_held, 12n);
  assert.deepEqual(memory.maps, maps);
  assert.deepEqual(memory.issues, issues);
  assert.deepEqual([memory.accounts.length, memory.customers.length, memory.suppliers.length, memory.links.length, memory.audits.length], [1, 1, 1, 1, 1]);
});

test("T-14 · conteúdo divergente na mesma origem recusa a unidade antes de gravar", async () => {
  const memory = classificationExecutor();
  await memory.runBlocked("first");
  const before = structuredClone([memory.records, memory.maps, memory.centers, memory.categories, memory.issues]);
  await assert.rejects(memory.run("second", "Outra oficina"), /legacy_m04_source_conflict/);
  assert.deepEqual([memory.records, memory.maps, memory.centers, memory.categories, memory.issues], before);
});
