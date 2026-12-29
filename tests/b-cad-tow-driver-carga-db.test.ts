import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { applyLegacyM09Foundation, type LegacyAuthorizedProviderVehicle, type M09ProjectionTarget } from "../src/modules/legacy-import/importers/m09.import.js";
import type { LegacyHistoricalRecordInput } from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F7, T-12) — carga do guincheiro: o pátio de lotação vem do resolvedor
// único (resolveTowDriverYard) e, sem pátio, o motorista fica em espera — NUNCA nasce guincheiro
// sem pátio. Repetir a carga não apaga nem duplica o completado (idempotência pelo LegacyRecordMap).
// O full_name é passado adiante pelo executor (não mais descartado); no M09 a coluna de nome do
// motorista é do bloco M08 (motoristas.mt_descricao → Party), então o alvo em memória recebe null
// e o critério "nome" é cobrado nas rotas (T-11). Executor puro, determinístico, sem banco.
// -----------------------------------------------------------------------------------------------

function readInventory() {
  const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n");
  lines.shift();
  return lines.map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });
}

class MemoryTarget implements M09ProjectionTarget {
  maps = new Map<string, string>();
  archived = new Map<string, LegacyHistoricalRecordInput>();
  issues = new Map<string, LegacyImportIssueDraft>();
  drivers = new Map<string, { id: string; fullName: string | null; yardId: string | null }>();
  constructor(readonly yardForUser: string | null, readonly linkedName: string | null = "Motorista Ligado") {}

  resolveMap(sourceTable: string, sourceKey: string, targetModel: string): Promise<string | null> {
    return Promise.resolve(this.maps.get(`${sourceTable}|${sourceKey}|${targetModel}`) ?? null);
  }
  putMap(input: { sourceTable: string; sourceKey: string; targetModel: string; targetId: string }): Promise<void> {
    this.maps.set(`${input.sourceTable}|${input.sourceKey}|${input.targetModel}`, input.targetId);
    return Promise.resolve();
  }
  archive(record: LegacyHistoricalRecordInput): Promise<void> {
    this.archived.set(`${record.sourceTable}|${record.sourceKey}`, record);
    return Promise.resolve();
  }
  hold(issue: LegacyImportIssueDraft): Promise<void> {
    this.issues.set(`${issue.sourceTable}|${issue.sourceKeyRef}|${issue.issueCode}`, issue);
    return Promise.resolve();
  }
  resolveCallYardHold(): Promise<void> {
    return Promise.resolve();
  }
  resolveSupplierId(sourceKey: string): Promise<string | null> {
    return this.resolveMap("auto_socorro", sourceKey, "Supplier");
  }
  resolveYardId(sourceKey: string): Promise<string | null> {
    return this.resolveMap("patios", sourceKey, "Yard");
  }
  resolveBranchId(): Promise<string | null> {
    return Promise.resolve(null);
  }
  resolveCityName(): Promise<string | null> {
    return Promise.resolve(null);
  }
  resolveAuthorityUnit(): Promise<{ id: string; name: string } | null> {
    return Promise.resolve(null);
  }
  async ensureAuthorityUnit(): Promise<{ id: string }> {
    throw new Error("não usado nesta suíte");
  }
  async ensureProviderVehicle(): Promise<{ id: string }> {
    throw new Error("não usado nesta suíte");
  }
  findProviderVehicleIdsByPlate(): Promise<readonly string[]> {
    return Promise.resolve([]);
  }
  setProviderVehicleAuthorization(): Promise<void> {
    return Promise.resolve();
  }
  listProviderVehiclesAuthorizedBy(): Promise<readonly LegacyAuthorizedProviderVehicle[]> {
    return Promise.resolve([]);
  }
  resolveMotoristaUserId(): Promise<string | null> {
    return Promise.resolve(null);
  }
  resolveTowDriverYard(_userId: string | null): Promise<string | null> {
    return Promise.resolve(this.yardForUser);
  }
  // Pátio do de-para: só os que "existem na organização" deste alvo em memória.
  confirmTowDriverYard(yardId: string): Promise<boolean> {
    return Promise.resolve(yardId !== "yard-de-outra-organizacao");
  }
  resolveTowDriverName(): Promise<string | null> {
    return Promise.resolve(this.linkedName);
  }
  async ensureTowDriver(input: { sourceKey: string; fullName: string | null; yardId: string | null }): Promise<{ id: string }> {
    const existing = await this.resolveMap("motoristas", input.sourceKey, "TowDriver");
    if (existing) {
      return { id: existing }; // replay não apaga nem duplica: devolve o mesmo id e não toca nos campos.
    }
    const id = `driver-${input.sourceKey}`;
    this.drivers.set(id, { id, fullName: input.fullName, yardId: input.yardId });
    return { id };
  }
  async ensureAuthorityCredential(): Promise<{ id: string }> {
    throw new Error("não usado nesta suíte");
  }
  resolveUnitYard(): Promise<{ id: string; active: boolean } | null> {
    return Promise.resolve(null);
  }
  async ensureRemovalCall(): Promise<{ workOrderId: string; dispatchEventId: string | null }> {
    throw new Error("não usado nesta suíte");
  }
  resolveVeiculoWorkOrderId(): Promise<string | null> {
    return Promise.resolve(null);
  }
  applyVeiculoCallFields(): Promise<void> {
    return Promise.resolve();
  }
}

