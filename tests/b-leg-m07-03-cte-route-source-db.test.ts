import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import {
  confirmCteTransportRoute,
  resolveCteTransportRouteForUse,
} from "../src/modules/fiscal/cte-transport-route.js";
import { PrismaCteTransportRouteRepository } from "../src/modules/fiscal/cte-transport-route.repository.js";

test("T-CV-db preserva o retrato anterior, autor e instante e resolve somente a versão vigente", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("Reverter a fixture do ensaio");
  try {
    await assert.rejects(client.$transaction(async (tx) => {
      const { id: tenantId } = await tx.tenant.create({
        data: { name: "Confirmação fiscal", slug: `cte-route-${randomUUID()}` },
      });
      await setTenantRlsContext(tx, tenantId);
      const { id: confirmedByUserId } = await tx.user.create({
        data: { tenant_id: tenantId, name: "Operador fiscal", email: `${tenantId}@test.invalid` },
      });
      const profile = await tx.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil fiscal", scope: "PUBLIC_AGREEMENT" },
      });
      const yard = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio fiscal", address: "Endereço de teste" },
      });
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority,
          removal_origin_city, removal_destination_city)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'TST1A23', 'ACTIVE_CUSTODY', now(), 'Órgão de teste',
          'Recife', 'Recife')
        RETURNING id
      `;
      const repository = new PrismaCteTransportRouteRepository(tx);
      const input = {
        tenantId,
        processId: process.id,
        confirmedByUserId,
        confirmedAt: new Date("2026-12-28T09:00:00Z"),
        origin: { city: "Bom Jesus", uf: "PI", ibge: "2201908" },
        destination: { city: "Bom Jesus", uf: "RS", ibge: "4302502" },
      };
      await assert.rejects(resolveCteTransportRouteForUse(repository, {
        tenantId, processId: process.id, confirmationVersion: "1",
      }), { reason: "cte_route_confirmation_required" });
      const first = await confirmCteTransportRoute(repository, input);
      const correction = {
        ...input,
        // A ordem de confirmação vem da versão, inclusive quando o relógio do ato repete o instante.
        destination: { ...input.origin, city: "BOM JESUS" },
      };
      const second = await confirmCteTransportRoute(repository, correction);
      assert.equal(first.route.confirmationVersion, "1");
      assert.equal(first.documentType, "CTE");
      assert.equal(second.route.confirmationVersion, "2");
      assert.equal(second.documentType, "NFSE");

      const stored = await tx.fiscalCteTransportConfirmation.findMany({
        where: { tenant_id: tenantId, process_id: process.id },
        orderBy: { version: "asc" },
      });
      assert.deepEqual(stored.map((row) => ({
        tenantId: row.tenant_id,
        processId: row.process_id,
        version: row.version,
        confirmedByUserId: row.confirmed_by_user_id,
        confirmedAt: row.confirmed_at,
        origin: { city: row.origin_city, uf: row.origin_uf, ibge: row.origin_ibge },
        destination: { city: row.destination_city, uf: row.destination_uf, ibge: row.destination_ibge },
      })), [{ ...input, version: 1 }, { ...correction, version: 2 }]);
      await assert.rejects(resolveCteTransportRouteForUse(repository, first.route), {
        reason: "cte_route_confirmation_mismatch",
      });
      assert.deepEqual(await resolveCteTransportRouteForUse(repository, second.route), second);
      throw rollback;
    }, { isolationLevel: "ReadCommitted" }), (error) => error === rollback);
  } finally {
    await client.$disconnect();
  }
});
