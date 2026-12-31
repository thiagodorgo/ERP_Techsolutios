// B-GRV-CARGA-EXCLUIDOS (F2, T-05) — nenhuma marca de exclusão do antigo sem dono e sem prova.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { mapLegacyDocumentType } from "../src/modules/document-types/legacy-document-type-map.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  isLegacyRowDeleted,
  LEGACY_DELETION_MARKS,
  type LegacyDeletionMark,
} from "../src/modules/legacy-import/contracts/legacy-deletion-marks.js";
import { compileM01StatusMap, decideM01VehicleRow, M01_STATUS_CSV_HEADER, parseM01Delimited } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { planLegacyBranches } from "../src/modules/legacy-import/importers/branches.js";
import { planLegacyDepartmentTeams } from "../src/modules/legacy-import/importers/departments.js";
import { planLegacyGeography } from "../src/modules/legacy-import/importers/geographic.js";
import { archiveLegacyM06 } from "../src/modules/legacy-import/importers/m06.import.js";
import { archiveLegacyM04 } from "../src/modules/legacy-import/importers/m04.import.js";
import { archiveLegacyM05, type M05ArchiveTarget } from "../src/modules/legacy-import/importers/m05.import.js";
import { composeM03Archive, composeM03CatalogWork, composeM03TariffWork, type M03ArchiveSource } from "../src/modules/legacy-import/importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../src/modules/legacy-import/importers/m03.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import {
  planLegacyAuthorityCredentials,
  planLegacyAuthorityUnits,
  planLegacyProviderVehicleAuthorizations,
  planLegacyProviderVehicles,
  planLegacyTowDrivers,
} from "../src/modules/legacy-import/importers/m09.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LEGACY_USER_COLUMNS, reconcileLegacyUser, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import type { LegacyHistoricalRecordInput } from "../src/modules/legacy-import/legacy-import.types.js";
import { InMemoryNotificationEdictRepository } from "../src/modules/reports/notification-edict.repository.js";
import { mapLegacyVehicleType } from "../src/modules/vehicle-types/legacy-vehicle-type-map.js";

import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const USER_PROFILE_MAP = syntheticLegacyProfileMap([{ legacyProfileKey: "perfil-sintetico", categories: "CONS" }]);
const MARK_COLUMN = /_apagad?o$/i;
const IMPORTERS_DIR = "src/modules/legacy-import/importers";
/** Palavra igual ao nome da tabela, com outro sentido no arquivo: em M06 e M08, "historico" é o destino do registro. */
const HOMONYMS: Readonly<Record<string, readonly string[]>> = { historico: ["m06.import.ts", "m08.import.ts"] };
/** Leituras pontuais de sinais; não criam registros das tabelas lidas. F6 prova marcas e preço no teste próprio. */
const READ_FOR_SIGNALS: Readonly<Record<string, readonly string[]>> = {
  // m03.reconciliation.ts confere a conta com a mesma regra da carga (B-LEG-M04-08); não grava nem cria registro.
  contas: ["m01-projection.ts", "m03-conference-evidence.ts", "m03.reconciliation.ts"],
  // m04-vehicle-items.ts só classifica a linha para a conferência do M03; não grava nem cria registro.
  veiculos_itens: ["m01-projection.ts", "m03-conference-evidence.ts", "m04-vehicle-items.ts", "m06.import.ts"],
  itens_planilha: ["m03-conference-evidence.ts", "m04-vehicle-items.ts"],
  itens_planilha_setor: ["m03-conference-evidence.ts"],
};

/**
 * O acervo financeiro (M04) guarda estas tabelas num espaço privado, com a marca junto, e não cria registro vivo.
 * Outro importador que passe a ler uma delas continua derrubando a guarda.
 */
const M04_ARCHIVE: readonly string[] = ["auto_socorro", "bancos", "centro_custo", "contas", "historico", "origem_conta", "veiculos_custo"];
// m04-source-proof.ts comprova a linha e m04-registry-sheet.ts pede o que falta nela: servem só à carga do M04 e não gravam.
const M04_FILES: readonly string[] = ["m04.ts", "m04.import.ts", "m04-source-proof.ts", "m04-registry-sheet.ts"];
/**
 * O acervo do M03 (B-LEG-M03-11a) também só guarda: estas tabelas vão ao arquivo histórico, sem criar registro vivo.
 * Outro importador que passe a ler uma delas continua derrubando a guarda.
 */
