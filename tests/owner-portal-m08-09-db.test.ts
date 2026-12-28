import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express, { type Request } from "express";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { PrismaOwnerPortalPartyRepository } from "../src/modules/owner-portal/owner-portal.party-prisma.repository.js";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";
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
import { PrismaPartyRepository, RlsPrismaPartyRepository } from "../src/modules/parties/party-prisma.repository.js";
import { PrismaProcessPartyRoleRepository, RlsPrismaProcessPartyRoleRepository } from "../src/modules/parties/process-party-prisma.repository.js";
import type { PartyRoleSnapshot } from "../src/modules/parties/process-party.types.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  InMemoryTokenBucketStore,
  OWNER_ANTI_ABUSE_DEFAULTS,
  TokenBucket,
  solveChallenge,
  signOwnerSession,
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

const dbSessionSecret = "test-owner-payer-db-session-secret";
const dbForm = {
  payerName: "Pessoa Pagadora",
  payerDocument: "529.982.247-25",
  phone: "(11) 98888-0000",
  postalCode: "01234-567",
  street: "Rua Exemplo",
  number: "12",
  neighborhood: "Centro",
  city: "São Paulo",
  state: "SP",
};

async function seedPayerTenant(admin: PrismaClient, withOwner = false) {
  const tenantId = randomUUID();
  await admin.tenant.create({
    data: { id: tenantId, name: "Organização de Teste", slug: "owner-payer-" + tenantId },
  });
  const processId = await withTenantRls(admin, tenantId, async (tx) => {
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
        vehicle_plate: "PAY1A23",
        vehicle_renavam: "12345678901",
        status: "ACTIVE_CUSTODY",
        origin_authority: "Órgão de Teste",
        entered_at: new Date("2026-05-01T10:00:00Z"),
      },
    });
    if (withOwner) {
      const owner = await tx.party.create({
        data: {
          tenant_id: tenantId, kind: "PERSON", display_name: "Pessoa Proprietária",
          document_type: "CPF", document_key: "52998224725",
        },
      });
      await tx.processPartyRole.create({
        data: {
          tenant_id: tenantId, process_id: process.id, party_id: owner.id, role: "OWNER", source: "manual",
          snapshot: {
            displayName: owner.display_name, documentType: "CPF", documentKey: owner.document_key,
            documents: [], contacts: [], recordedAt: new Date().toISOString(),
          },
        },
      });
    }
    return process.id;
  });
  return { tenantId, processId };
}

function payerService(client: PrismaClient, tenantId: string) {
  return new OwnerPortalService({
    tenantId,
    impound: new ImpoundService(new RlsPrismaImpoundRepository(client)),
    ownerRoles: new RlsPrismaProcessPartyRoleRepository(client),
    parties: new RlsPrismaPartyRepository(client),
    payerRepository: new PrismaOwnerPortalPartyRepository(client),
    charge: {
      getPublicSummary: async () => ({ totalDueCents: 0, currency: "BRL" }),
      getPublicItemizedSummary: async () => ({ currency: "BRL", items: [], capReached: false, totalDueCents: 0 }),
    },
    yard: { getPublicYard: async () => undefined },
    jurisdiction: { getPortalProfile: async () => undefined },
    releaseRequests: new InMemoryPortalReleaseRequestRepository(),
    accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
    challengeStore: new InMemoryChallengeStore(),
    logSecret: "test-owner-payer-db-log-secret",
    sessionSecret: dbSessionSecret,
    minLatencyMs: 0,
    challengeTtlMs: 120_000,
    photoRateLimiter: new TokenBucket(new InMemoryTokenBucketStore(), PHOTO_READ_BUCKET_DEFAULT),
    photoConcurrencyGuard: new PhotoConcurrencyGuard(),
    photoCache: new PhotoLruCache(),
  });
}

