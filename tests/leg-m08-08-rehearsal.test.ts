import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { legacyIssueKeyRef, reconcileLegacyImportCounters } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { LEGACY_M08_KEY_COLUMNS, type LegacyM08Table } from "../src/modules/legacy-import/importers/m08.js";
import { compileLegacyM09ColumnPlan } from "../src/modules/legacy-import/importers/m09.js";
import {
  applyLegacyM08People,
  type M08ProjectionTarget,
  type M08ProjectionTargetTx,
} from "../src/modules/legacy-import/importers/m08.import.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { addressKey } from "../src/modules/parties/merge/party-dedup.js";
import { buildLegM0808Fixture } from "./helpers/leg-m08-08-fixture.js";

function recordingHarness() {
  const maps = new Map<string, string>();
  const partiesByDocument = new Map<string, string>();
  const parties: Array<{ id: string; organizationCode: string }> = [];
  const contacts: Array<Parameters<M08ProjectionTargetTx["ensurePartyContact"]>[0]> = [];
  const documents: Array<Parameters<M08ProjectionTargetTx["ensurePartyDocument"]>[0]> = [];
  const holds: Array<Parameters<M08ProjectionTargetTx["hold"]>[0]> = [];
  const roles: Array<Parameters<M08ProjectionTargetTx["ensureProcessPartyRole"]>[0]> = [];
  const archives: Array<Parameters<M08ProjectionTargetTx["archive"]>[0]> = [];
  const checkpoints: Array<Parameters<M08ProjectionTargetTx["checkpoint"]>[0]> = [];
  let partySequence = 0;
  const composite = (sourceTable: string, sourceKey: string, targetModel: string) => `${sourceTable}\u0000${sourceKey}\u0000${targetModel}`;
  const tx: M08ProjectionTargetTx = {
    async resolveMap(sourceTable, sourceKey, targetModel) { return maps.get(composite(sourceTable, sourceKey, targetModel)) ?? null; },
    async putMap(input) { maps.set(composite(input.sourceTable, input.sourceKey, input.targetModel), input.targetId); },
    async archive(record) { archives.push(record); },
    async hold(issue) { holds.push(issue); },
    async recordCounterHold(issue) { holds.push(issue); },
    async resolveProcessId() { return "process-1"; },
    async ensureParty(party) {
      const documentKey = party.document.documentKey === null ? null : `${party.document.documentType}:${party.document.documentKey}`;
      const existing = documentKey === null ? null : partiesByDocument.get(documentKey) ?? null;
      if (existing !== null) return { id: existing, created: false };
      partySequence += 1;
      const id = `party-${partySequence}`;
      parties.push({ id, organizationCode: party.organizationCode });
      if (documentKey !== null) partiesByDocument.set(documentKey, id);
      return { id, created: true };
    },
    async ensurePartyDocument(input) { documents.push(input); return { id: "document", created: true }; },
    async ensurePartyContact(input) { contacts.push(input); return { id: `contact-${contacts.length}`, created: true }; },
    async ensurePartyKind() { return { id: "kind", created: true }; },
    async ensureProcessPartyRole(input) { roles.push(input); return { id: `${input.role}:${input.partyId}`, created: true }; },
    async checkpoint(input) { checkpoints.push(input); },
  };
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) { return work(tx); },
  };
  return { target, maps, parties, contacts, documents, holds, roles, archives, checkpoints };
}

