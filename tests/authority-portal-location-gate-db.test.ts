import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

import type { AppendPortalAccessLogInput } from "../src/modules/portal-shared/portal-access-log.types.js";

const connectionString = process.env.DATABASE_URL;
const VERSION = "2026-12-14.v1";

const fingerprint = (ch: string) => ch.repeat(64);

function acceptedLogEntry(
  tenantId: string,
  queryFingerprint: string,
  ipHash: string,
  occurredAt: Date,
): AppendPortalAccessLogInput {
  return {
    tenantId,
    portal: "AUTHORITY",
    action: "LOCATION_NOTICE_ACCEPTED",
    outcome: "AUTHORIZED",
    processId: undefined,
    queryFingerprint,
    ipHash,
    userAgent: undefined,
    sessionId: undefined,
    occurredAt,
  };
}

if (!connectionString) {
  test("authority portal location gate -db requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  const seedCredential = async (
    admin: import("@prisma/client").PrismaClient,
    tenantId: string,
    username: string,
    status = "ACTIVE",
  ) => {
    // F13 (credential_unit_not_null): credencial só nasce com unidade; a unidade sintética é dado de fixture.
    const [unit] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_units (tenant_id, kind, name)
      VALUES (${tenantId}::uuid, 'ORGAO', 'Unidade sintetica')
      RETURNING id
    `;
    const [row] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status, access_status, authority_unit_id)
      VALUES (${tenantId}::uuid, 'Orgao sintetico', ${username}, 'scrypt$n$r$p$salt$hash-sintetico', ${status}::text, 'PASSWORD_SET', ${unit!.id}::uuid)
      RETURNING id
    `;
    return row!.id;
  };

  const seedTenant = async (admin: import("@prisma/client").PrismaClient, label: string, suffix: string) => {
    const tenant = await admin.tenant.create({
      data: { name: `Location gate ${label} ${suffix}`, slug: `g8-lg-${label}-${suffix}` },
    });
    return tenant.id;
  };

  const teardownTenants = async (
    admin: import("@prisma/client").PrismaClient,
    tenantIds: string[],
  ) => {
    if (tenantIds.length > 0) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRaw`DELETE FROM portal_access_logs WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
        await tx.$executeRaw`DELETE FROM authority_credentials WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
        await tx.$executeRaw`DELETE FROM authority_units WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
      });
      await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    }
  };

  // B-GRAVE-LOC-GATE-AUTORIDADE (§T-LG-DB-02) — isolamento sem bypass: o método atômico NÃO aceita a credencial de
  // outro tenant (WHERE tenant_id AND RLS FORCE). Cross-tenant devolve undefined e a coluna fica NULL.
  test("B-GRAVE-LOC-GATE-AUTORIDADE (T-LG-DB-02): acceptLocationNotice nunca alcança credencial de outro tenant", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];
    let role: EphemeralRole | undefined;
    try {
      const tenantA = await seedTenant(admin, "a", suffix);
      const tenantB = await seedTenant(admin, "b", suffix);
      tenantIds.push(tenantA, tenantB);
      const credA = await seedCredential(admin, tenantA, `g8-a-${suffix}`);
      const credB = await seedCredential(admin, tenantB, `g8-b-${suffix}`);

      role = await createEphemeralRole(admin, connectionString);
      const repo = new PrismaAuthorityCredentialRepository(role.client);

      // Cross-tenant: binding A + id de B ⇒ undefined (RLS + tenant_id).
      assert.equal(
        await repo.acceptLocationNotice({
          tenantId: tenantA,
          id: credB,
          version: VERSION,
          acceptedAt: new Date(),
          logEntry: acceptedLogEntry(tenantA, fingerprint("a"), fingerprint("b"), new Date()),
        }),
        undefined,
      );
      // findById também não enxerga B sob binding A.
      assert.equal(await repo.findById(tenantA, credB), undefined);

      const state = await admin.$queryRaw<Array<{ location_notice_version: string | null; location_notice_accepted_at: Date | null }>>`
        SELECT location_notice_version, location_notice_accepted_at FROM authority_credentials WHERE id = ${credB}::uuid
      `;
      assert.equal(state[0]!.location_notice_version, null);
      assert.equal(state[0]!.location_notice_accepted_at, null);
      void credA;
    } finally {
      try {
        if (role) await role.drop();
      } catch {
        // o sweep de órfãs do helper recolhe depois (melhor-esforço).
      }
      await teardownTenants(admin, tenantIds);
      await admin.$disconnect();
    }
  });

  // B-GRAVE-LOC-GATE-AUTORIDADE (§T-LG-DB-03) — atomicidade pela rota: o UPDATE da credencial e o INSERT do log do
  // aceite vivem na MESMA transação. Sucesso grava 2 colunas + 1 log; falha do INSERT (action fora da allowlist do
  // CHECK) rejeita e NÃO deixa nem a coluna nem o log (full rollback).
  test("B-GRAVE-LOC-GATE-AUTORIDADE (T-LG-DB-03): acceptLocationNotice grava colunas+log na mesma transação", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];
    let role: EphemeralRole | undefined;
    try {
      const tenantA = await seedTenant(admin, "a", suffix);
      tenantIds.push(tenantA);
      const credOk = await seedCredential(admin, tenantA, `g8-ok-${suffix}`);
      const credBad = await seedCredential(admin, tenantA, `g8-bad-${suffix}`);

      role = await createEphemeralRole(admin, connectionString);
      const repo = new PrismaAuthorityCredentialRepository(role.client);

      const fpOk = fingerprint("1");
      const acceptedAt = new Date();
      const entity = await repo.acceptLocationNotice({
        tenantId: tenantA,
        id: credOk,
        version: VERSION,
        acceptedAt,
        logEntry: acceptedLogEntry(tenantA, fpOk, fingerprint("2"), acceptedAt),
      });
      assert.equal(entity?.locationNoticeVersion, VERSION);
      assert.ok(entity?.locationNoticeAcceptedAt instanceof Date);

      const okLogs = await admin.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM portal_access_logs WHERE query_fingerprint = ${fpOk}
      `;
      assert.equal(Number(okLogs[0]!.n), 1);

      // Falha disparada pelo CHECK de action do INSERT (2º statement): toda a transação reverte.
      const fpBad = fingerprint("3");
      const badLog = {
        ...acceptedLogEntry(tenantA, fpBad, fingerprint("4"), new Date()),
        action: "NOPE",
      } as unknown as AppendPortalAccessLogInput;
      await assert.rejects(
        repo.acceptLocationNotice({
          tenantId: tenantA,
          id: credBad,
          version: VERSION,
          acceptedAt: new Date(),
          logEntry: badLog,
        }),
      );

      const badState = await admin.$queryRaw<Array<{ location_notice_version: string | null; location_notice_accepted_at: Date | null }>>`
        SELECT location_notice_version, location_notice_accepted_at FROM authority_credentials WHERE id = ${credBad}::uuid
      `;
      assert.equal(badState[0]!.location_notice_version, null);
      assert.equal(badState[0]!.location_notice_accepted_at, null);
      const badLogs = await admin.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM portal_access_logs WHERE query_fingerprint = ${fpBad}
      `;
      assert.equal(Number(badLogs[0]!.n), 0);
    } finally {
      try {
        if (role) await role.drop();
      } catch {
        // melhor-esforço.
      }
      await teardownTenants(admin, tenantIds);
      await admin.$disconnect();
    }
  });

  // B-GRAVE-LOC-GATE-AUTORIDADE (§T-LG-DB-04) — ação append-only: a trilha não pode ser MUTADA nem pelo superusuário.
  // O TRIGGER portal_access_logs_block_mutation levanta restrict_violation no UPDATE.
  test("B-GRAVE-LOC-GATE-AUTORIDADE (T-LG-DB-04): log do aceite é append-only (trigger de mutação rejeita UPDATE)", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];
    let role: EphemeralRole | undefined;
    try {
      const tenantA = await seedTenant(admin, "a", suffix);
      tenantIds.push(tenantA);
      const cred = await seedCredential(admin, tenantA, `g8-ao-${suffix}`);

      role = await createEphemeralRole(admin, connectionString);
      const repo = new PrismaAuthorityCredentialRepository(role.client);

      const fp = fingerprint("5");
      await repo.acceptLocationNotice({
        tenantId: tenantA,
        id: cred,
        version: VERSION,
        acceptedAt: new Date(),
        logEntry: acceptedLogEntry(tenantA, fp, fingerprint("6"), new Date()),
      });

      await assert.rejects(
        admin.$executeRaw`
          UPDATE portal_access_logs SET ip_hash = ${fingerprint("9")} WHERE query_fingerprint = ${fp}
        `,
      );

      const rows = await admin.$queryRaw<Array<{ ip_hash: string }>>`
        SELECT ip_hash FROM portal_access_logs WHERE query_fingerprint = ${fp}
      `;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.ip_hash, fingerprint("6"));
    } finally {
      try {
        if (role) await role.drop();
      } catch {
        // melhor-esforço.
      }
      await teardownTenants(admin, tenantIds);
      await admin.$disconnect();
    }
  });
}