const M03_ARCHIVE: readonly string[] = ["auto_socorro_planilha", "contas", "itens_planilha", "itens_planilha_setor", "patios_planilha", "veiculos_custo", "veiculos_itens"];
const M03_FILES: readonly string[] = ["m03.ts", "m03.import.ts"];

const schema = (): readonly string[] => readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => line.split(";")).filter(([, column]) => MARK_COLUMN.test(column!))
  .map(([table, column]) => `${table}.${column}`);
const importers = (): ReadonlyMap<string, string> => new Map(
  readdirSync(IMPORTERS_DIR).filter((name) => name.endsWith(".ts")).map((name) => [name, readFileSync(path.join(IMPORTERS_DIR, name), "utf8")]),
);
const keyOf = (mark: LegacyDeletionMark): string => `${mark.table}.${mark.column}${mark.importer ? `@${mark.importer}` : ""}`;

function problems(marks: readonly LegacyDeletionMark[], columns: readonly string[], sources: ReadonlyMap<string, string>): string[] {
  const found: string[] = [];
  const classified = new Set(marks.map((mark) => `${mark.table}.${mark.column}`));
  for (const column of columns) if (!classified.has(column)) found.push(`sem_dono:${column}`);
  for (const column of classified) if (!columns.includes(column)) found.push(`fora_do_esquema:${column}`);
  if (new Set(marks.map(keyOf)).size !== marks.length) found.push("entrada_repetida");
  for (const mark of marks) {
    const live = mark.treatment === "fora_do_vivo" || mark.treatment === "inativo";
    if (live !== (mark.importer !== undefined)) found.push(`importador_ausente_ou_sobrando:${keyOf(mark)}`);
    if (mark.alive.length === 0 || mark.alive.includes("S")) found.push(`valores_vivos:${keyOf(mark)}`);
    const m04 = M04_ARCHIVE.includes(mark.table);
    const m03 = M03_ARCHIVE.includes(mark.table);
    if (mark.treatment !== "sem_importador" && !m04 && !m03) continue;
    const cited = new RegExp(String.raw`["'\`]${mark.table}["'\`]|\b${mark.table}\s*:|\b${mark.column}\b`);
    for (const [name, source] of sources) {
      const known = [...(HOMONYMS[mark.table] ?? []), ...(READ_FOR_SIGNALS[mark.table] ?? []), ...(m04 ? M04_FILES : []), ...(m03 ? M03_FILES : [])];
      if (!known.includes(name) && cited.test(source)) found.push(`importador_novo:${mark.table}:${name}`);
    }
  }
  return found;
}

/** Cada prova passa a marca pelo planejador de verdade e diz se o registro vivo nasceu ativo. */
const statusMap = compileM01StatusMap(parseM01Delimited(readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER));
const m08 = (table: string, column: string) => (mark: string | null) => !isLegacyRowDeleted(table, { [column]: mark });
const unit = (rows: Partial<Parameters<typeof planLegacyAuthorityUnits>[0]>) =>
  planLegacyAuthorityUnits({ sectorRows: [], delegaciaRows: [], uopRows: [], ...rows }).units;