function inventoryRows() {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

function csvColumns(table: string): string[] {
  return readFileSync(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"))
    .filter(([candidate]) => candidate === table)
    .map(([, column]) => column!);
}

function syntheticRow(table: LegacyM08Table): Record<string, unknown> {
  const key = LEGACY_M08_KEY_COLUMNS[table];
  return Object.fromEntries(csvColumns(table).map((column) => {
    if (column === key) return [column, "1"];
    if (/^ve_nome_foto_adicional\d+$/.test(column)) return [column, ""];
    if (column === "ve_qnt_foto_reparo" || column === "ve_qnt_foto_docto") return [column, "0"];
    return [column, `sintetico-${column}`];
  }));
}

test("T-R3 reconciliacao fecha", async () => {
  const checkpoints: Array<{ table: string; rowsRead: number; rowsWritten: number; rowsHeld: number; rowsSkippedStructureOnly: number }> = [];
  const holds: Array<Parameters<M08ProjectionTargetTx["hold"]>[0]> = [];
  const tx: M08ProjectionTargetTx = {
    async resolveMap() { return null; },
    async putMap() {},
    async archive() {},
    async hold(issue) { holds.push(issue); },
    async recordCounterHold() {},
    async resolveProcessId() { return null; },
    async ensureParty() { return { id: "party", created: true }; },
    async ensurePartyDocument() { return { id: "document", created: true }; },
    async ensurePartyContact() { return { id: "contact", created: true }; },
    async ensurePartyKind() { return { id: "kind", created: true }; },
    async ensureProcessPartyRole() { return { id: "role", created: true }; },
    async checkpoint(input) { checkpoints.push(input); },
  };
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) { return work(tx); },
  };

  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy",
    importBatchId: "batch-t-r3",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: {
      motoristas: [{ mt_id: "1", mt_empresa: "EMP1", mt_descricao: "Motorista Sintetico" }],
      atendimento_seguradora: [{ at_id: "2", at_seguradora: "Sem destino projetado" }],
      veiculos_emails: [{ ve_id: "3" }],
    },
    target,
  });

  assert.deepEqual(result.reconciliation, { rowsRead: 3, accounted: 3, closed: true });
  assert.equal(checkpoints.length, 3);
  assert.ok(checkpoints.some((checkpoint) => checkpoint.rowsHeld === 1));
  const checkpointOf = (table: string) => checkpoints.find((checkpoint) => checkpoint.table === table);
  assert.deepEqual(checkpointOf("atendimento_seguradora"), { table: "atendimento_seguradora", rowsRead: 1, rowsWritten: 0, rowsHeld: 1, rowsSkippedStructureOnly: 0 });
  assert.deepEqual(checkpointOf("motoristas"), { table: "motoristas", rowsRead: 1, rowsWritten: 1, rowsHeld: 0, rowsSkippedStructureOnly: 0 });
  assert.deepEqual(checkpointOf("veiculos_emails"), { table: "veiculos_emails", rowsRead: 1, rowsWritten: 0, rowsHeld: 0, rowsSkippedStructureOnly: 1 });
  assert.equal(holds.length, 1, "atendimento_seguradora: exatamente 1 espera gravada para a unica linha da particao");
  assert.deepEqual(holds[0], {
    sourceTable: "atendimento_seguradora",
    sourceKeyRef: legacyIssueKeyRef("patio_legacy", "atendimento_seguradora", "2"),
    issueCode: "TABELA_SEM_USO_NO_CODIGO",
    severity: "info",
    reason: "tabela_sem_uso_no_codigo",
  });
  for (const checkpoint of checkpoints) {
    const reconciled = reconcileLegacyImportCounters({
      rowsRead: BigInt(checkpoint.rowsRead),
      rowsWritten: BigInt(checkpoint.rowsWritten),
      rowsHeld: BigInt(checkpoint.rowsHeld),
      rowsSkippedStructureOnly: BigInt(checkpoint.rowsSkippedStructureOnly),
    });
    assert.equal(reconciled.rowsRead, reconciled.accounted);
  }
  const source = readFileSync(new URL("../src/modules/legacy-import/importers/m08.import.ts", import.meta.url), "utf8");
  assert.equal(source.match(/reconcileLegacyImportCounters\(reconciliationCounters\);/g)?.length, 1, "M16: o executor deve recusar lote incoerente");
});

test("T-R1 ensaio integral por empresa bate com a contagem independente", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP2"] });
  const harness = recordingHarness();
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy",
    importBatchId: "batch-t-r1",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1", EMP2: "branch-2" },
    rows: fixture.rows,
    target: harness.target,
  });
  assert.equal(result.rowsRead, fixture.expected.totalRows);
  assert.equal(result.awaitingOwnerDecision, fixture.expected.awaitingOwnerDecision);
  assert.deepEqual(result.byOrganization, fixture.expected.byOrganization, JSON.stringify(result.byOrganization));
  assert.doesNotMatch(JSON.stringify(result), /SENTINELA-NOME-0808F3|52998224725|11144477735/);
});