async function servePayer(
  service: OwnerPortalService,
  run: (post: (session: string, body?: typeof dbForm) => Promise<Response>) => Promise<void>,
) {
  const app = express();
  app.use(express.json());
  app.use("/portal/v1/owner", createOwnerPortalRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await run((session, body = dbForm) => fetch(`http://127.0.0.1:${address.port}/portal/v1/owner/payer`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${session}`,
        "user-agent": "A".repeat(500),
      },
      body: JSON.stringify(body),
    }));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function payerState(client: PrismaClient, tenantId: string) {
  return withTenantRls(client, tenantId, async (tx) => {
    const where = { tenant_id: tenantId };
    return {
      parties: await tx.party.findMany({ where }),
      contacts: await tx.partyContact.findMany({ where }),
      roles: await tx.processPartyRole.findMany({ where }),
      audits: await tx.portalAccessLog.findMany({ where }),
    };
  });
}

// Os registros append-only de sucesso fazem parte da base descartável do job.
test("POST payer sob o papel da aplicação", async (suite) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "o teste precisa de Postgres migrado");
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  let application: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  const extraClients: PrismaClient[] = [];
  suite.after(async () => {
    try {
      await Promise.all(extraClients.map((extra) => extra.$disconnect()));
      await application?.drop();
    } finally {
      await admin.$disconnect();
    }
  });
  application = await createEphemeralRole(admin, connectionString, (url) => {
    extraClients.push(new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) }));
    return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  const client = application.client;
  const otherConnection = extraClients[0];
  assert.ok(otherConnection);
  const posture = await client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

  await suite.test("T-13 · atomicidade na rota quando falha a escrita do papel", async (t) => {
    const { tenantId, processId } = await seedPayerTenant(admin);
    const session = await signOwnerSession({ processId }, { secret: dbSessionSecret });
    const before = await payerState(client, tenantId);
    let contactWritten = false;
    const createParty = t.mock.method(PrismaPartyRepository.prototype, "create");
    const createRole = t.mock.method(PrismaProcessPartyRoleRepository.prototype, "create", async () => {
      const created = await createParty.mock.calls[0]?.result;
      contactWritten = created?.contacts.length === 1;
      throw new Error("Falha simulada na persistência do PAYER");
    });
    try {
      await servePayer(payerService(client, tenantId), async (post) => {
        const response = await post(session);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), {
          error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." },
        });
      });
      assert.equal(createParty.mock.callCount(), 1);
      assert.equal(createRole.mock.callCount(), 1);
      assert.equal(contactWritten, true);
      assert.deepEqual(await payerState(client, tenantId), before);
    } finally {
      createRole.mock.restore();
      createParty.mock.restore();
    }
  });

  await suite.test("T-08b · dois envios por conexões distintas preservam um único pagador", async () => {
    const { tenantId, processId } = await seedPayerTenant(admin);
    const session = await signOwnerSession({ processId }, { secret: dbSessionSecret });
    await servePayer(payerService(client, tenantId), async (postA) => {
      await servePayer(payerService(otherConnection, tenantId), async (postB) => {
        const responses = await Promise.all([postA(session), postB(session)]);
        for (const response of responses) {
          assert.equal(response.status, 200);
          assert.deepEqual(await response.json(), { data: { received: true } });
        }
      });
    });

    const { parties, contacts, roles, audits } = await payerState(client, tenantId);
    assert.equal(parties.length, 1);
    assert.equal(contacts.length, 1);
    assert.equal(roles.length, 1);
    assert.equal(audits.length, 1);
    assert.equal(roles[0]?.party_id, parties[0]?.id);
    assert.equal(roles[0]?.process_id, processId);
  });

  await suite.test("T-08b · envios distintos pelo mesmo processo não criam um segundo PAYER", async () => {
    const { tenantId, processId } = await seedPayerTenant(admin);
    const session = await signOwnerSession({ processId }, { secret: dbSessionSecret });
    await servePayer(payerService(client, tenantId), async (postA) => {
      await servePayer(payerService(otherConnection, tenantId), async (postB) => {
        const responses = await Promise.all([
          postA(session),
          postB(session, { ...dbForm, payerDocument: "11.222.333/0001-81" }),
        ]);
        assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
      });
    });
    const { parties, contacts, roles, audits } = await payerState(client, tenantId);
    assert.equal(parties.length, 1);
    assert.equal(contacts.length, 1);
    assert.equal(roles.length, 1);
    assert.equal(audits.length, 1);
    assert.equal(roles[0]?.party_id, parties[0]?.id);
  });

  await suite.test("T-14 · binding de A recusa sessão vinculada ao processo de B", async () => {
    const a = await seedPayerTenant(admin, true);
    const b = await seedPayerTenant(admin, true);
    const session = await signOwnerSession({ processId: b.processId }, { secret: dbSessionSecret });
    const beforeA = await payerState(client, a.tenantId);
    const beforeB = await payerState(client, b.tenantId);
    await servePayer(payerService(client, a.tenantId), async (post) => {
      const response = await post(session);
      assert.equal(response.status, 409);
      assert.equal((await response.json() as { error: { code: string } }).error.code, "PORTAL_ERROR");
    });
    assert.deepEqual(await payerState(client, a.tenantId), beforeA);
    assert.deepEqual(await payerState(client, b.tenantId), beforeB);
  });

  await suite.test("T-11 · PostgreSQL reutiliza pessoa e mantém os dados e o snapshot OWNER", async () => {
    const { tenantId, processId } = await seedPayerTenant(admin, true);
    const before = await payerState(client, tenantId);
    const session = await signOwnerSession({ processId }, { secret: dbSessionSecret });
    await servePayer(payerService(client, tenantId), async (post) => {
      const response = await post(session);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { data: { received: true } });
    });
    const after = await payerState(client, tenantId);
    assert.deepEqual(after.parties, before.parties);
    assert.deepEqual(after.contacts, before.contacts);
    assert.deepEqual(after.roles.filter((role) => role.role === "OWNER"), before.roles);
    const [payer] = after.roles.filter((role) => role.role === "PAYER");
    assert.ok(payer);
    assert.equal(payer.party_id, before.parties[0]?.id);
    assert.equal(payer.source, "portal");
    const { recordedAt, ...snapshot } = payer.snapshot as PartyRoleSnapshot;
    assert.ok(Number.isFinite(Date.parse(recordedAt)));
    assert.deepEqual(snapshot, {
      displayName: dbForm.payerName,
      documentType: "CPF",
      documentKey: "52998224725",
      documents: [],
      contacts: [{
        kind: "ADDRESS", source: "portal", street: "Rua Exemplo", number: "12",
        neighborhood: "Centro", city: "São Paulo", state: "SP", phone: "11988880000", postalCode: "01234567",
      }],
    });
  });

  await suite.test("T-15 e CA-3 · constantes e auditoria passam pelos CHECKs do banco", async () => {
    const { tenantId, processId } = await seedPayerTenant(admin);
    const session = await signOwnerSession({ processId }, { secret: dbSessionSecret });
    await servePayer(payerService(client, tenantId), async (post) => {
      const response = await post(session, { ...dbForm, payerDocument: "11.222.333/0001-81" });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { data: { received: true } });
    });
    const { parties, contacts, roles, audits } = await payerState(client, tenantId);
    assert.equal(roles.length, 1);
    assert.equal(parties[0]?.kind, "COMPANY");
    assert.equal(parties[0]?.document_key, "11222333000181");
    assert.equal(contacts[0]?.source, "portal");
    assert.equal(roles[0]?.role, "PAYER");
    assert.equal(roles[0]?.source, "portal");
    assert.equal(roles[0]?.created_by, null);
    assert.equal(audits.length, 1);
    const audit = audits[0]!;
    assert.equal(audit.process_id, processId);
    assert.equal(audit.portal, "OWNER");
    assert.equal(audit.action, "PAYER_RECORDED");
    assert.equal(audit.outcome, "AUTHORIZED");
    assert.equal(audit.query_fingerprint, null);
    assert.equal(audit.session_id, null);
    assert.match(audit.ip_hash, /^[a-f0-9]{64}$/);
    assert.equal(audit.user_agent, "A".repeat(200));
    assert.doesNotMatch(JSON.stringify(audit), /Pessoa Pagadora|11222333000181|11988880000/);
  });
});
