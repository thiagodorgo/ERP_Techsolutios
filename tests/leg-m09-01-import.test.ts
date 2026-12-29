import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { applyLegacyM09Foundation, type M09ProjectionTarget } from "../src/modules/legacy-import/importers/m09.import.js";
import type { LegacyHistoricalRecordInput } from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

// B-LEG-M09-01 — executor da fundação contra alvo em memória: replay idempotente, órfã na espera,
// original sempre no acervo (nunca descartar), posição do motorista só com conta resolvida por id.

const branchId = randomUUID();

function readInventory() {
  const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split("\n");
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
  resolvedCallYardHolds = new Set<string>();
  units = new Map<string, { id: string; name: string }>();
  vehicles = new Map<string, { id: string; plate: string; authorizedUntil: Date | null; branchId: string | null }>();
  drivers = new Map<string, { id: string; userId: string | null; branchId: string | null }>();
  credentials = new Map<string, { id: string; status: string; passwordHash: string }>();
  workOrders = new Map<string, { id: string; code: string; yardId: string | null }>();
  dispatchEvents = new Map<string, { id: string; workOrderId: string }>();
  veiculoFieldsApplied: string[] = [];
  cities = new Map<string, string>([["city-1", "Cidade Sintetica"]]);

  seedMap(sourceTable: string, sourceKey: string, targetModel: string, targetId: string) {
    this.maps.set(`${sourceTable}|${sourceKey}|${targetModel}`, targetId);
  }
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
  async resolveCallYardHold(sourceKeyRef: string): Promise<void> {
    const issue = this.issues.get(`atendimento|${sourceKeyRef}|ORPHAN_PARENT`);
    if (issue?.reason === "Chamado sem pátio resolvido.") this.resolvedCallYardHolds.add(sourceKeyRef);
  }
  resolveSupplierId(sourceKey: string): Promise<string | null> {
    return this.resolveMap("auto_socorro", sourceKey, "Supplier");
  }
  resolveYardId(sourceKey: string): Promise<string | null> {
    return this.resolveMap("patios", sourceKey, "Yard");
  }
  yardActives = new Map<string, boolean>();
  resolveYardActive(yardId: string): Promise<boolean> {
    return Promise.resolve(this.yardActives.get(yardId) ?? false);
  }
  resolveBranchId(code: string): Promise<string | null> {
    return Promise.resolve(code === "8" ? branchId : null);
  }
  resolveCityName(sourceKey: string): Promise<string | null> {
    const id = this.maps.get(`cidades|${sourceKey}|GeographicCode`);
    return Promise.resolve(id ? this.cities.get(id) ?? null : null);
  }
  async resolveAuthorityUnit(sourceTable: string, sourceKey: string): Promise<{ id: string; name: string } | null> {
    const id = await this.resolveMap(sourceTable, sourceKey, "AuthorityUnit");
    return id ? this.units.get(id) ?? null : null;
  }
  async ensureAuthorityUnit(input: { sourceTable: string; sourceKey: string; name: string; defaultYardId: string | null }): Promise<{ id: string }> {
    const existing = await this.resolveMap(input.sourceTable, input.sourceKey, "AuthorityUnit");
    if (existing) return { id: existing };
    const id = `unit-${input.sourceTable}-${input.sourceKey}`;
    if (input.defaultYardId) this.unitYards.set(id, { id: input.defaultYardId, active: true });
    this.units.set(id, { id, name: input.name });
    return { id };
  }
  async ensureProviderVehicle(input: { sourceKey: string; plate: string; branchId: string | null }): Promise<{ id: string }> {
    const existing = await this.resolveMap("reboques", input.sourceKey, "ProviderVehicle");
    if (existing) {
      const vehicle = this.vehicles.get(existing);
      if (vehicle) vehicle.branchId = input.branchId;
      return { id: existing };
    }
    const id = `vehicle-${input.sourceKey}`;
    this.vehicles.set(id, { id, plate: input.plate, authorizedUntil: null, branchId: input.branchId });
    return { id };
  }
  findProviderVehicleIdsByPlate(plate: string): Promise<readonly string[]> {
    return Promise.resolve([...this.vehicles.values()].filter((vehicle) => vehicle.plate === plate).map((vehicle) => vehicle.id));
  }
  setProviderVehicleAuthorization(providerVehicleId: string, authorizedUntil: Date | null): Promise<void> {
    const vehicle = this.vehicles.get(providerVehicleId);
    if (vehicle) vehicle.authorizedUntil = authorizedUntil;
    return Promise.resolve();
  }
  async listProviderVehiclesAuthorizedBy(sourceKey: string) {
    const id = await this.resolveMap("veiculos_autorizados", sourceKey, "ProviderVehicle");
    const targetModels = [...this.maps].filter(([mapKey, targetId]) => targetId === id && mapKey.startsWith(`veiculos_autorizados|${sourceKey}|`)).map(([mapKey]) => mapKey.split("|")[2]!);
    return id ? [{ providerVehicleId: id, authorizedUntil: this.vehicles.get(id)?.authorizedUntil ?? null, targetModels }] : [];
  }
  resolveMotoristaUserId(sourceKey: string): Promise<string | null> {
    return Promise.resolve(this.driverUserLinks.get(sourceKey) ?? null);
  }
  resolveTowDriverYard(userId: string | null): Promise<string | null> {
    // B-CADASTROS-COMPLETOS (F7): o pátio é de lotação, não depende da conta de usuário (o vínculo é opcional).
    // A conta ausente (E6) não impede o guincheiro de nascer — só o despacho é que fica sem FieldDispatchEvent.
    return Promise.resolve("yard-4");
  }
  confirmTowDriverYard(_yardId: string): Promise<boolean> {
    return Promise.resolve(true);
  }
  resolveTowDriverName(_sourceKey: string): Promise<string | null> {
    return Promise.resolve("Motorista Sintético");
  }
  driverUserLinks = new Map<string, string>();
  async ensureTowDriver(input: { sourceKey: string; userId: string | null; branchId: string | null }): Promise<{ id: string }> {
    const existing = await this.resolveMap("motoristas", input.sourceKey, "TowDriver");
    if (existing) {
      const driver = this.drivers.get(existing);
      if (driver) driver.branchId = input.branchId;
      return { id: existing };
    }
    const id = `driver-${input.sourceKey}`;
    this.drivers.set(id, { id, userId: input.userId, branchId: input.branchId });
    return { id };
  }
  async ensureAuthorityCredential(input: { sourceKey: string; status: "SUSPENDED" | "REVOKED"; passwordHash: string }): Promise<{ id: string }> {
    const existing = await this.resolveMap("autoridades", input.sourceKey, "AuthorityCredential");
    if (existing) return { id: existing };
    const id = `credential-${input.sourceKey}`;
    this.credentials.set(id, { id, status: input.status, passwordHash: input.passwordHash });
    return { id };
  }
  unitYards = new Map<string, { id: string; active: boolean }>();
  resolveUnitYard(unitId: string): Promise<{ id: string; active: boolean } | null> {
    return Promise.resolve(this.unitYards.get(unitId) ?? null);
  }
  async ensureRemovalCall(input: Parameters<M09ProjectionTarget["ensureRemovalCall"]>[0]) {
    const existing = await this.resolveMap("atendimento", input.call.sourceKey, "WorkOrder");
    if (existing) {
      const eventId = await this.resolveMap("atendimento", input.call.sourceKey, "FieldDispatchEvent");
      return { workOrderId: existing, dispatchEventId: eventId, yardId: this.workOrders.get(existing)?.yardId ?? null };
    }
    const workOrderId = `wo-at-${input.call.sourceKey}`;
    this.workOrders.set(workOrderId, { id: workOrderId, code: input.call.code, yardId: input.yardId });
    let dispatchEventId: string | null = null;
    const hasPosition = Object.values(input.call.driverPosition).some((value) => value !== null);
    if (input.driverUserId && hasPosition) {
      dispatchEventId = `ev-at-${input.call.sourceKey}`;
      this.dispatchEvents.set(dispatchEventId, { id: dispatchEventId, workOrderId });
    }
    return { workOrderId, dispatchEventId, yardId: input.yardId };
  }
  resolveVeiculoWorkOrderId(sourceKey: string): Promise<string | null> {
    return this.resolveMap("veiculos", sourceKey, "WorkOrder");
  }
  applyVeiculoCallFields(workOrderId: string): Promise<void> {
    this.veiculoFieldsApplied.push(workOrderId);
    return Promise.resolve();
  }
}

