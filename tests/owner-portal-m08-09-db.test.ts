import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { OwnerPortalController } from "../src/modules/owner-portal/owner-portal.controller.js";
import { PhotoLruCache } from "../src/modules/owner-portal/owner-portal.photo-cache.js";
import { OwnerPortalService, PHOTO_READ_BUCKET_DEFAULT } from "../src/modules/owner-portal/owner-portal.service.js";
import { PhotoConcurrencyGuard } from "../src/modules/owner-portal/photo-concurrency-guard.js";
import { InMemoryPortalReleaseRequestRepository } from "../src/modules/owner-portal/index.js";
import { RlsPrismaPartyRepository } from "../src/modules/parties/party-prisma.repository.js";
import { RlsPrismaProcessPartyRoleRepository } from "../src/modules/parties/process-party-prisma.repository.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  InMemoryTokenBucketStore,
  OWNER_ANTI_ABUSE_DEFAULTS,
  TokenBucket,
  solveChallenge,
} from "../src/modules/portal-shared/index.js";

test("T-14 · controller de lookup usa o OWNER ativo persistido na organização do portal", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "o teste precisa de Postgres migrado");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const tenantId = randomUUID();
  try {
    await client.tenant.create({
      data: { id: tenantId, name: "Organização de Teste", slug: "owner-doc-" + tenantId },
    });
    const documentKey = "11222333000181";
    const plate = "DOC1D23";
    await withTenantRls(client, tenantId, async (tx) => {
      const profile = await tx.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil de Teste", scope: "PUBLIC_AGREEMENT" },
      });
      const process = await tx.impoundProcess.create({
        data: {
          tenant_id: tenantId,
          profile_id: profile.id,
          regime_scope: profile.scope,
          regime_owner_notif_days: profile.owner_notif_days,
          regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day,
          regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model,
          regime_daily_cap: profile.daily_cap,
          regime_release_requirements: [],
          vehicle_plate: plate,
          vehicle_renavam: "98765432100",
          status: "ACTIVE_CUSTODY",
          origin_authority: "Órgão de Teste",
          entered_at: new Date("2026-05-01T10:00:00Z"),
        },
      });
      const owner = await tx.party.create({
        data: {
          tenant_id: tenantId,
          kind: "COMPANY",
          display_name: "Empresa Exemplo",
          document_type: "CNPJ",
          document_key: documentKey,
        },
      });
      await tx.processPartyRole.create({
        data: {
          tenant_id: tenantId,
          process_id: process.id,
          party_id: owner.id,
          role: "OWNER",
          source: "manual",
          snapshot: {
            displayName: "Nome Histórico",
            documentType: "CNPJ",
            documentKey,
            documents: [],
            contacts: [],
            recordedAt: new Date().toISOString(),
          },
        },
      });
    });

    const service = new OwnerPortalService({
      tenantId,
      impound: new ImpoundService(new RlsPrismaImpoundRepository(client)),
      ownerRoles: new RlsPrismaProcessPartyRoleRepository(client),
      parties: new RlsPrismaPartyRepository(client),
      charge: {
        getPublicSummary: async () => ({ totalDueCents: 0, currency: "BRL" }),
        getPublicItemizedSummary: async () => ({ currency: "BRL", items: [], capReached: false, totalDueCents: 0 }),
      },
      yard: { getPublicYard: async () => undefined },
      jurisdiction: { getPortalProfile: async () => undefined },
      releaseRequests: new InMemoryPortalReleaseRequestRepository(),
      accessLog: new InMemoryPortalAccessLogRepository(),
      antiAbuse: new AntiAbuse({ ...OWNER_ANTI_ABUSE_DEFAULTS, baseDifficulty: 1 }),
      challengeStore: new InMemoryChallengeStore(),
      logSecret: "test-owner-db-log-secret",
      sessionSecret: "test-owner-db-session-secret",
      minLatencyMs: 0,
      challengeTtlMs: 120_000,
      photoRateLimiter: new TokenBucket(new InMemoryTokenBucketStore(), PHOTO_READ_BUCKET_DEFAULT),
      photoConcurrencyGuard: new PhotoConcurrencyGuard(),
      photoCache: new PhotoLruCache(),
    });
    const ip = "127.0.0.1";
    const issued = await service.challenge({ ip });
    assert.equal(issued.kind, "issued");
    const { challengeId, salt, difficulty } = issued.challenge;
    const result = await new OwnerPortalController(async () => service).lookup({
      ip,
      headers: {},
      body: { plate, ownerDocument: "11.222.333/0001-81", challengeId, solution: solveChallenge(salt, difficulty) },
    } as Request);
    assert.equal(result.status, 200);
    const { data } = result.body as { data: { found: boolean; process: { ownerNameMasked: string }; session: string } };
    assert.equal(data.found, true);
    assert.equal(data.process.ownerNameMasked, "E. E.");
    assert.equal(data.session.split(".").length, 5);
  } finally {
    try {
      await withTenantRls(client, tenantId, async (tx) => {
        await tx.processPartyRole.deleteMany({ where: { tenant_id: tenantId } });
        await tx.party.deleteMany({ where: { tenant_id: tenantId } });
        await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      });
      await client.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      await client.$disconnect();
    }
  }
});