function inputFor(target: MemoryTarget) {
  target.maps.set("auto_socorro|26|Supplier", "supplier-26");
  return {
    sourceSystem: "patio_legacy",
    importBatchId: randomUUID(),
    inventory: readInventory(),
    reboqueRows: [],
    veiculoAutorizadoRows: [],
    // Motorista M09 real: só as 5 colunas do plano (o nome é do bloco M08).
    motoristaRows: [{ mt_id: 1, mt_empresa: "", mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "" }],
    autoridadeRows: [],
    atendimentoRows: [],
    veiculoRows: [],
    atendimentoSeguradoraRows: [],
    departamentoRows: [],
    userRows: [],
    sourceOrganizationMap: {},
    target,
  };
}

test("T-12a: com pátio único resolvido, o guincheiro nasce com o pátio e nada vai à espera", async () => {
  const target = new MemoryTarget("yard-single");
  const result = await applyLegacyM09Foundation(inputFor(target));
  assert.equal(result.towDrivers, 1);
  assert.equal(result.held, 0);
  const driver = [...target.drivers.values()][0]!;
  assert.equal(driver.yardId, "yard-single");
  assert.equal(driver.fullName, "Motorista Ligado", "o nome vem da pessoa ligada ao motorista");
});

test("T-12b: sem pátio resolvido → espera ORPHAN_PARENT e NENHUM guincheiro nasce", async () => {
  const target = new MemoryTarget(null);
  const result = await applyLegacyM09Foundation(inputFor(target));
  assert.equal(result.towDrivers, 0);
  assert.ok(result.held >= 1);
  assert.equal(target.drivers.size, 0);
  const issue = [...target.issues.values()].find((i) => i.sourceTable === "motoristas")!;
  assert.ok(issue);
  assert.equal(issue.issueCode, "ORPHAN_PARENT");
  assert.match(issue.reason, /Pátio do motorista não resolvido/);
});

test("T-12c: repetir a carga não apaga nem duplica — mesmo guincheiro, pátio preservado", async () => {
  const target = new MemoryTarget("yard-single");
  const input = inputFor(target);
  const first = await applyLegacyM09Foundation(input);
  const second = await applyLegacyM09Foundation(input);
  assert.equal(first.towDrivers, 1);
  assert.equal(second.towDrivers, 1);
  assert.equal(target.drivers.size, 1);
  const driver = [...target.drivers.values()][0]!;
  assert.equal(driver.yardId, "yard-single");
});

// B-CADASTROS-COMPLETOS (F7, desvio 2) — motorista da virada SEM conta de usuário resolve o pátio pelo
// de-para `towDriverYardMap`; sem usuário e sem de-para fica na espera com motivo legível.
test("T-12d: sem usuário, o pátio vem do de-para towDriverYardMap (mt_id → pátio)", async () => {
  const target = new MemoryTarget(null);
  const input = { ...inputFor(target), towDriverYardMap: { "1": "yard-de-para" } };
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.towDrivers, 1);
  assert.equal(result.held, 0);
  const driver = [...target.drivers.values()][0]!;
  assert.equal(driver.yardId, "yard-de-para");
});

test("T-12e: sem usuário e sem de-para → espera ORPHAN_PARENT com motivo citando o de-para", async () => {
  const target = new MemoryTarget(null);
  const result = await applyLegacyM09Foundation(inputFor(target));
  assert.equal(result.towDrivers, 0);
  assert.equal(target.drivers.size, 0);
  const issue = [...target.issues.values()].find((i) => i.sourceTable === "motoristas")!;
  assert.equal(issue.issueCode, "ORPHAN_PARENT");
  assert.match(issue.reason, /Pátio do motorista não resolvido/);
  assert.match(issue.reason, /de-para de pátio/);
});

test("T-12f: sem nome no legado e sem pessoa ligada → espera com motivo e nenhum guincheiro sem nome", async () => {
  const target = new MemoryTarget("yard-single", null);
  const result = await applyLegacyM09Foundation(inputFor(target));
  assert.equal(result.towDrivers, 0);
  assert.equal(target.drivers.size, 0);
  const issue = [...target.issues.values()].find((i) => i.sourceTable === "motoristas")!;
  assert.equal(issue.issueCode, "ORPHAN_PARENT");
  assert.match(issue.reason, /Nome do motorista não informado/);
});

test("T-12g: de-para com pátio que não é da organização → a linha espera e a carga segue", async () => {
  const target = new MemoryTarget(null);
  const input = { ...inputFor(target), towDriverYardMap: { "1": "yard-de-outra-organizacao" } };
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.towDrivers, 0);
  assert.equal(target.drivers.size, 0);
  const issue = [...target.issues.values()].find((i) => i.sourceTable === "motoristas")!;
  assert.match(issue.reason, /não existe nesta organização/);
});
