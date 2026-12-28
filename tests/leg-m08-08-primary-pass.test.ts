import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  applyLegacyM08People,
  type ApplyLegacyM08PeopleInput,
  type M08ProjectionTargetTx,
} from "../src/modules/legacy-import/importers/m08.import.js";

import { compileLegacyM08ArchivePlan } from "../src/modules/legacy-import/importers/m08.js";

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  });

const fiche = {
  ...Object.fromEntries(compileLegacyM08ArchivePlan("veiculos").map(({ column }) => [column, null])),
  ve_id: "42",
  ve_empresa: "EMP1",
  ve_data_entrada: "2024-03-10",
  ve_prop_nome: "Pessoa Sintetica",
  ve_prop_cpfcnpj: "52998224725",
  ve_prop_email: "pessoa@example.test",
};

function fixture() {
  const maps = new Map<string, string>();
  const archivedKeys = new Set<string>();
  const records = new Set<string>();
  const processLookups: string[] = [];
  const roleWrites: Array<Parameters<M08ProjectionTargetTx["ensureProcessPartyRole"]>[0]> = [];
  const checkpoints: Array<Parameters<M08ProjectionTargetTx["checkpoint"]>[0]> = [];

  function ensure(id: string) {
    const created = !records.has(id);
    records.add(id);
    return { id, created };
  }

  const tx: M08ProjectionTargetTx = {
    async resolveMap(table, key, model) { return maps.get(JSON.stringify([table, key, model])) ?? null; },
    async putMap({ sourceTable, sourceKey, targetModel, targetId }) {
      maps.set(JSON.stringify([sourceTable, sourceKey, targetModel]), targetId);
    },
    async archive({ sourceTable, sourceKey }) { archivedKeys.add(sourceTable + ":" + sourceKey); },
    async hold() {},
    async recordCounterHold() {},
    async resolveProcessId(key) {
      processLookups.push(key);
      return key === fiche.ve_id ? "process-42" : null;
    },
    async ensureParty() { return ensure("party-1"); },
    async ensurePartyDocument({ partyId, type, value }) { return ensure(JSON.stringify([partyId, type, value])); },
    async ensurePartyContact({ partyId, kind, normalizedKey }) { return ensure(JSON.stringify([partyId, kind, normalizedKey])); },
    async ensurePartyKind({ partyId, kind }) { return ensure(JSON.stringify([partyId, kind])); },
    async ensureProcessPartyRole(input) {
      roleWrites.push(input);
      return ensure(JSON.stringify([input.processId, input.partyId, input.role]));
    },
    async checkpoint(input) { checkpoints.push(input); },
  };

  const input: ApplyLegacyM08PeopleInput = {
    sourceSystem: "patio_legacy",
    importBatchId: "batch-primary-pass",
    inventory,
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { veiculos: [fiche] },
    target: {
      async resolveBranchId(id) { return id; },
      async resolveYardId() { return null; },
      async resolveAuthorityUnitId() { return null; },
      async runTable(_table, _context, work) { return work(tx); },
    },
  };

  return { input, tx, maps, archivedKeys, processLookups, roleWrites, checkpoints };
}

test("CA-41/CA-49: primeira passada e replay cadastram sem consultar nem vincular processo", async () => {
  const { input, tx, maps, archivedKeys, processLookups, roleWrites, checkpoints } = fixture();
  const primaryPass = { ...input, mode: "primary-pass" } as const;

  const first = await applyLegacyM08People(primaryPass);
  assert.deepEqual(processLookups, [], "primeira passada chamou resolveProcessId");
  assert.deepEqual(roleWrites, [], "primeira passada chamou ensureProcessPartyRole");
  assert.equal(first.roles, 0);
  assert.equal(first.partiesCreated, 1);
  assert.equal(first.partiesReused, 0);
  assert.equal(first.documents, 1);
  assert.equal(first.contacts, 1);
  assert.equal(first.archived, 1);
  assert.deepEqual(first.reconciliation, { rowsRead: 1, accounted: 1, closed: true });
  assert.deepEqual([...archivedKeys], ["veiculos:42"]);
  assert.equal(await tx.resolveMap("veiculos.CPF", fiche.ve_prop_cpfcnpj, "Party"), "party-1");
  assert.equal(maps.size, 2);

  const replay = await applyLegacyM08People(primaryPass);
  assert.deepEqual(processLookups, [], "replay chamou resolveProcessId");
  assert.deepEqual(roleWrites, [], "replay chamou ensureProcessPartyRole");
  assert.equal(replay.roles, 0);
  assert.equal(replay.partiesCreated, 0);
  assert.equal(replay.partiesReused, 1);
  assert.equal(replay.documents, 0);
  assert.equal(replay.contacts, 0);
  assert.equal(replay.archived, 1);
  assert.deepEqual(replay.reconciliation, first.reconciliation);
  assert.deepEqual([...archivedKeys], ["veiculos:42"]);
  assert.equal(maps.size, 2);

  const checkpoint = { table: "veiculos", rowsRead: 1, rowsWritten: 1, rowsHeld: 0, rowsSkippedStructureOnly: 0 };
  assert.deepEqual(checkpoints, [checkpoint, checkpoint]);
});

test("CA-49: modo padrão continua vinculando pelo veículo e retrato da ficha", async () => {
  const { input, processLookups, roleWrites } = fixture();

  const result = await applyLegacyM08People(input);

  assert.equal(result.roles, 1);
  assert.deepEqual(processLookups, [fiche.ve_id]);
  assert.equal(roleWrites.length, 1);
  const link = roleWrites[0]!;
  assert.equal(link.processId, "process-42");
  assert.equal(link.partyId, "party-1");
  assert.equal(link.role, "OWNER");
  assert.equal(link.snapshot.displayName, fiche.ve_prop_nome);
  assert.equal(link.snapshot.documentKey, fiche.ve_prop_cpfcnpj);
});