test("T-R2 autoMerges conta so documento valido e sugestao nao funde", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
  const base = fixture.rows.veiculos![0]!;
  const vehicles = [
    { ...base, ve_id: "r2-1", ve_prop_nome: "Documento Igual A", ve_prop_cpfcnpj: "52998224725", ve_prop_fone: "" },
    { ...base, ve_id: "r2-2", ve_prop_nome: "Documento Igual B", ve_prop_cpfcnpj: "52998224725", ve_prop_fone: "" },
    { ...base, ve_id: "r2-3", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "", ve_prop_fone: "1133334444" },
    { ...base, ve_id: "r2-4", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "", ve_prop_fone: "1133334444" },
  ];
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy", importBatchId: "batch-t-r2", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" }, rows: { veiculos: vehicles }, target: recordingHarness().target,
  });
  assert.equal(result.autoMerges, 1);
  assert.ok(result.suggestions >= 1);
  assert.equal(result.partiesCreated, 3);
});

test("T-R4 linha sem destino recusa a tabela antes do checkpoint", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
  const row = fixture.rows.pessoas![0]!;
  const harness = recordingHarness();
  await assert.rejects(
    applyLegacyM08People({
      sourceSystem: "patio_legacy", importBatchId: "batch-t-r4", inventory: inventoryRows(),
      sourceOrganizationMap: { EMP1: "branch-1" }, rows: { pessoas: [row, { ...row }] }, target: harness.target,
    }),
    (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_rows_not_reconciled",
  );
  assert.equal(harness.checkpoints.filter((checkpoint) => checkpoint.table === "pessoas").length, 0);
});

test("T-R5 observacao e cidade originais ficam no acervo sem gerar espera", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
  const vehicle = {
    ...fixture.rows.veiculos![0]!,
    ve_obs_entrada: "valor deslocado",
    ve_tem_procurador: "S",
    ve_proc_nome: "Procurador Sintético",
    ve_proc_cpfcnpj: "52998224725",
    ve_proc_cep: "01001000",
    ve_proc_end_num: "5",
    ve_proc_cidade: "Cidade-Sentinela",
  };
  const harness = recordingHarness();
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy", importBatchId: "batch-t-r5", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" }, rows: { veiculos: [vehicle] }, target: harness.target,
  });
  assert.equal(result.byOrganization.EMP1?.byReason.MEDICAO_MISTURADA, undefined);
  assert.ok(!harness.holds.some((hold) => hold.issueCode === "MEDICAO_MISTURADA"));
  assert.equal(harness.archives.length, 1);
  assert.equal(harness.archives[0]!.payload.ve_obs_entrada, vehicle.ve_obs_entrada);
  assert.equal(harness.archives[0]!.payload.ve_proc_cidade, vehicle.ve_proc_cidade);
  const key = addressKey("01001000", "5");
  assert.equal(harness.contacts.find((contact) => contact.kind === "ADDRESS" && contact.normalizedKey === key), undefined);
  const attorney = harness.roles.find(({ role }) => role === "ATTORNEY");
  const address = attorney?.snapshot.contacts.find((contact) => contact.kind === "ADDRESS");
  assert.ok(address, "Endereço parcial deve permanecer no retrato do procurador");
  assert.equal(address.postalCode, "01001000");
  assert.equal(address.number, "5");
  assert.equal(address.city, undefined);
});