function baseInput(target: MemoryTarget) {
  target.seedMap("auto_socorro", "26", "Supplier", "supplier-26");
  target.seedMap("patios", "4", "Yard", "yard-4");
  target.yardActives.set("yard-4", true);
  // B-ORGAO-NASCE-COM-PATIO: setor e delegacia não têm pátio no sistema antigo. Para o caminho feliz
  // (pipeline completa até o chamado), eles JÁ existem no mapa — pátio atribuído por pessoa numa carga
  // anterior — e o reimport NÃO apaga o pátio posto por pessoa (defaultYardId segue nulo).
  target.units.set("unit-setores-6", { id: "unit-setores-6", name: "Setor Sintetico" });
  target.seedMap("setores", "6", "AuthorityUnit", "unit-setores-6");
  target.unitYards.set("unit-setores-6", { id: "yard-4", active: true });
  target.units.set("unit-delegacias-7", { id: "unit-delegacias-7", name: "Delegacia Sintetica" });
  target.seedMap("delegacias", "7", "AuthorityUnit", "unit-delegacias-7");
  target.unitYards.set("unit-delegacias-7", { id: "yard-4", active: true });
  target.seedMap("cidades", "1", "GeographicCode", "city-1");
  target.seedMap("usuarios", "41", "User", "user-41");
  target.seedMap("veiculos", "1", "WorkOrder", "wo-veiculo-1");
  target.driverUserLinks.set("1", "user-41");
  target.driverUserLinks.set("2", "user-42");
  target.seedMap("usuarios", "42", "User", "user-42");
  return {
    sourceSystem: "patio_legacy",
    importBatchId: randomUUID(),
    inventory: readInventory(),
    authorityUnitRows: {
      sectorRows: [{ st_id: 6, st_descricao: "Setor Sintetico", st_apagado: "N" }],
      delegaciaRows: [{ de_id: 7, de_nome: "Delegacia Sintetica", de_setor: 6, de_apagado: "N" }],
      uopRows: [{ uop_id: 5, uop_nome: "UOP Sintetica", uop_delegacia: 7, uop_patio: 4, uop_apagado: "N" }],
    },
    reboqueRows: [
      { rb_id: 1, rb_empresa: 8, rb_placa: "ABC1234", rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N" },
      { rb_id: 2, rb_empresa: 8, rb_placa: "DEF5678", rb_tipo: "Lança", rb_auto_socorro: 26, rb_apagado: "N" },
    ],
    veiculoAutorizadoRows: [{ va_id: 1, va_empresa: 8, va_placa_reboque: "ABC1234", va_liberado_ate: "2026-02-01", va_apagado: "N" }],
    motoristaRows: [
      { mt_id: 1, mt_empresa: 8, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "ABC1234" },
      { mt_id: 2, mt_empresa: 8, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "" },
    ],
    autoridadeRows: [{ au_id: 8, au_empresa: 8, au_descricao: "Agente Sintetico", au_registro: "12345", au_cart_funcional: "CF-1", au_orgao: 0, au_delegacia: 7, au_uop: 5, au_setor: 6, au_cidade: 1, au_uf: "SP", au_apagado: "N", au_liberado: "S", au_lanca_foto: "N", au_trv: null }],
    atendimentoRows: [{ at_id: 1, at_empresa: 8, at_data: "2026-01-15", at_hora: "10:30", at_aberto: "S", at_em_atendimento: "S", at_chegou: "N", at_status: "Em Aberto", at_tipo_ocorrencia: "Acidente", at_endereco: "Rua Sintetica, 100", at_autoridade: 8, at_motorista: 1, at_km_ate_entrega: 12, at_autoridade_latitude: "-23.5", at_autoridade_longitude: "-46.6", at_cidade: 1, at_motorista_latitude: "-23.6", at_motorista_longitude: "-46.7", at_motorista_latitude_atual: null, at_motorista_longitude_atual: null, at_km_ate_chegada: 3, at_setor: 6, at_delegacia: 7, at_uop: 5, at_veic_tipo: 1, at_usuario_visualizou: null, at_km_ate_chegada_atual: null, at_tempo_ate_chegada_atual: null, at_data_chegada: null, at_hora_chegada: null, at_data_entrega: null, at_hora_entrega: null, at_tipo_guincho: null, at_hora_visualizacao: null, at_veic_placa: null, at_veic_marca: null, at_veic_modelo: null, at_veic_obs: null, at_patio: null, at_quant_veic: null }],
    veiculoRows: [{ ve_id: 1, ve_motivo_chamado: "Remocao administrativa", ve_cid_origem: "Cidade A", ve_cid_destino: "Cidade B", ve_uf_origem: "SP", ve_uf_destino: "PR" }],
    atendimentoSeguradoraRows: [{ at_id: 1, at_data: "2026-01-15", at_hora: "09:00", at_usuario: 41, at_ocorrencia_tipo: "Pane", at_cliente: 1, at_empresa: 8, at_endereco: "Rua Sintetica", at_uf: "SP", at_cep: "01000000", at_ponto_referencia: null, at_ocorrencia_latitude: null, at_ocorrencia_longitude: null, at_status: "Em Aberto", at_prestador: 26, at_valor_prestador: null, at_apagado: "N", at_nf: null, at_nf_prestador: null, at_end_num: null, at_bairro: null, at_cidade: null }],
    departamentoRows: [{ dt_id: 7, dt_empresa: 8, dt_descricao: "Administrativo", dt_apagado: "N" }],
    userRows: [{ us_id: 41, us_motorista: 1 }],
    sourceOrganizationMap: { "8": branchId },
    target,
  };
}

test("E1 caminho feliz: contadores fecham e nada vai à espera", async () => {
  const target = new MemoryTarget();
  const result = await applyLegacyM09Foundation(baseInput(target));
  assert.deepEqual(result, {
    archived: 8,
    held: 0,
    callsHeldWithoutYard: 0,
    units: 3,
    providerVehicles: 2,
    authorizations: 1,
    towDrivers: 2,
    credentials: 1,
    removalCalls: 1,
    veiculoFields: 1,
    seguradoraArchived: 1,
  });
  assert.equal(target.archived.size, 8);
  assert.equal(target.issues.size, 0);
  assert.equal(target.workOrders.size, 1);
  assert.equal(target.dispatchEvents.size, 1);
  assert.equal(target.credentials.values().next().value?.status, "SUSPENDED");
  assert.deepEqual([...target.vehicles.values()].map((vehicle) => vehicle.branchId), [branchId, branchId]);
  assert.deepEqual([...target.drivers.values()].map((driver) => driver.branchId), [branchId, branchId]);
  assert.equal(target.vehicles.get("vehicle-1")?.authorizedUntil?.toISOString(), "2026-02-01T00:00:00.000Z");
  assert.deepEqual(target.veiculoFieldsApplied, ["wo-veiculo-1"]);
});

test("E2 replay: repetir o mesmo lote não duplica acervo, mapa nem alvo vivo", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  const first = await applyLegacyM09Foundation(input);
  const second = await applyLegacyM09Foundation(input);
  assert.deepEqual(second, first);
  assert.equal(target.archived.size, 8);
  assert.equal(target.units.size, 3);
  assert.equal(target.vehicles.size, 2);
  assert.equal(target.drivers.size, 2);
  assert.equal(target.credentials.size, 1);
  assert.equal(target.workOrders.size, 1);
  assert.equal(target.dispatchEvents.size, 1);
});

