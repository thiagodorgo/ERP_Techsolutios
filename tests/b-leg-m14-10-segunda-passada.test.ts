import assert from "node:assert/strict";
import test from "node:test";

import type { M01StatusEntry } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { planM01Projection } from "../src/modules/legacy-import/importers/m01-projection.js";
import {
  applyLegacyM08ProcessLinks,
  planLegacyM08ProcessLinkFiches,
  type M08ProjectionTargetTx,
} from "../src/modules/legacy-import/importers/m08.import.js";
import { compileLegacyM08ArchivePlan } from "../src/modules/legacy-import/importers/m08.js";

const processStatus: M01StatusEntry = {
  code: "1", label: "Ativo", modeA: true, classWithExit: "trabalho", classWithoutExit: "trabalho",
  holdReason: null, physicalPresence: "presente", impoundStatus: "ACTIVE_CUSTODY", dependency: null,
};

const context = {
  actorTenantId: "tenant-1",
  statusMap: new Map([["1", processStatus]]),
  yardMap: new Map([["patio", "yard-1"], ["sem-perfil", "yard-2"]]),
  testYardKeys: new Set<string>(),
  branchMap: new Map([["EMP1", "branch-1"]]),
  profileByYardMap: new Map([["patio", "profile-1"]]),
  originAuthorityMap: new Map([["origem", "Órgão"]]),
  cutoverDate: "2026-12-01",
};

const archivedColumns = Object.fromEntries(
  compileLegacyM08ArchivePlan("veiculos_adicional").map(({ column }) => [column, null]),
);
const cpf = "52998224725";

function buyer(ficheKey: string, vehicleKey: string | null, name: string) {
  return {
    ...archivedColumns,
    vea_id: ficheKey, vea_id_veic: vehicleKey, vea_empresa: "EMP1",
    vea_comprador_nome: name, vea_comprador_cpfcnpj: cpf,
  };
}

function vehicle(sourceKey: string, fields: Record<string, unknown> = {}) {
  return {
    sourceKey, ve_empresa: "EMP1", ve_patio: "patio", ve_origem: "origem",
    ve_apagado: "N", ve_status: "1", ve_data_entrada: "2024-03-10", ve_hora_entrada: "14:30", ...fields,
  };
}

type RoleWrite = Parameters<M08ProjectionTargetTx["ensureProcessPartyRole"]>[0];

function fixture() {
  const writes: RoleWrite[] = [];
  const persisted = new Map<string, RoleWrite>();
  const unexpected: string[] = [];
  const mapReads: string[][] = [];
  const maps = new Map([
    ["veiculos_adicional:11#BUYER:Party", "party-1"],
    ["veiculos_adicional:12#BUYER:Party", "party-1"],
  ]);

  const target: M08ProjectionTargetTx = {
    async resolveMap(table, key, model) {
      mapReads.push([table, key, model]);
      return maps.get([table, key, model].join(":")) ?? null;
    },
    async ensureProcessPartyRole(write) {
      writes.push(write);
      const key = [write.processId, write.partyId, write.role].join(":");
      if (persisted.has(key)) return { id: key, created: false };
      persisted.set(key, write);
      return { id: key, created: true };
    },
    async archive() { unexpected.push("archive"); },
    async putMap() { unexpected.push("putMap"); },
    async hold() { unexpected.push("hold"); },
    async recordCounterHold() { unexpected.push("recordCounterHold"); },
    async resolveProcessId() { unexpected.push("resolveProcessId"); return null; },
    async ensureParty() { unexpected.push("ensureParty"); return { id: "party-1", created: false }; },
    async ensurePartyDocument() { unexpected.push("ensurePartyDocument"); return { id: "document", created: false }; },
    async ensurePartyContact() { unexpected.push("ensurePartyContact"); return { id: "contact", created: false }; },
    async ensurePartyKind() { unexpected.push("ensurePartyKind"); return { id: "kind", created: false }; },
    async checkpoint() { unexpected.push("checkpoint"); },
  };
  return { target, writes, persisted, unexpected, mapReads, maps };
}

function linkBuyers(
  rows: readonly ReturnType<typeof buyer>[],
  steps: ReturnType<typeof planM01Projection>,
  openIssues: ReadonlyMap<string, string>,
  processIds: ReadonlyMap<string, string>,
  target: M08ProjectionTargetTx,
) {
  const fiches = planLegacyM08ProcessLinkFiches("veiculos_adicional", rows, new Set());
  return applyLegacyM08ProcessLinks({ fiches, steps, openIssues, processIds, target });
}