test("T-46 J1-G2 M08 confere cidade por coluna, preserva a ficha e continua a carga", async (t) => {
  const sourceSystem = "patio_legacy";
  const inventory = inventoryRows();
  const base = buildLegM0808Fixture({ organizations: ["EMP1"] }).rows.veiculos![0]!;
  const authorityArchiveColumns = compileLegacyM09ColumnPlan(
    readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
      .trimEnd().split(/\r?\n/).slice(1).map((line) => {
        const [itemId, , , description, , usage] = line.split(";");
        return { itemId: itemId!, description: description!, usage: usage! };
      }),
  ).filter(({ table }) => table === "autoridades");
  const fields = [
    { table: "veiculos", column: "ve_proc_cidade", row: {
      ...base, ve_obs_entrada: "", ve_tem_procurador: "S", ve_proc_nome: "Procurador Sintético",
      ve_prop_cpfcnpj: "11144477735", ve_proc_cpfcnpj: "52998224725", ve_proc_end: "Endereço alvo",
    } },
    { table: "veiculos", column: "ve_prop_cidade", row: { ...base, ve_prop_end: "Endereço alvo" } },
    { table: "veiculos_adicional", column: "vea_comprador_cidade", row: {
      ...Object.fromEntries(csvColumns("veiculos_adicional").map((column) => [column, ""])),
      vea_id: "1", vea_empresa: "EMP1", vea_comprador_nome: "Comprador Sintético",
      vea_comprador_cpfcnpj: "52998224725", vea_comprador_end: "Endereço alvo",
    } },
    { table: "autoridades", column: "au_cidade", row: {
      ...Object.fromEntries(authorityArchiveColumns.map(({ column }) => [column, ""])),
      au_id: "1", au_empresa: "EMP1", au_descricao: "Autoridade Sintética",
    } },
  ] as const;
  const cases = [
    { name: "vazio", value: "", expected: null, review: false },
    { name: "só números", value: 123456, expected: null, review: true },
    { name: "só símbolos", value: "!@#", expected: null, review: true },
    { name: "dígito no meio", value: "Cam1pinas", expected: null, review: true },
    { name: "normal", value: "Campinas", expected: "Campinas", review: false },
    { name: "com acento e hífen", value: "São João-del-Rei", expected: "São João-del-Rei", review: false },
  ] as const;

  for (const { table, column, row } of fields) {
    for (const { name, value, expected, review } of cases) {
      await t.test(`${table}.${column} · ${name}`, async () => {
        const source: Record<string, unknown> = { ...row, [column]: value };
        const sourceKey = String(source[LEGACY_M08_KEY_COLUMNS[table]]);
        const harness = recordingHarness();
        const result = await applyLegacyM08People({
          sourceSystem, importBatchId: "batch-t-46-cidade", inventory,
          sourceOrganizationMap: { EMP1: "branch-1" }, rows: { [table]: [source] }, target: harness.target,
        });
        const address = harness.contacts.find((contact) => contact.kind === "ADDRESS"
          && (table === "autoridades" || contact.street === "Endereço alvo"));
        if (table === "autoridades" || expected === null) assert.equal(address, undefined);
        else assert.equal(address?.city, expected);
        assert.deepEqual(harness.holds.filter(({ issueCode }) => issueCode === "MEDICAO_MISTURADA"), review ? [{
          sourceTable: table, sourceKeyRef: legacyIssueKeyRef(sourceSystem, table, sourceKey),
          issueCode: "MEDICAO_MISTURADA", severity: "review", reason: `cidade_suspeita_no_legado (${column})`,
        }] : []);
        assert.equal(result.byOrganization.EMP1?.byReason.MEDICAO_MISTURADA, review ? 1 : undefined);
        assert.deepEqual(result.reconciliation, { rowsRead: 1, accounted: 1, closed: true });
        assert.equal(harness.checkpoints.length, 1);
        const archive = table === "autoridades"
          ? transformLegacyRow({ sourceSystem, table, keyColumns: ["au_id"], columns: authorityArchiveColumns }, source).record
          : harness.archives[0]!;
        assert.equal(archive.payload[column], value);
      });
    }
  }
});