const active = (items: readonly { readonly isActive: boolean }[]): boolean => {
  assert.equal(items.length, 1, "o registro existe, ativo ou não");
  return items[0]!.isActive;
};
const PROOFS: Readonly<Record<string, (mark: string | null) => boolean | Promise<boolean>>> = {
  "autoridades.au_apagado@m08": m08("autoridades", "au_apagado"),
  "autoridades.au_apagado@m09": (mark) => active(planLegacyAuthorityCredentials([{ au_id: "1", au_descricao: "Agente", au_apagado: mark }]).credentials),
  "cidades.cid_apagado@geographic": (mark) => geography({ cidades: [{ cid_id: "1", cid_nome: "Cidade", cid_uf: "XX", cid_cod: "", cid_apagado: mark }] }),
  "delegacias.de_apagado@m09": (mark) => active(unit({ delegaciaRows: [{ de_id: "1", de_nome: "Delegacia", de_setor: "1", de_apagado: mark }] })),
  "departamentos.dt_apagado@departments": (mark) => active(planLegacyDepartmentTeams([{ dt_id: "1", dt_descricao: "Setor", dt_apagado: mark }]).teams),
  "itens_planilha.it_apagado@m03": (mark) => {
    const archive = composeM03Archive("synthetic", {
      inventory: readFileSync("docs/migracao-legado/inventario-esquema-m03.csv", "utf8").trim().split(/\r?\n/).slice(1)
        .map((line) => {
          const [table, column, description, usage] = line.split(";");
          return { itemId: table + "." + column, description, usage };
        }),
      manifest: Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [table, Number(table === "itens_planilha")])) as M03ArchiveSource["manifest"],
      rows: { itens_planilha: [{ it_id: "007", it_descricao: "Serviço", it_apagado: mark }] },
    }, new Map(), new Map(), {});
    assert.equal(archive.length, 1);
    return composeM03CatalogWork(archive).length === 1;
  },
  "itens_planilha_setor.its_apagado@m03": (mark) => {
    const inventory = readFileSync("docs/migracao-legado/inventario-esquema-m03.csv", "utf8").trim().split(/\r?\n/).slice(1)
      .map((line) => {
        const [table, column, description, usage] = line.split(";");
        return { itemId: table + "." + column, description, usage };
      });
    const row = Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith("itens_planilha_setor."))
      .map(({ itemId }) => [itemId.split(".")[1]!, null]));
    const archive = composeM03Archive("synthetic", {
      inventory,
      manifest: Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
        table, Number(table === "itens_planilha_setor"),
      ])) as M03ArchiveSource["manifest"],
      rows: { itens_planilha_setor: [{ ...row, its_id: "7", its_apagado: mark }] },
    }, new Map(), new Map(), {});
    assert.equal(archive.length, 1);
    return composeM03TariffWork(archive, [], {}).rows.length === 1;
  },
  "leilao_nome.le_apagado@m06": (mark) => auctionEvent(mark),
  "motoristas.mt_apagado@m08": m08("motoristas", "mt_apagado"),
  "motoristas.mt_apagado@m09": (mark) => active(planLegacyTowDrivers([{ mt_id: "1", mt_auto_socorro: "2", mt_apagado: mark }]).drivers),
  "patios.pa_apagado@m05": (mark) => payout(mark),
  "patios.pa_apagado@m08": m08("patios", "pa_apagado"),
  "pessoas.pe_apagado@m08": m08("pessoas", "pe_apagado"),
  "reboques.rb_apagado@m09": (mark) => active(planLegacyProviderVehicles([{ rb_id: "1", rb_placa: "ABC1234", rb_tipo: "Rampa", rb_auto_socorro: "2", rb_apagado: mark }]).vehicles),
  "setores.st_apagado@branches": (mark) => planLegacyBranches([{ st_id: "1", st_descricao: "Setor", st_empresa: "1", st_apagado: mark }], []).branches[0]!.status === "active",
  "setores.st_apagado@m09": (mark) => active(unit({ sectorRows: [{ st_id: "1", st_descricao: "Setor", st_apagado: mark }] })),
  "tipo_docto.dc_apagado@document-types": (mark) => mapLegacyDocumentType({ legacyId: 1, code: 1, description: "Pix", shortName: "PX", deleted: mark === "S" }).status === "matched",
  "tipo_veiculo.tv_apagado@vehicle-types": (mark) => mapLegacyVehicleType({ legacyId: 1, description: "Motocicleta", deleted: mark === "S" }).status === "matched",
  "uf_atendida.uf_apagado@geographic": (mark) => geography({ ufAtendida: [{ uf_id: "1", uf_sigla: "XX", uf_apagado: mark }] }),
  "uop.uop_apagado@branches": (mark) => planLegacyBranches([], [{ uop_id: "1", uop_nome: "Uop", uop_empresa: "1", uop_setor: "1", uop_patio: "1", uop_apagado: mark }]).branches[0]!.status === "active",
  "uop.uop_apagado@m09": (mark) => active(unit({ uopRows: [{ uop_id: "1", uop_nome: "Uop", uop_delegacia: "1", uop_apagado: mark }] })),
  "usuarios.us_apagado@users": (mark) => user(mark),
  "veiculos.ve_apagado@edital": (mark) => edict(mark),
  "veiculos.ve_apagado@m01": (mark) => decideM01VehicleRow(
    { sourceKey: "1", status: "5", deletionMark: mark, confirmed: "S", entryDate: "2026-03-10", yardKey: "P", companyKey: "E" },
    { actorTenantId: "t", statusMap, yardMap: new Map([["P", "p"]]), testYardKeys: new Set(), branchMap: new Map([["E", "e"]]), ceiling: "2026-11-18" },
  ).kind === "work",
  "veiculos.ve_apagado@m08": m08("veiculos", "ve_apagado"),
  "veiculos_apresentar.ve_apagado@m08": m08("veiculos_apresentar", "ve_apagado"),
  "veiculos_autorizados.va_apagado@m08": m08("veiculos_autorizados", "va_apagado"),
  "veiculos_autorizados.va_apagado@m09": (mark) => !planLegacyProviderVehicleAuthorizations([{ va_id: "1", va_placa_reboque: "ABC1234", va_empresa: "1", va_apagado: mark }]).authorizations[0]!.revoked,
  "veiculos_documentos.vd_apagado@m08": m08("veiculos_documentos", "vd_apagado"),
};

