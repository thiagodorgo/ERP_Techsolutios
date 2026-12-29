import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { confirmCteTransportRoute, resolveCteTransportRouteForUse } from "../src/modules/fiscal/cte-transport-route.js";
import { PrismaCteTransportRouteRepository } from "../src/modules/fiscal/cte-transport-route.repository.js";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import type { ScopedNfseIssue } from "../src/modules/fiscal/fiscal-nfse-issue.js";

test("T-X7-RES-db: a prévia e a emissão leem o último trajeto sem criar documento nem consumir DPS", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("Reverter a fixture com confirmações imutáveis");
  try {
    await assert.rejects(client.$transaction(async (tx) => {
      const { id: tenantId } = await tx.tenant.create({
        data: { name: "Reserva fiscal", slug: `common-reservation-${randomUUID()}` },
      });
      await setTenantRlsContext(tx, tenantId);
      const { id: userId } = await tx.user.create({
        data: { tenant_id: tenantId, name: "Operador fiscal", email: `${tenantId}@test.invalid` },
      });
      const profile = await tx.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil fiscal", scope: "PUBLIC_AGREEMENT" },
      });
      const origin = { city: "Origem", uf: "SP", ibge: "3550308" };
      const yard = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio fiscal", address: "Rua 1", city_ibge_code: origin.ibge },
      });
      const [{ id: processId }] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
          status, entered_at, yard_id, removal_document_number, custody_seq_head, custody_hash_head)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Placa adulterada',
          'RELEASED', now(), ${yard.id}::uuid, 'RM-' || substr(${tenantId}::text, 1, 8), 0, NULL)
        RETURNING id
      `;
      const [{ id: chargeId }] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency, settled_at)
        VALUES (${tenantId}::uuid, ${processId}::uuid, 'ADDITIONAL', 'Transporte', 1, 150, 150, 'BRL', now())
        RETURNING id
      `;
      const classification = await tx.fiscalServiceClassification.create({
        data: {
          tenant_id: tenantId, service_code: "06.04", description: "Transporte", is_cte: true,
          all_branches: true, status: "ACTIVE", effective_from: new Date("2020-01-01"),
          created_by: userId, updated_by: userId, approved_by: userId, approved_at: new Date(),
        },
      });
      await tx.fiscalChargeServiceLink.create({
        data: { tenant_id: tenantId, yard_id: yard.id, kind: "ADDITIONAL", classification_id: classification.id },
      });

      // O repositório usa a transação real do ensaio, inclusive para o contexto RLS e a trava do processo.
      const repository = new PrismaFiscalDocumentRepository({
        $transaction: (work: (client: Prisma.TransactionClient) => Promise<unknown>) => work(tx),
      } as PrismaClient);
      const input: ScopedNfseIssue = {
        actor: { tenantId, userId, roles: ["manager"], permissions: ["fiscal_documents:issue"] },
        processId, chargeId,
        attempt: { clientActionId: randomUUID(), recipientRole: "OWNER", reissue: false },
        async assertYard(id) { assert.equal(id, yard.id); },
        async findRecipient() { throw new Error("A decisão deve preceder a leitura do tomador."); },
        async resolveSettings() { throw new Error("A decisão deve preceder a configuração da DPS."); },
      };
      const assertEmpty = async () => {
        assert.equal(await tx.fiscalDocument.count({ where: { tenant_id: tenantId } }), 0);
        assert.equal(await tx.fiscalDpsSequence.count({ where: { tenant_id: tenantId } }), 0);
      };
      const refuse = async (reason: string) => {
        for (const write of [false, true]) {
          await assert.rejects(repository.executeIssue(input, write), { statusCode: 422, reason });
          await assertEmpty();
        }
      };
      const routes = new PrismaCteTransportRouteRepository(tx);
      const confirm = (destination: typeof origin) => confirmCteTransportRoute(routes, {
        tenantId, processId, confirmedByUserId: userId, confirmedAt: new Date(), origin, destination,
      });

      await refuse("cte_route_confirmation_required");
      const first = await confirm({ city: "Destino", uf: "RJ", ibge: "3304557" });
      await refuse("cte_document_not_supported");
      const latest = await confirm({ ...origin, city: "Outra grafia" });
      await assert.rejects(resolveCteTransportRouteForUse(routes, first.route), {
        statusCode: 422, reason: "cte_route_confirmation_mismatch",
      });
      await assertEmpty();
      assert.deepEqual(await resolveCteTransportRouteForUse(routes, latest.route), latest);
      await refuse("fiscal_charge_service_required");
      throw rollback;
    }, { isolationLevel: "ReadCommitted", timeout: 20_000 }), (error) => error === rollback);
  } finally {
    await client.$disconnect();
  }
});
