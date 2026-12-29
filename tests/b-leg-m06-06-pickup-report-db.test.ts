import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

const databaseUrl = process.env.DATABASE_URL;
const pickedUpAt = new Date("2026-07-15T15:00:00.000Z");

test("T-ADB01/02/03 — a consulta HTTP pagina os atos físicos do alcance e conta a mesma relação", {
  skip: databaseUrl ? false : "DATABASE_URL do PostgreSQL de teste é necessária.",
}, async () => {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
  const { AuctionPickupReportService } = await import("../src/modules/auction/auction-pickup-report.service.js");
  const { PrismaAuctionPickupReportRepository } = await import("../src/modules/auction/auction-pickup-report.repository.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  const admin = createPrismaClient(databaseUrl!);
  try {
    const role = await createEphemeralRole(admin, databaseUrl!);
    try {
      const org = await seedOrganization();
      await seedOrganization();
      const repository = new PrismaAuctionPickupReportRepository(role.client);
      const report = new AuctionPickupReportService(
        repository,
        new RlsUserAccessScopeRepository(role.client),
      );
      const app = express();
      app.use("/api/v1", createAuctionRouter(undefined, undefined, undefined, undefined, async () => report));
      const server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-pickups?source=current`;
        async function get(user: string, query = "") {
          const response = await fetch(base + query, {
            headers: {
              "x-tenant-id": org.tenantId,
              "x-user-id": user,
              "x-role": "legacy_yard_supervisor,finance",
              "x-permissions": "impound:read,screen:patios.auctions,reports:money:read",
            },
          });
          const body = await response.json();
          assert.equal(response.status, 200, JSON.stringify(body));
          return body.data;
        }

        const whole = await get(org.users.organization);
        assert.deepEqual(whole.items.map((item: { id: string }) => item.id), [org.b, org.a2, org.a1], "T-ADB01: só atos da organização da sessão");
        assert.equal(whole.total, 3);
        for (const key of ["yard", "branch", "authority"] as const) {
          const first = await get(org.users[key], "&limit=1");
          const second = await get(org.users[key], "&limit=1&offset=1");
          const afterEnd = await get(org.users[key], "&limit=1&offset=2");
          assert.deepEqual([first.total, second.total, afterEnd.total], [2, 2, 2], `T-ADB02: total do escopo ${key}`);
          assert.deepEqual([first.items[0].id, second.items[0].id, afterEnd.items], [org.a2, org.a1, []]);
        }
        const empty = await get(org.users.empty);
        assert.deepEqual([empty.total, empty.items], [0, []], "T-ADB02: ausência de concessões");
        const mixed = await get(org.users.mixed);
        assert.equal(mixed.total, 3);
        const pageWithTerms = await repository.list(org.tenantId, {
          organizationWide: true, yardIds: new Set(), branchIds: new Set(), authorityIds: new Set(), teamIds: new Set(),
        }, { source: "current", status: "all", sort: "released_at", order: "desc", limit: 20, offset: 0 }, {
          includeReleaseTerm: true, includeOwnerReference: true,
        });
        assert.deepEqual(pageWithTerms.items.map((row) => row.releaseTerm ?? null), [
          null, null, { documentId: org.releaseDocumentId, version: 1, issuedAt: pickedUpAt },
        ], "T-ADB03-LIBERACAO: mesmo ato, versão da retirada e não a reemissão");
        assert.deepEqual(pageWithTerms.items.map((row) => row.ownerPartyId), [null, null, org.ownerId],
          "T-A09: só o retrato vigente que coincide com o nome do processo é auditável");
        const act = whole.items[2];
        assert.deepEqual(
          [act.process_id, act.released_at, act.plate, act.lot_number, act.sold_amount, act.transport],
          [org.processId, pickedUpAt.toISOString(), "ABC1D23", "02", "3210.40", { modality: "TOWED" }],
          "T-ADB03: data, revenda e transporte da autorização vinculada ao ato",
        );
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    } finally {
      await role.drop();
    }
  } finally {
    await admin.$disconnect();
  }

  async function seedOrganization() {
    const key = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Retiradas de teste", slug: `retiradas-${key}` } });
    const tenantId = tenant.id;
    return withTenantRls(admin, tenantId, async (tx) => {
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial A", code: "A" } });
      const otherBranch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial B", code: "B" } });
      const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio A", address: "Rua A", timezone: "America/Sao_Paulo" } });
      const otherYard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: otherBranch.id, name: "Pátio B", address: "Rua B", timezone: "America/Sao_Paulo" } });
      async function profile(name: string) {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
          VALUES (${tenantId}::uuid, ${name}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb)
          RETURNING id`;
        return row.id;
      }
      const authorityId = await profile("Autoridade A");
      const otherAuthority = await profile("Autoridade B");
      const users = {
        organization: await user([{ scope_type: "ORGANIZATION" }]),
        yard: await user([{ scope_type: "YARD", yard_id: yard.id }]),
        branch: await user([{ scope_type: "BRANCH", branch_id: branch.id }]),
        authority: await user([{ scope_type: "AUTHORITY", jurisdiction_profile_id: authorityId }]),
        empty: await user([]),
        mixed: await user([{ scope_type: "YARD", yard_id: yard.id }, { scope_type: "AUTHORITY", jurisdiction_profile_id: otherAuthority }]),
      };
      const actor = users.organization;
      const party = await tx.party.create({ data: {
        tenant_id: tenantId, kind: "PERSON", display_name: "Pessoa sintética", document_type: "NONE",
        identity_confidence: "CONFIRMED", is_active: true,
      } });
      const a1 = await process(yard.id, authorityId, pickedUpAt, true);
      const a2 = await process(yard.id, authorityId, new Date("2026-07-16T15:00:00.000Z"));
      const b = await process(otherYard.id, otherAuthority, new Date("2026-07-17T15:00:00.000Z"));
      await process(yard.id, authorityId, null);
      const releaseDocumentId = randomUUID();
      const term = {
        tenant_id: tenantId, process_id: a1.id, document_id: releaseDocumentId,
        document_type: "AUCTION_RELEASE_TERM", title: "Termo de liberação",
        payload: { sourceAct: { kind: "AUCTION_PICKUP", id: a1.pickupId } }, issued_by: actor,
      };
      await tx.impoundProcessDocument.createMany({ data: [
        { ...term, version: 1, issued_at: pickedUpAt },
        { ...term, version: 2, issued_at: new Date("2026-07-20T15:00:00Z"), reason: "Correção posterior" },
        { ...term, document_id: randomUUID(), version: 1, issued_at: pickedUpAt,
          payload: { sourceAct: { kind: "AUCTION_PICKUP", id: randomUUID() } } },
      ] });
      return { tenantId, users, a1: a1.pickupId, a2: a2.pickupId, b: b.pickupId, processId: a1.id, releaseDocumentId, ownerId: party.id };

      async function user(scopes: Array<{ scope_type: string; yard_id?: string; branch_id?: string; jurisdiction_profile_id?: string }>) {
        const row = await tx.user.create({ data: { tenant_id: tenantId, name: "Consulta", email: `${randomUUID()}@example.invalid`, status: "active" } });
        for (const scope of scopes) {
          await tx.userAccessScope.create({ data: { ...scope, tenant_id: tenantId, user_id: row.id, created_by: row.id, updated_by: row.id } });
        }
        return row.id;
      }

      async function process(yardId: string, profileId: string, date: Date | null, revised = false) {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes
            (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, status, entered_at, owner_name)
          VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yardId}::uuid, ${branch.id}::uuid, 'Autoridade', 'ABC1D23',
            'Marca', 'Modelo', 'Cor', ${date ? "TRANSFERRED_OUT" : "AUCTION_CLOSED"}, '2026-01-01T15:00:00Z', ${party.display_name})
          RETURNING id`;
        if (!date) return { id: row.id, pickupId: null };
        const common = { tenant_id: tenantId, process_id: row.id };
        if (revised) {
          await tx.processPartyRole.create({ data: {
            ...common, role: "OWNER", party_id: party.id, snapshot: { displayName: party.display_name }, source: "MANUAL",
          } });
        }
        const [winner, collector] = await Promise.all(["AUCTION_WINNER", "RECIPIENT"].map((partyRole) =>
          tx.processPartyRole.create({ data: { ...common, role: partyRole, party_id: party.id, snapshot: {}, source: "MANUAL" } })));
        const authorizationData = {
          ...common, sold_round: revised ? 3 : 1, winner_party_id: party.id, winner_role_id: winner.id,
          collector_party_id: party.id, collector_role_id: collector.id, party_snapshot: {},
          restriction_alerts_snapshot: [], authorized_by: actor, term_template_version: "auction-pickup-v1",
        };
        let previous: string | undefined;
        if (revised) {
          const old = await tx.auctionPickupAuthorization.create({ data: {
            ...authorizationData, authorized_at: new Date("2026-07-14T15:00:00Z"), transport_snapshot: { modality: "DRIVEN" },
          } });
          previous = old.id;
        }
        const auth = await tx.auctionPickupAuthorization.create({ data: {
          ...authorizationData, supersedes_id: previous, authorized_at: new Date("2026-07-13T15:00:00Z"), transport_snapshot: { modality: "TOWED" },
        } });
        if (previous) {
          await tx.auctionPickupAuthorizationRevocation.create({ data: {
            ...common, revoked_authorization_id: previous, replacement_authorization_id: auth.id,
            reason: "Correção de transporte", revoked_by: actor, revoked_at: new Date("2026-07-14T17:00:00Z"),
          } });
          await tx.auctionAttempt.createMany({ data: [
            { ...common, round_number: 1, outcome: "SOLD", sold_amount: "9000.00", lot_number: "01" },
            { ...common, round_number: 2, outcome: "NO_PAYMENT", defaulted_sale_round: 1 },
          ] });
        }
        await tx.auctionAttempt.create({ data: {
          ...common, round_number: authorizationData.sold_round, outcome: "SOLD", sold_amount: "3210.40", lot_number: "02",
        } });
        const exit = await tx.processExit.create({ data: {
          ...common, kind: "AUCTION_PICKUP", destination_type: "AUCTION_WINNER", destination_label: "Arrematante",
          exit_at: date, recorded_at: new Date("2026-07-18T15:00:00Z"), created_by: actor,
        } });
        const pickup = await tx.auctionPickup.create({ data: {
          ...common, authorization_id: auth.id, process_exit_id: exit.id, picked_up_by_party_id: party.id,
          picked_up_at: date, recorded_by: actor, term_template_version: "auction-pickup-v1",
        } });
        return { id: row.id, pickupId: pickup.id };
      }
    });
  }
});