test("E3 órfã: prestador não resolvido manda reboque e motorista à espera, mas o original fica no acervo", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  target.maps.delete("auto_socorro|26|Supplier");
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.providerVehicles, 0);
  assert.equal(result.towDrivers, 0);
  assert.ok(result.held >= 4);
  assert.equal(target.archived.size, 8, "nunca descartar: as 8 linhas seguem no acervo");
  assert.ok([...target.issues.values()].some((issue) => issue.sourceTable === "reboques" && issue.issueCode === "ORPHAN_PARENT"));
});

test("E4 órfã: autoridade sem unidade resolvida fica em espera; chamado sem autoridade também", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.authorityUnitRows = undefined;
  // O caminho feliz pré-existe setor/delegacia no mapa; aqui a autoridade NÃO tem unidade resolvida.
  target.maps.delete("setores|6|AuthorityUnit");
  target.maps.delete("delegacias|7|AuthorityUnit");
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.credentials, 0);
  assert.equal(result.removalCalls, 0);
  assert.ok([...target.issues.values()].some((issue) => issue.sourceTable === "autoridades" && issue.issueCode === "ORPHAN_PARENT"));
  assert.ok([...target.issues.values()].some((issue) => issue.sourceTable === "atendimento" && issue.issueCode === "ORPHAN_PARENT"));
  assert.equal(target.archived.size, 8);
});