test("T-46 J1-G4 valida a cidade inteira com e sem nome", async (t) => {
  const inventory = inventoryRows();
  const sourceSystem = "patio_legacy";
  const base = buildLegM0808Fixture({ organizations: ["EMP1"] }).rows.veiculos![0]!;
  const cases = [
    { label: "vazia", city: "", review: false },
    { label: "uma letra", city: "A", review: true },
    { label: "duas letras", city: "Se", review: false },
    { label: "40 letras", city: "A".repeat(40), review: false },
    { label: "41 letras", city: "A".repeat(41), review: true },
    { label: "dígito no início", city: "1Campinas", review: true },
    { label: "dígito no meio", city: "Cam1pinas", review: true },
    { label: "dígito no fim", city: "Campinas 1", review: true },
    { label: "só dígitos", city: "123456", review: true },
    { label: "símbolo", city: "Cam@pinas", review: true },
    { label: "controle", city: "Campinas\n", review: true },
    { label: "acento e hífen", city: "São João-del-Rei", review: false },
    { label: "apóstrofo e ponto", city: "S. João d'Água", review: false },
  ];
  const fields = [
    { table: "veiculos", prefix: "ve_proc", role: "ATTORNEY" },
    { table: "veiculos", prefix: "ve_condutor", role: "DRIVER" },
    { table: "veiculos_documentos", prefix: "vd_proc", role: "ATTORNEY" },
    { table: "veiculos_documentos", prefix: "vd_prop", role: "AUCTION_WINNER" },
    { table: "veiculos_documentos", prefix: "vd_lib", role: "RECIPIENT" },
  ] as const;
  for (const { table, prefix, role } of fields) {
    const column = `${prefix}_cidade`;
    const documentColumn = prefix === "ve_condutor" ? "ve_condutor_cpf" : `${prefix}_cpfcnpj`;
    const template = table === "veiculos" ? { ...base, ve_tem_procurador: prefix === "ve_proc" ? "S" : "N" } : {
      ...Object.fromEntries(csvColumns(table).map((key) => [key, ""])),
      vd_id: "1", vd_empresa: "EMP1", vd_id_veiculo: "1", vd_tem_procurador: prefix === "vd_proc" ? "S" : "N",
      vd_tipo_documento: prefix === "vd_prop" ? "Liberação de Veículo Leiloado" : "",
    };
    for (const hasName of [true, false]) {
      for (const { label, city, review } of cases) {
        await t.test(`${column} · ${label} · ${hasName ? "com nome" : "sem nome"}`, async () => {
          const row: Record<string, unknown> = {
            ...template, [`${prefix}_nome`]: hasName ? "Procurador Sintético" : "",
            [documentColumn]: hasName ? "52998224725" : "", [`${prefix}_end`]: "Rua Sintética",
            [column]: city,
          };
          const harness = recordingHarness();
          const result = await applyLegacyM08People({
            sourceSystem, importBatchId: "batch-j1-g4", inventory, sourceOrganizationMap: { EMP1: "branch-1" },
            rows: { [table]: [row] }, target: harness.target,
          });
          const sourceKey = String(row[LEGACY_M08_KEY_COLUMNS[table]]);
          const issueRef = legacyIssueKeyRef(sourceSystem, table, sourceKey);
          assert.deepEqual(harness.holds.filter(({ issueCode }) => issueCode === "MEDICAO_MISTURADA"), review ? [{
            sourceTable: table, sourceKeyRef: issueRef, issueCode: "MEDICAO_MISTURADA",
            severity: "review", reason: `cidade_suspeita_no_legado (${column})`,
          }] : []);
          const address = harness.contacts.find((contact) => contact.street === "Rua Sintética");
          assert.equal(address?.city, hasName && !review && city ? city : undefined);
          assert.equal(harness.roles.some((link) => link.role === role), hasName);
          assert.equal(harness.archives[0]?.payload[column], city);
          assert.deepEqual(result.reconciliation, { rowsRead: 1, accounted: 1, closed: true });
          assert.equal(harness.checkpoints.length, 1);
        });
      }
    }
  }
});

