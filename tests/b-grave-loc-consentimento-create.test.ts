import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryOperatorProfileService,
  resetOperatorProfileRuntimeForTests,
} from "../src/modules/operator-profiles/operator-profile.service.js";
import { OperatorProfileError, type OperatorProfileActorContext } from "../src/modules/operator-profiles/operator-profile.types.js";

// B-GRAVE-LOC-CONSENTIMENTO (F1) — o cadastro de Profissional NUNCA nasce com consentimento de localização.
// Quem liga é só o próprio titular, pelo app (`POST /mobile/location-consent`). O `create` do serviço espelha a
// guarda da edição: `tracking_consent: true` (snake ou camel) → 422 holder_only (não-titular) / app_only (titular),
// e nada é gravado. Sem consentimento ou `false` → nasce desligado e sem carimbo.
//
// Vermelho-controle na `origin/main` (589b33c26): o `create` aceita `true` de qualquer ator e nasce ligado — T-01,
// T-02, T-04 e T-05 falham; T-03 já é verde e prende o nascimento desligado contra a mutação M3.

function actor(tenantId = randomUUID()): OperatorProfileActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["operator_profiles:read", "operator_profiles:create", "operator_profiles:update"],
  };
}

function service() {
  resetOperatorProfileRuntimeForTests();
  return createMemoryOperatorProfileService();
}

test("create com true por nao-titular recusa 422 holder_only e nada cria", async () => {
  const svc = service();
  const ctx = actor();
  const profileUserId = randomUUID();

  await assert.rejects(
    () => svc.create(ctx, { user_id: profileUserId, tracking_consent: true }),
    (error: unknown) =>
      error instanceof OperatorProfileError &&
      error.statusCode === 422 &&
      error.code === "OPERATOR_PROFILE_CONSENT_HOLDER_ONLY" &&
      error.reason === "tracking_consent_holder_only",
  );
  assert.equal(await svc.findByUserId(ctx.tenantId, profileUserId), undefined, "a recusa não grava o perfil");
});

test("create com true pelo titular recusa 422 app_only e nada cria", async () => {
  const svc = service();
  const ctx = actor();

  await assert.rejects(
    () => svc.create(ctx, { user_id: ctx.userId, tracking_consent: true }),
    (error: unknown) =>
      error instanceof OperatorProfileError &&
      error.statusCode === 422 &&
      error.code === "OPERATOR_PROFILE_CONSENT_APP_ONLY" &&
      error.reason === "tracking_consent_app_only",
  );
  assert.equal(await svc.findByUserId(ctx.tenantId, ctx.userId), undefined, "a recusa do titular não grava o perfil");
});

test("create sem consentimento nasce false e sem carimbo", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, { user_id: randomUUID(), full_name: "João Guincho", phone: "11999990000" });

  assert.equal(created.trackingConsent, false);
  assert.equal(created.trackingConsentAt, undefined);
});

test("create com trackingConsent camelCase true recusa 422", async () => {
  const svc = service();
  const ctx = actor();
  const profileUserId = randomUUID();

  await assert.rejects(
    () => svc.create(ctx, { user_id: profileUserId, trackingConsent: true }),
    (error: unknown) =>
      error instanceof OperatorProfileError &&
      error.statusCode === 422 &&
      error.reason === "tracking_consent_holder_only",
  );
  assert.equal(await svc.findByUserId(ctx.tenantId, profileUserId), undefined, "a recusa não grava o perfil");
});

test("create true com user_id duplicado recusa 422 tracking_consent_holder_only antes do 409", async () => {
  const svc = service();
  const ctx = actor();
  const profileUserId = randomUUID();
  await svc.create(ctx, { user_id: profileUserId, full_name: "Pessoa Operadora", phone: "11999990000" });

  await assert.rejects(
    () => svc.create(ctx, { user_id: profileUserId, tracking_consent: true }),
    (error: unknown) =>
      error instanceof OperatorProfileError &&
      error.statusCode === 422 &&
      error.code === "OPERATOR_PROFILE_CONSENT_HOLDER_ONLY" &&
      error.reason === "tracking_consent_holder_only",
  );
});
