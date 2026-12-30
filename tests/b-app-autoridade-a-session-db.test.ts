// T-06 — SESSÃO MÓVEL PERSISTE no Postgres (backend-postgres): o jti criado no login vive numa LINHA do banco,
// o logout marca revokedAt e o jti revogado não autentica mais. Prova física via leitura crua (não é memória).
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createCensusPrismaClient } from "./helpers/census-db.js";
import { PrismaAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { PrismaAuthorityMobileSessionRepository } from "../src/modules/authority/authority-mobile-session.repository.js";
import { AuthorityMobileAuthService } from "../src/modules/authority/authority-mobile-auth.js";
import { verifyAuthorityMobileSession } from "../src/modules/authority/authority-mobile.session.js";
import { hashPassword, type ScryptParams } from "../src/modules/authority/authority-password.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  normalizeUsername,
  solveChallenge,
  type AntiAbuseConfig,
} from "../src/modules/portal-shared/index.js";

process.env.LOG_LEVEL = "silent";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FAST_PARAMS: ScryptParams = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };
const BASE_ANTI_ABUSE: AntiAbuseConfig = {
  ipBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  plateBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  loginBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  challengeBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  baseDifficulty: 2,
  maxDifficulty: 5,
  failuresPerStep: 1,
  failureWindowMs: 60_000,
};

if (!connectionString) {
  test("T-06 -db da sessão móvel exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: PrismaClient;
  let db: PrismaClient;
  let databaseName: string;
  let targetUrl: string;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-06 setup: base própria + migrate deploy", async () => {
    // Cliente-base pelo ajudante de tests/helpers (a catraca G3 do adaptador não cresce).
    admin = createCensusPrismaClient(connectionString!);
    const base = decodeURIComponent(new URL(connectionString!).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_app_auth_db_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const url = new URL(connectionString!);
    url.pathname = `/${databaseName}`;
    targetUrl = url.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });
    db = createCensusPrismaClient(targetUrl);
  });

  test("T-06-db-1: login grava jti (revokedAt null); logout revoga (revokedAt não-null) e o jti revogado não autentica", async () => {
    const slug = `app-auth-${randomUUID().slice(0, 8)}`;
    const tenantRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id`,
      slug,
      slug,
    );
    const tenantId = tenantRows[0]!.id;

    const credentials = new PrismaAuthorityCredentialRepository(db);
    const passwordHash = await hashPassword("db-senha-9999", FAST_PARAMS);
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const unit = await db.authorityUnit.create({
      data: { tenant_id: tenantId, kind: "ORGAO", name: "Unidade DB" },
    });
    const credential = await credentials.create({
      tenantId,
      authorityName: "Órgão DB",
      username: normalizeUsername("orgao.db"),
      passwordHash,
      createdBy: null,
      authorityUnitId: unit.id,
    });

    const sessionStore = new PrismaAuthorityMobileSessionRepository(db);
    const service = new AuthorityMobileAuthService({
      tenantId,
      credentials,
      accessLog: new InMemoryPortalAccessLogRepository(),
      antiAbuse: new AntiAbuse({ ...BASE_ANTI_ABUSE }),
      challengeStore: new InMemoryChallengeStore(),
      sessionStore,
      logSecret: "db-log-secret",
      sessionSecret: "db-session-secret",
      minLatencyMs: 0,
      challengeTtlMs: 120_000,
      lockThreshold: 3,
      lockDurationMs: 3_600_000,
      scryptParams: FAST_PARAMS,
    });

    try {
      const ch = await service.challenge({ ip: "203.0.113.9" });
      assert.equal(ch.kind, "issued");
      const solution = solveChallenge(ch.challenge.salt, ch.challenge.difficulty);
      const login = await service.login({
        username: "orgao.db",
        password: "db-senha-9999",
        challengeId: ch.challenge.challengeId,
        solution,
        ip: "203.0.113.9",
      });
      assert.equal(login.kind, "authenticated");
      const sessionToken = login.response.session;

      const claims = await verifyAuthorityMobileSession(sessionToken, { secret: "db-session-secret" });
      assert.ok(claims);

      // O jti vive numa LINHA do Postgres (revokedAt null após o login).
      const rowAfterLogin = await sessionStore.findByJti(tenantId, claims.jti);
      assert.ok(rowAfterLogin, "a sessão deve estar gravada no Postgres");
      assert.equal(rowAfterLogin.revokedAt, null);

      const rawRows = await db.$queryRawUnsafe<Array<{ revoked_at: Date | null }>>(
        `SELECT revoked_at FROM authority_mobile_sessions WHERE jti = $1::uuid`,
        claims.jti,
      );
      assert.equal(rawRows.length, 1, "prova física: exatamente uma linha para o jti");
      assert.equal(rawRows[0]!.revoked_at, null);

      // Logout revoga de forma IDEMPOTENTE e persiste.
      const logout1 = await service.logout(sessionToken);
      const logout2 = await service.logout(sessionToken);
      assert.equal(logout1.kind, "revoked");
      assert.equal(logout2.kind, "revoked");

      const rowAfterLogout = await sessionStore.findByJti(tenantId, claims.jti);
      assert.ok(rowAfterLogout);
      assert.ok(rowAfterLogout.revokedAt instanceof Date, "revokedAt deve ser persistido");

      // O jti revogado NÃO autentica mais (o serviço consulta o banco).
      const bootstrap = await service.bootstrap(sessionToken);
      assert.equal(bootstrap.kind, "session_invalid");
    } finally {
      await db.$executeRawUnsafe(`DELETE FROM authority_mobile_sessions WHERE tenant_id = $1::uuid`, tenantId);
      await db.$executeRawUnsafe(`DELETE FROM authority_credentials WHERE id = $1::uuid`, credential.id);
      await db.$executeRawUnsafe(`DELETE FROM authority_units WHERE tenant_id = $1::uuid`, tenantId);
      await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, tenantId);
    }
  });
}