test("T-46 J1-G5 valida antes de deduplicar nas seis ordens de três fichas", async (t) => {
  const inventory = inventoryRows();
  const sourceSystem = "patio_legacy";
  const table = "veiculos";
  const base = buildLegM0808Fixture({ organizations: ["EMP1"] }).rows.veiculos![0]!;
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const cases = [
    { column: "ve_proc_cidade", valid: "Campinas", invalid: "123456", issue: "MEDICAO_MISTURADA", kind: "ADDRESS", field: "city" },
    { column: "ve_proc_fone", valid: "1133334444", invalid: "11x33334444", issue: "FONE_COM_TEXTO", kind: "PHONE", field: "phone" },
    { column: "ve_prop_email", valid: "sintetico@example.test", invalid: "sintetico@example", issue: "EMAIL_INVALIDO", kind: "EMAIL", field: "email" },
    { column: "ve_proc_cpfcnpj", valid: "52998224725", invalid: "52998224726", issue: "DOCUMENTO_INVALIDO", kind: null, field: null },
  ] as const;

  for (const { column, valid, invalid, issue, kind, field } of cases) {
    const rows = [valid, invalid, ""].map((value, index) => ({
      ...base, ve_id: String(index + 1), ve_tem_procurador: "S", ve_obs_entrada: "",
      ve_data_entrada: ["2024-01-01", "2024-02-01", "2024-03-01"][index]!,
      ve_prop_cpfcnpj: "11144477735", ve_proc_cpfcnpj: "52998224725", ve_proc_nome: "Procurador Sintético",
      ve_proc_end: "Rua Sintética", ve_proc_end_num: "20", ve_proc_cep: "13000000",
      ve_proc_fone: "", ve_prop_email: "", [column]: value,
    }));
    for (const order of orders) {
      await t.test(`${column} · ${order.map((index) => index + 1).join("-")}`, async () => {
        const harness = recordingHarness();
        const result = await applyLegacyM08People({
          sourceSystem, importBatchId: "batch-j1-g5", inventory, sourceOrganizationMap: { EMP1: "branch-1" },
          rows: { veiculos: order.map((index) => rows[index]!) }, target: harness.target,
        });
        const expectedRole = kind === "EMAIL" ? "OWNER" : "ATTORNEY";
        const partyIds = [...new Set(harness.roles.filter(({ role }) => role === expectedRole).map(({ partyId }) => partyId))];
        // Fichas sem documento válido mantêm pessoas provisórias distintas.
        assert.equal(partyIds.length, kind === null ? 3 : 1);
        const documents = harness.documents.filter(({ partyId }) => partyIds.includes(partyId));
        assert.deepEqual(documents.map(({ value }) => value), [kind === "EMAIL" ? "11144477735" : "52998224725"]);
        if (field !== null) {
          const contacts = harness.contacts.filter(({ kind: contactKind, partyId }) => contactKind === kind && partyIds.includes(partyId));
          assert.deepEqual(contacts.map((contact) => contact[field]), [valid]);
        }
        const rejected = harness.holds.filter(({ issueCode, reason }) => issueCode === issue && reason.endsWith(`(${column})`));
        assert.deepEqual(rejected.map(({ sourceKeyRef }) => sourceKeyRef).sort(), (kind === null ? ["2", "3"] : ["2"])
          .map((key) => legacyIssueKeyRef(sourceSystem, table, key)).sort());
        assert.deepEqual(harness.archives.map(({ payload }) => payload[column]).sort(), [valid, invalid, ""].sort());
        assert.deepEqual(result.reconciliation, { rowsRead: 3, accounted: 3, closed: true });
        assert.equal(harness.checkpoints.length, 1);
      });
    }
  }
});