test("E5 placa ambígua: dois reboques com a mesma placa normalizada mandam a autorização à espera", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.reboqueRows = [
    { rb_id: 1, rb_empresa: 8, rb_placa: "ABC1234", rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N" },
    { rb_id: 2, rb_empresa: 8, rb_placa: "ABC1234", rb_tipo: "Lança", rb_auto_socorro: 26, rb_apagado: "N" },
  ];
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.authorizations, 0);
  assert.ok([...target.issues.values()].some((issue) => issue.sourceTable === "veiculos_autorizados" && issue.reason.includes("Mais de um reboque")));
});

test("E6 sem conta de motorista: chamado nasce sem despacho e a posição permanece no acervo", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.userRows = [];
  target.driverUserLinks.clear();
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.removalCalls, 1);
  assert.equal(target.dispatchEvents.size, 0);
  const archived = target.archived.get("atendimento|1");
  assert.equal(archived?.payload.at_motorista_latitude, "-23.6");
});

test("E7 empresa sem de-para: pendência e acervo com filial nula; nada é escrito com filial alheia", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.sourceOrganizationMap = {};
  const result = await applyLegacyM09Foundation(input);
  assert.ok(result.held > 0);
  assert.equal(result.providerVehicles, 0);
  assert.equal(result.removalCalls, 0);
  for (const record of target.archived.values()) {
    assert.equal(record.branchId, null);
  }
});

