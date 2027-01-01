import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { PrismaImpoundChecklistLinkRepository } from "../src/modules/impound/impound.checklist-link-prisma.repository.js";

for (const offset of [25, 40_025]) test(`P-849: 40 mil resultados, página no offset ${offset}, sem exceder parâmetros Prisma`, async () => {
  const ids = Array.from({ length: 40_000 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const pageIds = ids.slice(offset, offset + 25);
  let pageQueries = 0;
  const client = {
    $queryRaw: async (sql: Prisma.Sql) => {
      pageQueries++;
      assert.match(sql.text, /ANY\(/);
      assert.match(sql.text, /ORDER BY created_at DESC, id ASC/);
      assert.match(sql.text, /LIMIT .* OFFSET /);
      assert.deepEqual(sql.values, ["tenant", ids, 25, offset]);
      return pageIds.map((id) => ({ id }));
    },
    impoundProcess: {
      findMany: async (query: { where: { AND: [unknown, { id: { in: string[] } }] }; skip?: number }) => {
        const selected = query.where.AND[1].id.in;
        assert.ok(selected.length <= 25, `Prisma recebeu ${selected.length} IDs; a página tem 25`);
        assert.deepEqual(selected, pageIds);
        assert.equal(query.skip, 0, "o offset já foi aplicado pelo banco");
        return selected.map((id: string) => ({ id, status: "ACTIVE_CUSTODY", vehicle_plate: null,
          entered_at: null, branch_id: null, uop_id: null, authority_unit_id: null,
          yard_id: null, profile_id: "profile", service_order_id: null, vehicle_type: null }));
      },
      count: async () => { throw new Error("o total já vem do conjunto filtrado"); },
    },
  };
  const repository = new PrismaImpoundChecklistLinkRepository(client as never);
  // Isola a paginação do conjunto já calculado pela consulta de situação existente.
  Object.assign(repository, { findYardProcessIdsByEntryInspectionStatus: async () => ids });
  const page = await repository.listYardProcesses("tenant", { limit: 25, offset, entryInspectionStatuses: ["completed"] });
  assert.equal(page.total, 40_000);
  assert.deepEqual(page.items.map((item) => item.id), pageIds);
  assert.equal(pageQueries, 1);
});

test("P-849: conjunto filtrado vazio devolve total zero sem consulta de paginação", async () => {
  const client = {
    $queryRaw: async () => { throw new Error("não há IDs para paginar"); },
    impoundProcess: { findMany: async () => [], count: async () => { throw new Error("total já conhecido"); } },
  };
  const repository = new PrismaImpoundChecklistLinkRepository(client as never);
  Object.assign(repository, { findYardProcessIdsByEntryInspectionStatus: async () => [] });
  assert.deepEqual(await repository.listYardProcesses("tenant", { limit: 25, offset: 0, entryInspectionStatuses: ["completed"] }), { items: [], total: 0 });
});