test("T-46 J1-G3 M08 grava todos os motivos do procurador da mesma ficha", async (t) => {
  const inventory = inventoryRows();
  const sourceSystem = "patio_legacy";
  const fields = [
    { suffix: "cpfcnpj", valid: "52998224725", invalid: "11111111111", code: "DOCUMENTO_INVALIDO", reason: "documento_invalido_no_legado" },
    { suffix: "cidade", valid: "Campinas", invalid: 123456, code: "MEDICAO_MISTURADA", reason: "cidade_suspeita_no_legado" },
    { suffix: "fone", valid: "11987654321", invalid: "telefone antigo", code: "FONE_COM_TEXTO", reason: "fone_com_texto_no_legado" },
  ] as const;
  type Field = typeof fields[number];
  const combinations = fields.flatMap<{ first?: Field; second?: Field; secondValue?: string | number }>((first) => [
    { first },
    ...fields.filter((second) => second !== first).flatMap((second) => [
      { first, second, secondValue: second.invalid },
      { first, second, secondValue: "" },
    ]),
  ]);
  const scenarios: typeof combinations = [{}, ...combinations];
  const sources = [
    { table: "veiculos", prefix: "ve_proc", flag: "ve_tem_procurador", keys: {
      ve_id: "1", ve_empresa: "EMP1", ve_prop_nome: "Proprietário Sintético", ve_prop_cpfcnpj: "11144477735",
    } },
    { table: "veiculos_documentos", prefix: "vd_proc", flag: "vd_tem_procurador", keys: {
      vd_id: "1", vd_empresa: "EMP1", vd_id_veiculo: "1",
    } },
  ] as const;

  for (const { table, prefix, flag, keys } of sources) {
    const defaults = Object.fromEntries(csvColumns(table).map((column) => [column, ""]));
    for (const marked of [false, true]) {
      for (const named of [false, true]) {
        for (const { first, second, secondValue } of scenarios) {
          const label = `${table} · marcado=${marked} · nome=${named} · ${first?.suffix ?? "campos válidos"}`
            + (second ? ` + ${second.suffix} ${secondValue === "" ? "vazio" : "inválido"}` : "");
          await t.test(label, async () => {
            const values: Record<string, string | number> = Object.fromEntries(fields.map(({ suffix, valid }) => [`${prefix}_${suffix}`, valid]));
            if (first) values[`${prefix}_${first.suffix}`] = first.invalid;
            if (second && secondValue !== undefined) values[`${prefix}_${second.suffix}`] = secondValue;
            const nameColumn = `${prefix}_nome`;
            const source = { ...defaults, ...keys, ...values, [flag]: marked ? "S" : "N", [nameColumn]: named ? "Procurador Sintético" : "" };
            const harness = recordingHarness();
            const result = await applyLegacyM08People({
              sourceSystem, importBatchId: "batch-t-46-motivos", inventory,
              sourceOrganizationMap: { EMP1: "branch-1" }, rows: { [table]: [source] }, target: harness.target,
            });
            const expected: string[] = [];
            if (first) expected.push(`${first.code} · ${first.reason} (${prefix}_${first.suffix})`);
            if (second && secondValue !== "") {
              expected.push(`${second.code} · ${second.reason} (${prefix}_${second.suffix})`);
            }
            if (second?.suffix === "cpfcnpj" && secondValue === "" && named) {
              expected.push(`DOCUMENTO_INVALIDO · documento_invalido_no_legado (${prefix}_cpfcnpj)`);
            }
            if (marked && !named) {
              expected.push(`PROCURADOR_SEM_DADOS · procurador_sem_dados_no_legado (${nameColumn})`);
            }
            const holds = harness.holds.filter(({ reason }) => reason.includes(`(${prefix}_`));
            assert.deepEqual(holds.map(({ issueCode, reason }) => `${issueCode} · ${reason}`).sort(), expected.sort());
            for (const hold of holds) {
              assert.equal(hold.sourceTable, table);
              assert.equal(hold.sourceKeyRef, legacyIssueKeyRef(sourceSystem, table, "1"));
              assert.equal(hold.severity, "review");
              assert.equal(result.byOrganization.EMP1?.byReason[hold.issueCode], 1);
            }
            assert.equal(harness.roles.some(({ role }) => role === "ATTORNEY"), marked && named);
            for (const [column, value] of Object.entries(values)) {
              assert.equal(harness.archives[0]!.payload[column], value);
            }
            assert.equal(harness.archives[0]!.payload[nameColumn], source[nameColumn]);
            assert.equal(harness.checkpoints.length, 1);
            assert.deepEqual(result.reconciliation, { rowsRead: 1, accounted: 1, closed: true });
          });
        }
      }
    }
  }
});