test("E8 veiculos sem WorkOrder do processo (M01) vai à espera, nunca some", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  target.maps.delete("veiculos|1|WorkOrder");
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.veiculoFields, 0);
  assert.ok([...target.issues.values()].some((issue) => issue.sourceTable === "veiculos" && issue.issueCode === "ORPHAN_PARENT"));
});

test("M09 não altera OS nem cria pendência para veículo excluído no legado", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  const live = { ...input.veiculoRows[0]!, ve_apagado: "N" };
  target.seedMap("veiculos", "3", "WorkOrder", "wo-de-carga-anterior");

  const result = await applyLegacyM09Foundation({
    ...input,
    veiculoRows: [
      live,
      { ...live, ve_id: 2, ve_apagado: " s " },
      { ...live, ve_id: 3, ve_apagado: "S" },
      { ...live, ve_id: 4 },
    ],
  });

  assert.equal(result.veiculoFields, 1);
  assert.deepEqual(target.veiculoFieldsApplied, ["wo-veiculo-1"]);
  assert.deepEqual([...target.issues.values()].map(({ sourceTable, sourceKeyRef, issueCode }) => ({ sourceTable, sourceKeyRef, issueCode })), [
    { sourceTable: "veiculos", sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, "veiculos", "4"), issueCode: "ORPHAN_PARENT" },
  ]);
});

test("E9 reboque sem de-para cria exatamente a espera específica e não projeta", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.sourceOrganizationMap = {};
  input.authorityUnitRows = undefined;
  input.veiculoAutorizadoRows = [];
  input.motoristaRows = [];
  input.autoridadeRows = [];
  input.atendimentoRows = [];
  input.veiculoRows = [];
  input.atendimentoSeguradoraRows = [];
  input.departamentoRows = [];
  input.reboqueRows = [input.reboqueRows[0]!];

  const result = await applyLegacyM09Foundation(input);

  assert.equal(result.held, 1);
  assert.equal(result.providerVehicles, 0);
  assert.equal(target.vehicles.size, 0);
  assert.equal(target.archived.get("reboques|1")?.branchId, null);
  assert.deepEqual(
    [...target.issues.values()].map((issue) => ({
      sourceTable: issue.sourceTable,
      sourceKeyRef: issue.sourceKeyRef,
      issueCode: issue.issueCode,
      reason: issue.reason,
    })),
    [{
      sourceTable: "reboques",
      sourceKeyRef: legacyIssueKeyRef("patio_legacy", "reboques", "1"),
      issueCode: "ORPHAN_PARENT",
      reason: "Empresa antiga sem de-para aprovado: 8.",
    }],
  );
});

test("E10 motorista sem de-para cria exatamente a espera específica e não projeta", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.sourceOrganizationMap = {};
  input.authorityUnitRows = undefined;
  input.reboqueRows = [];
  input.veiculoAutorizadoRows = [];
  input.autoridadeRows = [];
  input.atendimentoRows = [];
  input.veiculoRows = [];
  input.atendimentoSeguradoraRows = [];
  input.departamentoRows = [];
  input.motoristaRows = [input.motoristaRows[1]!];

  const result = await applyLegacyM09Foundation(input);

  assert.equal(result.held, 1);
  assert.equal(result.towDrivers, 0);
  assert.equal(target.drivers.size, 0);
  assert.equal(target.archived.get("motoristas|2")?.branchId, null);
  assert.deepEqual(
    [...target.issues.values()].map((issue) => ({
      sourceTable: issue.sourceTable,
      sourceKeyRef: issue.sourceKeyRef,
      issueCode: issue.issueCode,
      reason: issue.reason,
    })),
    [{
      sourceTable: "motoristas",
      sourceKeyRef: legacyIssueKeyRef("patio_legacy", "motoristas", "2"),
      issueCode: "ORPHAN_PARENT",
      reason: "Empresa antiga sem de-para aprovado: 8.",
    }],
  );
});