test("carga: toda marca de exclusao esta classificada e provada", async (t) => {
  const columns = schema();
  assert.equal(columns.length, 52);
  assert.deepEqual(problems(LEGACY_DELETION_MARKS, columns, importers()), []);

  await t.test("K-05: tabela nova no esquema e importador novo derrubam a guarda", () => {
    assert.deepEqual(problems(LEGACY_DELETION_MARKS, [...columns, "tabela_nova.tn_apagado"], importers()), ["sem_dono:tabela_nova.tn_apagado"]);
    for (const source of ['readTable("veiculos_itens")', "const rows = { veiculos_itens: [] };", "row.vei_valor && row.vei_apagado"]) {
      assert.deepEqual(problems(LEGACY_DELETION_MARKS, columns, new Map([["m99.import.ts", source]])), ["importador_novo:veiculos_itens:m99.import.ts"]);
    }
    assert.deepEqual(problems(LEGACY_DELETION_MARKS.slice(1), columns, new Map()), ["sem_dono:atendimento_seguradora.at_apagado"]);
  });

  await t.test("so_arquivo guarda a marca no arquivo histórico e sem_importador não", () => {
    for (const mark of LEGACY_DELETION_MARKS) {
      const fields = (LEGACY_ARCHIVE_PAYLOAD_SCHEMAS as Readonly<Record<string, { readonly payloadFields: readonly string[]; readonly structureFields: readonly string[] }>>)[mark.table];
      const archived = [...(fields?.payloadFields ?? []), ...(fields?.structureFields ?? [])].includes(mark.column);
      // `cidades` tem carregador próprio, que guarda a linha inteira fora deste catálogo.
      if (mark.treatment === "so_arquivo" && mark.table !== "cidades" && !M04_ARCHIVE.includes(mark.table)) assert.ok(archived, `${keyOf(mark)} guarda a marca no arquivo`);
      if (mark.treatment === "sem_importador") assert.equal(archived, false, `${mark.table} já tem arquivo: reclassifique`);
    }
  });

  await t.test("acervo financeiro: a linha excluída vai só ao arquivo privado, com a marca, e leitor novo derruba a guarda", async () => {
    const inventory = readFileSync("docs/migracao-legado/inventario-esquema-m04.csv", "utf8").trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
    const marks = LEGACY_DELETION_MARKS.filter((mark) => M04_ARCHIVE.includes(mark.table));
    assert.deepEqual(marks.map((mark) => mark.table).sort(), [...M04_ARCHIVE].sort());
    for (const mark of marks) {
      assert.equal(mark.treatment, "so_arquivo", mark.table);
      const saved: LegacyHistoricalRecordInput[] = [];
      await archiveLegacyM04(
        { sourceSystem: "patio_legacy", importBatchId: "lote", inventory, rows: { [mark.table]: [{ sourceKey: "1", row: { [mark.column]: "S" } }] } },
        { archive: async (record) => { saved.push(record); }, persistHold: async () => ({ issueId: "x", reused: false }) },
      );
      assert.deepEqual(saved.map((record) => [record.sourceTable, record.recordClass, (record.payload as Record<string, unknown>)[mark.column]]), [[`m04fin__${mark.table}`, "historical", "S"]], mark.table);
      assert.deepEqual(problems(LEGACY_DELETION_MARKS, columns, new Map([["m99.import.ts", `readTable("${mark.table}")`]])), [`importador_novo:${mark.table}:m99.import.ts`]);
    }
  });

  await t.test("prova por entrada: S nunca nasce ativo, o valor vivo nasce", async () => {
    const needed = LEGACY_DELETION_MARKS.filter((mark) => mark.importer !== undefined);
    assert.deepEqual(Object.keys(PROOFS).sort(), needed.map(keyOf).sort(), "uma prova por entrada, sem sobra");
    for (const mark of needed) {
      const proof = PROOFS[keyOf(mark)]!;
      for (const value of mark.alive) assert.equal(await proof(value), true, `${keyOf(mark)} com ${JSON.stringify(value)} é vivo`);
      assert.equal(await proof("S"), false, `${keyOf(mark)} com S não é vivo`);
    }
  });
});

