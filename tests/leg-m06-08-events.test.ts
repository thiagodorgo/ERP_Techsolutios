import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { archiveLegacyM06 } from "../src/modules/legacy-import/importers/m06.import.js";

const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").split(/\r?\n/).map(line => line.split(";"))
  .filter(([t, , m]) => m === "M06" && ["leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos"].includes(t!))
  .map(([t, c]) => ({ itemId: `${t}.${c}`, description: "", usage: "" }));
const event = (id: string, date: string | null) => ({ ...Object.fromEntries(inventory.filter(x => x.itemId.startsWith("leilao_nome.")).map(x => [x.itemId.split(".")[1]!, null])), le_id: id, le_empresa: "1", le_nome: "Leilão", le_data: date, le_apagado: "N" });

test("M06 projeta evento válido uma vez e data vazia fica na espera", async () => {
  const events = new Map<string, unknown>();
  const issues: string[] = [];
  const input = { sourceSystem: "synthetic", importBatchId: "batch", actorUserId: "actor", inventory, sourceOrganizationMap: { "1": "branch" }, rows: { leilao_nome: [event("1", "2026-01-02"), event("2", null)] } };
  const target = {
    archive: async () => true,
    hold: async (issue: { issueCode: string }) => { issues.push(issue.issueCode); },
    hasMap: async () => false,
    projectEvent: async (draft: { sourceKey: string; status: string; branchId: string }) => { events.set(draft.sourceKey, draft); },
  };
  await archiveLegacyM06(input, target);
  await archiveLegacyM06(input, target);
  assert.equal(events.size, 1);
  assert.deepEqual(events.get("1"), { sourceKey: "1", name: "Leilão", auctionOn: new Date("2026-01-02T12:00:00.000Z"), branchId: "branch", status: "DRAFT" });
  assert.ok(issues.includes("AUC_EVENT_SEM_DATA"));
});


test("M06 arquiva marcas diferentes de N sem projetar evento", async () => {
  const archived: string[] = [];
  const projected: string[] = [];
  const rows = ["S", "", null].map((mark, index) => ({ ...event(String(index + 1), "2026-01-02"), le_apagado: mark }));
  const result = await archiveLegacyM06(
    { sourceSystem: "synthetic", importBatchId: "batch", inventory, sourceOrganizationMap: { "1": "branch" }, rows: { leilao_nome: rows } },
    { archive: async (record) => { archived.push(record.sourceKey); return true; }, hold: async () => {}, hasMap: async () => false, projectEvent: async (draft) => { projected.push(draft.sourceKey); } },
  );
  assert.deepEqual(archived, ["1", "2", "3"]);
  assert.equal(result.archived, 3);
  assert.deepEqual(projected, []);
});