test("E11 filial do de-para fora da organização cria espera específica e não projeta", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  const foreignBranchId = randomUUID();
  input.sourceOrganizationMap = { "9": foreignBranchId };
  input.authorityUnitRows = undefined;
  input.veiculoAutorizadoRows = [];
  input.motoristaRows = [];
  input.autoridadeRows = [];
  input.atendimentoRows = [];
  input.veiculoRows = [];
  input.atendimentoSeguradoraRows = [];
  input.departamentoRows = [];
  input.reboqueRows = [{ ...input.reboqueRows[0]!, rb_empresa: 9 }];

  const result = await applyLegacyM09Foundation(input);

  assert.equal(result.held, 1);
  assert.equal(result.providerVehicles, 0);
  assert.equal(target.vehicles.size, 0);
  assert.equal(target.archived.get("reboques|1")?.branchId, foreignBranchId);
  assert.deepEqual(
    [...target.issues.values()].map((issue) => ({ issueCode: issue.issueCode, reason: issue.reason })),
    [{ issueCode: "ORPHAN_PARENT", reason: "Filial do de-para não pertence à organização: 9." }],
  );
});

// B-ORGAO-NASCE-COM-PATIO — sem pátio (setor/delegacia), não resolvido ou inativo: a unidade vai à
// conferência e NÃO nasce; credencial de unidade sem pátio ativo também fica em espera.
test("E12 unidade sem pátio no sistema antigo (ou pátio inativo) não nasce; credencial sem unidade nascida idem", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  // setor e delegacia SÃO naturais da carga (não pré-existentes): sem pátio no legado → hold.
  target.unitYards.delete("unit-setores-6");
  target.unitYards.delete("unit-delegacias-7");
  target.maps.delete("setores|6|AuthorityUnit");
  target.maps.delete("delegacias|7|AuthorityUnit");
  input.autoridadeRows = [];
  input.atendimentoRows = [];

  const result = await applyLegacyM09Foundation(input);

  assert.equal(result.units, 0, "nenhuma unidade nasce sem pátio ativo");
  const issues = [...target.issues.values()].filter((issue) => issue.sourceTable === "setores" || issue.sourceTable === "delegacias" || issue.sourceTable === "uop");
  assert.ok(issues.some((issue) => issue.sourceTable === "setores" && issue.reason === "Unidade sem pátio no sistema antigo."));
  assert.ok(issues.some((issue) => issue.sourceTable === "delegacias" && issue.reason === "Unidade pai não resolvida por id."));
  assert.ok(issues.some((issue) => issue.sourceTable === "uop" && issue.reason === "Unidade pai não resolvida por id."));
});

test("E13 pátio resolvido mas INATIVO manda a UOP à conferência; pátio ativo deixa a UOP nascer", async () => {
  // Setor/delegacia pré-existentes (pátio atribuído por pessoa) resolvem a cadeia; só a yard da UOP varia.
  const target = new MemoryTarget();
  const input = baseInput(target);
  target.yardActives.set("yard-4", false); // inativo
  input.autoridadeRows = [];
  input.atendimentoRows = [];

  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.units, 2, "setor e delegacia seguem no mapa; só a UOP não nasce");
  assert.ok([...target.issues.values()].some((issue) => issue.sourceTable === "uop" && issue.reason === "Pátio padrão inativo."));

  // pátio ativo de novo → a UOP nasce.
  const target2 = new MemoryTarget();
  const input2 = baseInput(target2);
  target2.yardActives.set("yard-4", true);
  input2.autoridadeRows = [];
  input2.atendimentoRows = [];
  const result2 = await applyLegacyM09Foundation(input2);
  assert.equal(result2.units, 3);
});

test("M09 preserva o pátio ativo corrigido em UOP quando o legado ainda indica o anterior", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  target.seedMap("uop", "5", "AuthorityUnit", "uop-existente");
  target.units.set("uop-existente", { id: "uop-existente", name: "UOP Sintetica" });
  target.unitYards.set("uop-existente", { id: "yard-atual", active: true });
  target.yardActives.set("yard-atual", true);

  await applyLegacyM09Foundation(input);
  assert.deepEqual(target.unitYards.get("uop-existente"), { id: "yard-atual", active: true });

  target.yardActives.set("yard-4", false);
  const replay = await applyLegacyM09Foundation(input);
  assert.equal(replay.units, 3);
  assert.ok(![...target.issues.values()].some((issue) => issue.sourceTable === "uop"));
});