function geography(rows: Partial<Parameters<typeof planLegacyGeography>[0]>): boolean {
  const projection = planLegacyGeography({
    sourceSystem: "patio_legacy", version: "v1", cidades: [], ufAtendida: [], cidadesIbge: [], unidFed: [], tabelaServicos: [], ...rows,
  });
  // Código fora do IBGE: a linha viva vira pendência do catálogo; a excluída não chega a ele.
  return projection.issues.length > 0;
}

function user(mark: string | null): boolean {
  const empty = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, ""])) as LegacyUserRow;
  const row: LegacyUserRow = {
    ...empty, us_id: "1", us_nome: "Pessoa Ficticia", us_email: "pessoa@example.invalid",
    us_status: "S", us_apagado: mark, us_nivel: "perfil-sintetico",
  };
  const cutoverAt = new Date("2026-11-18T03:00:00.000Z");
  return reconcileLegacyUser(row, {
    cutoverAt, businessTimeZone: "America/Sao_Paulo",
    activityEvidence: { occurredAt: new Date("2026-11-01T03:00:00.000Z"), sourceRef: "log:1", unambiguous: true },
    organizationMapping: { version: "v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, USER_PROFILE_MAP), operationalScopeResolved: true,
  }).status === "awaiting_invitation";
}

async function edict(mark: string | null): Promise<boolean> {
  const repository = new InMemoryNotificationEdictRepository();
  const dueAt = new Date("2026-11-10T12:00:00.000Z");
  repository.setHistorico("t", [{ drv: null, ownerName: null, plate: "ABC1234", chassis: null, brand: null, model: null, color: null, dueAt, deletionMark: mark }]);
  const { rows } = await repository.list({ tenantId: "t", kind: "COMPLEMENTARY_EDICT", from: new Date("2026-11-01T00:00:00.000Z"), toExclusive: new Date("2026-12-01T00:00:00.000Z") } as Parameters<InMemoryNotificationEdictRepository["list"]>[0]);
  return rows.length > 0;
}

async function auctionEvent(mark: string | null): Promise<boolean> {
  const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").trimEnd().split(/\r?\n/).slice(1)
    .map((line) => line.split(";")).filter(([table]) => ["leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos"].includes(table!))
    .map(([table, column]) => ({ itemId: `${table}.${column}`, description: "", usage: "" }));
  const row = Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith("leilao_nome.")).map(({ itemId }) => [itemId.slice("leilao_nome.".length), null]));
  let projected = 0;
  await archiveLegacyM06({
    sourceSystem: "patio_legacy", importBatchId: "lote", inventory, sourceOrganizationMap: { "1": "filial" },
    rows: { leilao_nome: [{ ...row, le_id: "1", le_empresa: "1", le_nome: "Leilão", le_data: "2026-01-02", le_apagado: mark }] },
  }, { archive: async () => true, hold: async () => undefined, hasMap: async () => true, projectEvent: async () => { projected += 1; } });
  return projected === 1;
}

async function payout(mark: string | null): Promise<boolean> {
  const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").trimEnd().split(/\r?\n/).slice(1)
    .map((line) => line.split(";")).filter(([table]) => (LEGACY_M05_TABLES as readonly string[]).includes(table!))
    .map(([table, column]) => ({ itemId: `${table}.${column}`, description: "acervo", usage: "ativo" }));
  const row = Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith("patios.")).map(({ itemId }) => [itemId.slice(7), ""]));
  const target = {
    async archive() {}, async hold() {}, async hasMap() { return true; }, async resolveYardId() { return "patio-1"; },
    async findActiveYardPayoutProfile() { return { id: "perfil", status: "ACTIVE", receiptMode: "CARD_MACHINE_MANUAL", shares: [] }; },
    async loadFiscalProfile() { return null; },
  } as unknown as M05ArchiveTarget;
  const result = await archiveLegacyM05({
    sourceSystem: "patio_legacy", importBatchId: "lote", inventory, rows: { patios: [{ ...row, pa_id: "1", pa_apagado: mark }] },
  } as Parameters<typeof archiveLegacyM05>[0], target);
  return result.payoutDecisions.length > 0;
}