test("CA-49: duas fichas da mesma pessoa ligam aos próprios veículos com retratos próprios e sem outras escritas", async () => {
  const { target, writes, persisted, unexpected, mapReads } = fixture();
  const rows = [buyer("11", "101", "Nome na primeira ficha"), buyer("12", "102", "Nome na segunda ficha")];
  const steps = planM01Projection(["101", "102", "11", "12"].map((key) => vehicle(key)), context);
  const processIds = new Map([["101", "process-101"], ["102", "process-102"], ["11", "process-11"], ["12", "process-12"]]);

  // Cada ficha pode chegar de uma fatia que já projetou seu mapa, ambas para a mesma pessoa.
  for (const row of rows) {
    const result = await linkBuyers([row], steps, new Map(), processIds, target);
    assert.equal(result.linked, 1, "total de vínculos da ficha");
    assert.deepEqual(result.countedByReason, {});
  }

  assert.deepEqual(writes.map(({ processId, partyId, role, snapshot, effectiveAt }) =>
    [processId, partyId, role, snapshot.displayName, snapshot.documentKey, effectiveAt.toISOString()]), [
    ["process-101", "party-1", "BUYER", "Nome na primeira ficha", cpf, "1970-01-01T00:00:00.000Z"],
    ["process-102", "party-1", "BUYER", "Nome na segunda ficha", cpf, "1970-01-01T00:00:00.000Z"],
  ]);
  assert.deepEqual(mapReads, [
    ["veiculos_adicional", "11#BUYER", "Party"],
    ["veiculos_adicional", "12#BUYER", "Party"],
  ]);

  for (const row of rows) await linkBuyers([row], steps, new Map(), processIds, target);
  assert.deepEqual([...persisted.values()], writes.slice(0, 2));

  // Se a primeira passada agrupou as fichas, só o mapa primário está disponível.
  const grouped = fixture();
  grouped.maps.delete("veiculos_adicional:12#BUYER:Party");
  assert.equal((await linkBuyers(rows, steps, new Map(), processIds, grouped.target)).linked, 2);
  assert.deepEqual(grouped.writes, writes.slice(0, 2));
  assert.deepEqual(grouped.unexpected, []);

  assert.deepEqual(unexpected, []);
});

test("CA-42: segunda passada conta sem veículo, espera do M01, pendência do lote, excluído e inexistente", async () => {
  const { target, writes, unexpected } = fixture();
  const rows = [
    buyer("21", null, "Sem veículo"),
    buyer("22", "perfil", "Pátio sem perfil"),
    buyer("23", "origem", "Origem sem par"),
    buyer("24", "pendente", "Pendente no lote"),
    buyer("25", "excluido", "Veículo excluído"),
    buyer("26", "inexistente", "Veículo inexistente"),
  ];
  const steps = planM01Projection([
    vehicle("perfil", { ve_patio: "sem-perfil" }), vehicle("origem", { ve_origem: "sem-par" }),
    vehicle("pendente"), vehicle("excluido", { ve_apagado: "S" }),
  ], context);
  const openIssues = new Map([["pendente", "motivo_da_pendencia_do_lote"]]);

  assert.deepEqual(await linkBuyers(rows, steps, openIssues, new Map(), target), {
    linked: 0,
    countedByReason: {
      sem_veiculo: 1, perfil_nao_mapeado: 1, origem_nao_mapeada: 1,
      motivo_da_pendencia_do_lote: 1, excluido: 1, veiculo_inexistente: 1,
    },
  });
  assert.deepEqual(writes, []);
  assert.deepEqual(unexpected, []);
});

test("CA-42: processo esperado sem ID nem pendência do próprio veículo interrompe a fatia", async () => {
  const { target, writes, unexpected } = fixture();
  const rows = [buyer("11", "101", "Com processo"), buyer("12", "102", "Sem processo")];
  const steps = planM01Projection([vehicle("101"), vehicle("102")], context);
  const openIssues = new Map([["101", "pendencia_de_outro_veiculo"]]);
  const processIds = new Map([["101", "process-101"]]);

  await assert.rejects(linkBuyers(rows, steps, openIssues, processIds, target), {
    message: "legacy_m08_process_missing",
  });
  assert.deepEqual(writes, []);
  assert.deepEqual(unexpected, []);
});

test("CA-49: documentos usam sua coluna de veículo e fichas sem coluna entram apenas na contagem", async () => {
  const { target, writes, maps, unexpected } = fixture();
  maps.set("veiculos:101#OWNER:Party", "party-1");
  maps.set("veiculos_documentos:31#RECIPIENT:Party", "party-1");
  const fiches = [
    ...planLegacyM08ProcessLinkFiches("veiculos", [
      { ve_id: "101", ve_prop_nome: "Dono da ficha de entrada", ve_prop_cpfcnpj: cpf, ve_data_entrada: "2024-03-10" },
    ], new Set()),
    ...planLegacyM08ProcessLinkFiches("veiculos_documentos", [
      { vd_id: "31", vd_id_veiculo: "103", vd_lib_nome: "Recebedor no documento", vd_lib_cpfcnpj: cpf, vd_data: "2024-03-11" },
    ], new Set()),
    ...planLegacyM08ProcessLinkFiches("veiculos_apresentar", [
      { ve_id: "101", ve_prop_nome: "Dono na apresentação", ve_prop_cpfcnpj: cpf },
    ], new Set()),
    ...planLegacyM08ProcessLinkFiches("veiculos_autorizados", [
      { va_id: "103", va_prop_nome: "Transportador na autorização", va_prop_cpfcnpj: cpf },
    ], new Set()),
  ];
  const steps = planM01Projection(["101", "103", "31"].map((key) => vehicle(key)), context);
  const processIds = new Map([["101", "process-101"], ["103", "process-103"], ["31", "process-31"]]);

  assert.deepEqual(await applyLegacyM08ProcessLinks({ fiches, steps, openIssues: new Map(), processIds, target }), {
    linked: 2, countedByReason: { sem_veiculo: 2 },
  });
  assert.deepEqual(writes.map(({ processId, partyId, role, snapshot }) =>
    [processId, partyId, role, snapshot.displayName, snapshot.documentKey]), [
    ["process-101", "party-1", "OWNER", "Dono da ficha de entrada", cpf],
    ["process-103", "party-1", "RECIPIENT", "Recebedor no documento", cpf],
  ]);
  assert.deepEqual(unexpected, []);
});