test("E14 credencial de unidade SEM pátio ativo fica em espera; com pátio ativo nasce (SUSPENDED)", async () => {
  // A autoridade resolve à delegacia pré-existente; só o vínculo de pátio da unidade muda.
  const target = new MemoryTarget();
  const input = baseInput(target);
  target.unitYards.delete("unit-delegacias-7"); // unidade sem pátio ativo (resolveUnitYard → null)
  input.atendimentoRows = [];

  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.credentials, 0, "credencial de unidade sem pátio ativo não nasce");
  assert.ok([...target.issues.values()].some((issue) => issue.sourceTable === "autoridades" && issue.reason === "Unidade da autoridade sem pátio ativo."));

  // com pátio ativo de novo, a credencial nasce SUSPENDED (sem rastro de uso).
  const target2 = new MemoryTarget();
  const input2 = baseInput(target2);
  input2.atendimentoRows = [];
  const result2 = await applyLegacyM09Foundation(input2);
  assert.equal(result2.credentials, 1);
  assert.equal(target2.credentials.values().next().value?.status, "SUSPENDED");
});
test("contador distingue duas esperas por pátio de uma por motorista", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  const row = input.atendimentoRows[0]!;
  input.atendimentoRows = [
    { ...row, at_id: 101, at_autoridade: 0 },
    { ...row, at_id: 102, at_autoridade: 0 },
    { ...row, at_id: 103, at_autoridade: 0, at_motorista: 999 },
  ];
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.held, 3);
  assert.equal(result.callsHeldWithoutYard, 2);
});

test("pátio inativo retém aberta, arquiva encerrada e preserva OS mapeada", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.autoridadeRows = [];
  target.seedMap("autoridades", "8", "AuthorityCredential", "credential-8");
  target.seedMap("autoridades", "8", "AuthorityUnit", "unit-delegacias-7");
  target.unitYards.set("unit-delegacias-7", { id: "yard-4", active: false });
  target.seedMap("atendimento", "203", "WorkOrder", "existing-203");
  const row = input.atendimentoRows[0]!;
  input.atendimentoRows = [
    { ...row, at_id: 201 },
    { ...row, at_id: 202, at_aberto: "N", at_em_atendimento: "N" },
    { ...row, at_id: 203 },
  ];
  const result = await applyLegacyM09Foundation(input);
  assert.equal(result.held, 1);
  assert.equal(result.callsHeldWithoutYard, 1);
  assert.equal(result.removalCalls, 1);
  assert.ok(target.archived.has("atendimento|202"));
  assert.equal(await target.resolveMap("atendimento", "202", "WorkOrder"), null);
  assert.equal(await target.resolveMap("atendimento", "203", "WorkOrder"), "existing-203");
});

test("M09 encerra a pendência de pátio ao criar a OS na recarga", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  input.autoridadeRows = [];
  target.seedMap("autoridades", "8", "AuthorityCredential", "credential-8");
  target.seedMap("autoridades", "8", "AuthorityUnit", "unit-delegacias-7");
  const original = input.atendimentoRows[0]!;
  const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, "atendimento", String(original.at_id));
  const otherKeyRef = legacyIssueKeyRef(input.sourceSystem, "atendimento", "27");
  target.unitYards.set("unit-delegacias-7", { id: "yard-4", active: false });
  target.yardActives.set("yard-4", false);
  await target.hold({ sourceTable: "atendimento", sourceKeyRef: otherKeyRef, issueCode: "ORPHAN_PARENT", severity: "blocking", reason: "Chamado sem pátio resolvido." });

  const first = await applyLegacyM09Foundation(input);
  assert.equal(first.callsHeldWithoutYard, 1);
  assert.equal(await target.resolveMap("atendimento", String(original.at_id), "WorkOrder"), null);
  assert.equal(target.resolvedCallYardHolds.size, 0);

  target.unitYards.set("unit-delegacias-7", { id: "yard-4", active: true });
  target.yardActives.set("yard-4", true);
  const second = await applyLegacyM09Foundation(input);
  assert.equal(second.removalCalls, 1);
  assert.deepEqual([...target.resolvedCallYardHolds], [sourceKeyRef]);
  assert.ok(target.archived.has(`atendimento|${original.at_id}`));
  const workOrderId = await target.resolveMap("atendimento", String(original.at_id), "WorkOrder");
  assert.ok(workOrderId);
  await applyLegacyM09Foundation(input);
  assert.equal(await target.resolveMap("atendimento", String(original.at_id), "WorkOrder"), workOrderId);
  assert.equal(target.workOrders.size, 1);
});

test("M09 deixa chamado antigo sem autoridade no acervo e na espera", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  const call = { ...input.atendimentoRows[0]!, at_autoridade: null };
  const result = await applyLegacyM09Foundation({ ...input, atendimentoRows: [call] });

  assert.equal(result.removalCalls, 0);
  assert.equal(result.callsHeldWithoutYard, 1);
  assert.equal(await target.resolveMap("atendimento", String(call.at_id), "WorkOrder"), null);
  assert.ok(target.archived.has(`atendimento|${call.at_id}`));
});