test("T-R7 conta corrente aguarda a decisao P-D3 e aparece no relatorio", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
  const base = fixture.rows.conta_corrente![0]!;
  const harness = recordingHarness();
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy", importBatchId: "batch-t-r7", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { conta_corrente: [base, { ...base, cc_id: "r7-2" }, { ...base, cc_id: "r7-3" }] },
    target: harness.target,
  });
  assert.equal(result.awaitingOwnerDecision, 3);
  assert.equal(harness.holds.length, 0);
  assert.deepEqual(result.reconciliation, { rowsRead: 3, accounted: 3, closed: true });
});

test("T-R8 empresas da mesma tabela tem filial e espera proprias", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP9"] });
  const harness = recordingHarness();
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy", importBatchId: "batch-t-r8", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: {
      veiculos: ["EMP1", "EMP9"].map((code) => fixture.rows.veiculos!.find((row) => row.ve_empresa === code)!),
      patio_split: fixture.rows.patio_split,
    },
    target: harness.target,
  });
  assert.equal(harness.archives.filter((record) => record.branchId === "branch-1").length, 2);
  assert.equal(harness.archives.filter((record) => record.branchId === null).length, 2);
  assert.equal(harness.holds.filter((hold) => hold.issueCode === "ORPHAN_PARENT").length, 2);
  assert.equal(harness.parties.filter((party) => party.organizationCode === "EMP9").length, 0);
  assert.equal(result.byOrganization.EMP9?.byReason.ORPHAN_PARENT, 2);
});

test("T-R9 reconciliacao.md tem a secao do M08", () => {
  const document = readFileSync(new URL("../docs/migracao-legado/reconciliacao.md", import.meta.url), "utf8");
  assert.match(document, /## M08 — pessoas \(B-LEG-M08-08\)/);
  for (const destination of ["estrutura", "histórico", "trabalho", "espera", "awaitingOwnerDecision"]) assert.match(document, new RegExp(destination));
});

test("T-R6 dono e condutor da mesma linha sao duas pessoas", async () => {
  const maps = new Map<string, string>();
  const roleParties = new Map<string, string>();
  let partySequence = 0;
  const composite = (sourceTable: string, sourceKey: string, targetModel: string) =>
    `${sourceTable}\u0000${sourceKey}\u0000${targetModel}`;
  const tx: M08ProjectionTargetTx = {
    async resolveMap(sourceTable, sourceKey, targetModel) {
      return maps.get(composite(sourceTable, sourceKey, targetModel)) ?? null;
    },
    async putMap(input) {
      maps.set(composite(input.sourceTable, input.sourceKey, input.targetModel), input.targetId);
    },
    async archive() {},
    async hold() {},
    async recordCounterHold() {},
    async resolveProcessId() { return "process-1"; },
    async ensureParty() {
      partySequence += 1;
      return { id: `party-${partySequence}`, created: true };
    },
    async ensurePartyDocument() { return { id: "document", created: true }; },
    async ensurePartyContact() { return { id: "contact", created: true }; },
    async ensurePartyKind() { return { id: "kind", created: true }; },
    async ensureProcessPartyRole(input) {
      roleParties.set(input.role, input.partyId);
      return { id: `role-${input.role}`, created: true };
    },
    async checkpoint() {},
  };
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) { return work(tx); },
  };
  const vehicle = syntheticRow("veiculos");
  Object.assign(vehicle, {
    ve_id: "1",
    ve_empresa: "EMP1",
    ve_data_entrada: "2024-03-10",
    ve_data_saida: "",
    ve_prop_nome: "Pessoa Proprietaria Sintetica",
    ve_prop_cpfcnpj: "52998224725",
    ve_pagador_nome: "",
    ve_condutor_nome: "Pessoa Condutora Sintetica",
    ve_condutor_cpf: "11144477735",
    ve_tem_procurador: "N",
    ve_proc_nome: "",
  });
  const input = {
    sourceSystem: "patio_legacy",
    importBatchId: "batch-t-r6",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { veiculos: [vehicle] },
    target,
  } as const;

  await applyLegacyM08People(input);
  assert.equal(new Set(roleParties.values()).size, 2, `papeis por pessoa: ${JSON.stringify([...roleParties])}`);
  await applyLegacyM08People(input);
  assert.equal(partySequence, 2, "a segunda rodada deve reutilizar os dois mapas por papel");
});
