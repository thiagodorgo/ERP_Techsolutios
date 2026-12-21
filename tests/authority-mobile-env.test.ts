import assert from "node:assert/strict";
import test from "node:test";

import { envSchema } from "../src/config/env.js";

const PROD_OK = {
  NODE_ENV: "production",
  JWT_SECRET: "a-real-production-secret-with-32-plus-chars",
  JWT_REFRESH_SECRET: "a-real-production-refresh-secret",
  CORS_ORIGIN: "https://app.exemplo.com",
  PORTAL_SESSION_SECRET: "a-real-production-portal-session-secret",
  PORTAL_LOG_SECRET: "a-real-production-portal-log-secret",
  PORTAL_AUTHORITY_SESSION_SECRET: "a-real-production-authority-session-secret",
  PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: "a-real-production-authority-mobile-session-secret",
  PORTAL_TENANT_ID: "00000000-0000-0000-0000-000000000001",
  PORTAL_CORS_ORIGIN: "https://consulta.exemplo.com",
  CORE_SAAS_PERSISTENCE: "prisma",
  DATABASE_URL: "postgresql://erp:erp@db.interno.exemplo.com:5432/erp?schema=public",
  JOBS_WORKER_ENABLED: "true",
  REDIS_URL: "redis://redis.interno.exemplo.com:6379",
  CHECKLIST_STORAGE_PROVIDER: "s3",
  CHECKLIST_STORAGE_S3_BUCKET: "erp-teste-evidencia",
  CHECKLIST_STORAGE_S3_REGION: "us-east-1",
  CHECKLIST_STORAGE_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com",
};

function rejectsOn(overrides: Record<string, unknown>, path: string): void {
  const merged = { ...PROD_OK, ...overrides } as Record<string, unknown>;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete merged[key];
  }
  const result = envSchema.safeParse(merged);
  assert.equal(result.success, false, `esperava REJEITAR quando ${path} é inválido/ausente`);
  if (!result.success) {
    assert.ok(result.error.issues.some((issue) => issue.path.includes(path)), `esperava issue em ${path}`);
  }
}

test("baseline: produção com segredo móvel válido → ACEITA", () => {
  assert.equal(envSchema.safeParse(PROD_OK).success, true);
});

test("G1: produção sem segredo móvel → REJEITA", () => {
  rejectsOn({ PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: undefined }, "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET");
});

test("G1: produção com segredo de desenvolvimento → REJEITA", () => {
  rejectsOn({ PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: "dev-only-change-me" }, "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET");
});

test("G2: segredo móvel igual ao JWT_SECRET → REJEITA", () => {
  rejectsOn({ PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: PROD_OK.JWT_SECRET }, "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET");
});

test("G3: segredo móvel igual ao PORTAL_SESSION_SECRET → REJEITA", () => {
  rejectsOn(
    { PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: PROD_OK.PORTAL_SESSION_SECRET },
    "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET",
  );
});

test("G4: segredo móvel igual ao PORTAL_AUTHORITY_SESSION_SECRET → REJEITA", () => {
  rejectsOn(
    { PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: PROD_OK.PORTAL_AUTHORITY_SESSION_SECRET },
    "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET",
  );
});

test("desenvolvimento sem segredo móvel → ACEITA", () => {
  assert.equal(envSchema.safeParse({ NODE_ENV: "development" }).success, true);
});

test("regressão: produção sem segredo authority-web continua REJEITANDO", () => {
  rejectsOn({ PORTAL_AUTHORITY_SESSION_SECRET: undefined }, "PORTAL_AUTHORITY_SESSION_SECRET");
});

test("regressão: produção sem segredo owner continua REJEITANDO", () => {
  rejectsOn({ PORTAL_SESSION_SECRET: undefined }, "PORTAL_SESSION_SECRET");
});