test("chamado encerrado em pátio ativo permanece somente no acervo no replay", async () => {
  const target = new MemoryTarget();
  const input = baseInput(target);
  const open = input.atendimentoRows[0]!;
  input.atendimentoRows = [open, { ...open, at_id: 202, at_aberto: "N", at_em_atendimento: "N", at_chegou: "C" }];

  for (const run of [await applyLegacyM09Foundation(input), await applyLegacyM09Foundation(input)]) {
    assert.equal(run.removalCalls, 1);
    assert.equal(run.held, 0);
  }
  assert.ok(target.archived.has("atendimento|202"));
  assert.equal(await target.resolveMap("atendimento", "202", "WorkOrder"), null);
  assert.equal(await target.resolveMap("atendimento", "202", "FieldDispatchEvent"), null);
  assert.ok(await target.resolveMap("atendimento", String(open.at_id), "WorkOrder"));
});

test("esperas por autoridade, motorista, data e filial não contam como falta de pátio", async () => {
  const cases = [
    { at_autoridade: 999 },
    { at_motorista: 999 },
    { at_data: "2026-02-31" },
    { at_empresa: 999 },
  ];
  for (const fields of cases) {
    const target = new MemoryTarget();
    const input = baseInput(target);
    input.atendimentoRows = [{ ...input.atendimentoRows[0]!, ...fields }];
    const result = await applyLegacyM09Foundation(input);
    assert.equal(result.held, fields.at_data ? 2 : 1, JSON.stringify(fields));
    assert.equal(result.callsHeldWithoutYard, 0, JSON.stringify(fields));
  }
});

for (const lockedYardActive of [true, false]) {
  test(`J3-23/CA-27 Prisma · importação com pátio ${lockedYardActive ? "confirmado" : "recusado"} na gravação`, async () => {
    const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
    const tenantId = randomUUID();
    const unitId = randomUUID();
    const yardId = randomUUID();
    const credentialId = randomUUID();
    let activeLink = false;
    let credentialWrites = 0;
    let issueWrites = 0;
    const tx = {
      $executeRaw: async () => 0,
      $queryRaw: async (_sql: TemplateStringsArray, ...params: unknown[]) => {
        assert.deepEqual(params, [tenantId, unitId]);
        return lockedYardActive ? [{ id: yardId }] : [];
      },
      historicalRecord: {
        findFirst: async () => null,
        upsert: async () => ({ id: randomUUID() }),
      },
      legacyRecordMap: {
        findFirst: async ({ where }: { where: { target_model: string } }) =>
          where.target_model === "AuthorityUnit" ? { target_id: unitId } : null,
        upsert: async () => ({}),
      },
      authorityUnit: {
        findFirst: async ({ select }: { select: { id?: boolean } }) =>
          select.id ? { id: unitId, name: "Unidade antiga" } : { default_yard: { id: yardId, active: true } },
      },
      authorityUnitYard: {
        upsert: async ({ create }: { create: { tenant_id: string; unit_id: string; yard_id: string } }) => {
          assert.deepEqual([create.tenant_id, create.unit_id, create.yard_id], [tenantId, unitId, yardId]);
          activeLink = true;
        },
      },
      authorityCredential: {
        create: async ({ data }: { data: { authority_unit_id: string } }) => {
          assert.equal(data.authority_unit_id, unitId);
          assert.equal(activeLink, true, "o vínculo precisa estar ativo quando a credencial é gravada");
          credentialWrites += 1;
          return { id: credentialId };
        },
      },
      legacyImportIssue: {
        upsert: async ({ create }: { create: { issue_code: string } }) => {
          assert.equal(create.issue_code, "ORPHAN_PARENT");
          issueWrites += 1;
        },
      },
    };
    const client = {
      $transaction: async (work: (executor: typeof tx) => Promise<unknown>) => work(tx),
    } as unknown as import("@prisma/client").PrismaClient;
    const result = await new PrismaLegacyImportRepository(client).projectM09Foundation(tenantId, {
      sourceSystem: "legado-j3-23",
      importBatchId: randomUUID(),
      inventory: readInventory(),
      autoridadeRows: [{
        au_id: 8, au_descricao: "Agente sintético", au_uop: 5, au_apagado: "N",
        au_empresa: null, au_registro: null, au_uf: null, au_delegacia: null, au_setor: null,
        au_cidade: null, au_orgao: null, au_liberado: "N", au_lanca_foto: "N", au_cart_funcional: null, au_trv: null,
      }],
    });

    assert.equal(result.archived, 1);
    assert.equal(result.credentials, lockedYardActive ? 1 : 0);
    assert.equal(credentialWrites, result.credentials);
    assert.equal(issueWrites, lockedYardActive ? 0 : 1);
    assert.equal(activeLink, lockedYardActive);
  });
}
