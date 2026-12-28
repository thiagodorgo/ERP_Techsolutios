import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryOperatorProfileService,
  getMemoryOperatorProfileRepositoryForTests,
  resetOperatorProfileRuntimeForTests,
} from "../src/modules/operator-profiles/operator-profile.service.js";
import { OperatorProfileError, type OperatorProfileActorContext } from "../src/modules/operator-profiles/operator-profile.types.js";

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

test("cria Profissional com defaults (consent false, sem carimbo, isActive true)", async () => {
  const svc = service();
  const userId = randomUUID();
  const profile = await svc.create(actor(), { user_id: userId, full_name: "João Guincho", phone: "11999990000", cnh_category: "d" });
  assert.equal(profile.userId, userId);
  assert.equal(profile.fullName, "João Guincho");
  assert.equal(profile.cnhCategory, "D"); // normaliza maiúsculas
  assert.equal(profile.trackingConsent, false);
  assert.equal(profile.trackingConsentAt, undefined);
  assert.equal(profile.isActive, true);
});

test("tracking_consent true na criação recusa 422 tracking_consent_holder_only", async () => {
  const svc = service();
  const ctx = actor();
  const profileUserId = randomUUID();
  await assert.rejects(
    () => svc.create(ctx, { user_id: profileUserId, tracking_consent: true }),
    (e: unknown) =>
      e instanceof OperatorProfileError &&
      e.statusCode === 422 &&
      e.reason === "tracking_consent_holder_only",
  );
  assert.equal(await svc.findByUserId(ctx.tenantId, profileUserId), undefined);
});

test("o cadastro não liga o consentimento, nem para o titular (false→true → 422 tracking_consent_app_only)", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, { user_id: ctx.userId, full_name: "Pessoa Operadora", phone: "11999990000" });
  assert.equal(created.trackingConsentAt, undefined);
  await assert.rejects(svc.update(ctx, created.id, { tracking_consent: true }), (error: { reason?: string }) => error.reason === "tracking_consent_app_only");
  const after = await svc.get(ctx, created.id);
  assert.equal(after.trackingConsent, false);
  assert.equal(after.trackingConsentAt, undefined);
});

test("revogar consentimento (→false) limpa tracking_consent_at", async () => {
  const svc = service();
  const ctx = actor();
  const holderUserId = randomUUID();
  const created = await svc.create(ctx, { user_id: holderUserId, full_name: "Pessoa Operadora", phone: "11999990000" });
  const grant = await getMemoryOperatorProfileRepositoryForTests().applyHolderConsentGrant({
    tenantId: ctx.tenantId,
    profileId: created.id,
    decidedAt: new Date(Date.now() + 1_000),
    updatedBy: holderUserId,
  });
  assert.equal(grant?.status, "applied");
  const consented = await svc.get(ctx, created.id);
  assert.ok(consented.trackingConsentAt instanceof Date);
  const revoked = await svc.update(ctx, created.id, { tracking_consent: false });
  assert.equal(revoked.trackingConsent, false);
  assert.equal(revoked.trackingConsentAt, undefined);
});

test("update sem tracking_consent preserva flag e carimbo", async () => {
  const svc = service();
  const ctx = actor();
  const holderUserId = randomUUID();
  const created = await svc.create(ctx, { user_id: holderUserId, full_name: "Pessoa Operadora", phone: "11999990000" });
  const grant = await getMemoryOperatorProfileRepositoryForTests().applyHolderConsentGrant({
    tenantId: ctx.tenantId,
    profileId: created.id,
    decidedAt: new Date(Date.now() + 1_000),
    updatedBy: holderUserId,
  });
  assert.equal(grant?.status, "applied");
  const consented = await svc.get(ctx, created.id);
  const stamp = consented.trackingConsentAt;
  const updated = await svc.update(ctx, created.id, { phone: "11999998888" });
  assert.equal(updated.trackingConsent, true);
  assert.deepEqual(updated.trackingConsentAt, stamp);
  assert.equal(updated.phone, "11999998888");
});

test("relação 1-1: criar 2º perfil para o mesmo user_id → 409 duplicate_profile", async () => {
  const svc = service();
  const ctx = actor();
  const userId = randomUUID();
  await svc.create(ctx, { user_id: userId, full_name: "Pessoa Operadora", phone: "11999990000" });
  await assert.rejects(
    () => svc.create(ctx, { user_id: userId, full_name: "Pessoa Operadora", phone: "11999990000" }),
    (e: unknown) => e instanceof OperatorProfileError && e.statusCode === 409 && e.reason === "duplicate_profile",
  );
});

test("user_id é imutável no update (novo user_id no body é ignorado)", async () => {
  const svc = service();
  const ctx = actor();
  const originalUserId = randomUUID();
  const created = await svc.create(ctx, { user_id: originalUserId, full_name: "Pessoa Operadora", phone: "11999990000" });
  const updated = await svc.update(ctx, created.id, { user_id: randomUUID(), full_name: "Novo Nome" });
  assert.equal(updated.userId, originalUserId);
  assert.equal(updated.fullName, "Novo Nome");
});

test("user_id ausente → 422; user_id inválido → 400 invalid_uuid", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), { full_name: "Pessoa Operadora", phone: "11999990000" }),
    {
      statusCode: 422,
      code: "creation_requirement_missing",
      reason: "creation_requirement_missing",
      field: "user_id",
    },
  );
  await assert.rejects(
    () => svc.create(actor(), { user_id: "nope" }),
    (e: unknown) => e instanceof OperatorProfileError && e.statusCode === 400 && e.reason === "invalid_uuid",
  );
});

test("validações: cnh_category longa demais → 400; phone longo demais → 400", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), { user_id: randomUUID(), cnh_category: "ABCDEF" }),
    (e: unknown) => e instanceof OperatorProfileError && e.statusCode === 400 && e.reason === "invalid_cnh_category",
  );
  await assert.rejects(
    () => svc.create(actor(), { user_id: randomUUID(), phone: "9".repeat(41) }),
    (e: unknown) => e instanceof OperatorProfileError && e.statusCode === 400 && e.reason === "invalid_phone",
  );
});

test("CNH vencida (data passada) é aceita — o selo é do frontend", async () => {
  const svc = service();
  const profile = await svc.create(actor(), { user_id: randomUUID(), full_name: "Pessoa Operadora", phone: "11999990000", cnh_number: "12345678900", cnh_expires_at: "2000-01-01T00:00:00Z" });
  assert.ok(profile.cnhExpiresAt instanceof Date);
  assert.equal(profile.cnhNumber, "12345678900");
});

test("isolamento: get de outro tenant → 404", async () => {
  const svc = service();
  const created = await svc.create(actor(), { user_id: randomUUID(), full_name: "Pessoa Operadora", phone: "11999990000" });
  await assert.rejects(
    () => svc.get(actor(), created.id),
    (e: unknown) => e instanceof OperatorProfileError && e.statusCode === 404,
  );
});

test("isolamento: update de outro tenant → 404", async () => {
  const svc = service();
  const created = await svc.create(actor(), { user_id: randomUUID(), full_name: "Pessoa Operadora", phone: "11999990000" });
  await assert.rejects(
    () => svc.update(actor(), created.id, { full_name: "x" }),
    (e: unknown) => e instanceof OperatorProfileError && e.statusCode === 404,
  );
});

test("list filtra por has_consent", async () => {
  const svc = service();
  const ctx = actor();
  const consentingUserId = randomUUID();
  const consentingProfile = await svc.create(ctx, { user_id: consentingUserId, full_name: "Pessoa Operadora", phone: "11999990000" });
  const grant = await getMemoryOperatorProfileRepositoryForTests().applyHolderConsentGrant({
    tenantId: ctx.tenantId,
    profileId: consentingProfile.id,
    decidedAt: new Date(Date.now() + 1_000),
    updatedBy: consentingUserId,
  });
  assert.equal(grant?.status, "applied");
  await svc.create(ctx, { user_id: randomUUID(), full_name: "Pessoa Operadora", phone: "11999990000", tracking_consent: false });
  const consenting = await svc.list(ctx, { has_consent: true });
  assert.equal(consenting.items.length, 1);
  assert.equal(consenting.items[0]!.trackingConsent, true);
  const nonConsenting = await svc.list(ctx, { has_consent: false });
  assert.equal(nonConsenting.items.length, 1);
  assert.equal(nonConsenting.items[0]!.trackingConsent, false);
});

test("list search por full_name e por cnh_number", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { user_id: randomUUID(), full_name: "Maria Prancha", phone: "11999990000", cnh_number: "AAA111" });
  await svc.create(ctx, { user_id: randomUUID(), full_name: "Carlos Reboque", phone: "11999990000", cnh_number: "BBB222" });
  const byName = await svc.list(ctx, { search: "prancha" });
  assert.equal(byName.items.length, 1);
  assert.equal(byName.items[0]!.fullName, "Maria Prancha");
  const byCnh = await svc.list(ctx, { search: "bbb222" });
  assert.equal(byCnh.items.length, 1);
  assert.equal(byCnh.items[0]!.cnhNumber, "BBB222");
});

test("list filtra por is_active e faz soft-delete via is_active=false", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, { user_id: randomUUID(), full_name: "Pessoa Operadora", phone: "11999990000" });
  const off = await svc.update(ctx, created.id, { is_active: false });
  assert.equal(off.isActive, false);
  const actives = await svc.list(ctx, { is_active: true });
  assert.equal(actives.items.length, 0);
  const inactives = await svc.list(ctx, { is_active: false });
  assert.equal(inactives.items.length, 1);
});

test("get retorna o perfil criado no mesmo tenant", async () => {
  const svc = service();
  const ctx = actor();
  const created = await svc.create(ctx, { user_id: randomUUID(), full_name: "Pessoa Operadora", phone: "11999990000" });
  const fetched = await svc.get(ctx, created.id);
  assert.equal(fetched.id, created.id);
  assert.equal(fetched.userId, created.userId);
});

// Veto junta Ω2-c (B1/LGPD): o LIST DTO expõe hasCnh + trackingConsentAt (para o selo), mas NÃO o
// número da CNH em massa; o DETAIL DTO expõe cnhNumber (leitura de 1 registro).
test("list DTO: hasCnh + trackingConsentAt presentes; cnhNumber AUSENTE (LGPD)", async () => {
  const { toOperatorProfileListDto, toOperatorProfileDto } = await import("../src/modules/operator-profiles/operator-profile.dto.js");
  const svc = service();
  const ctx = actor();
  const holderUserId = randomUUID();
  const created = await svc.create(ctx, { userId: holderUserId, full_name: "Pessoa Operadora", phone: "11999990000", cnhNumber: "99887766554", cnhCategory: "E", cnhExpiresAt: "2030-05-01" });
  const grant = await getMemoryOperatorProfileRepositoryForTests().applyHolderConsentGrant({
    tenantId: ctx.tenantId,
    profileId: created.id,
    decidedAt: new Date(Date.now() + 1_000),
    updatedBy: holderUserId,
  });
  assert.equal(grant?.status, "applied");
  const listDto = toOperatorProfileListDto(await svc.list(ctx, {}));
  const item = listDto.items[0] as Record<string, unknown>;
  assert.equal(item.hasCnh, true);
  assert.ok(typeof item.trackingConsentAt === "string");
  assert.equal("cnhNumber" in item, false, "list DTO NÃO pode conter cnhNumber (LGPD)");
  // sem CNH → hasCnh false
  const created2 = await svc.create(ctx, { userId: randomUUID(), full_name: "Pessoa Operadora", phone: "11999990000" });
  const list2 = toOperatorProfileListDto(await svc.list(ctx, {}));
  const found = (list2.items as Record<string, unknown>[]).find((i) => i.id === created2.id)!;
  assert.equal(found.hasCnh, false);
  // detail DTO expõe o número (leitura de 1 registro autorizada)
  const detail = toOperatorProfileDto(await svc.get(ctx, created.id)) as Record<string, unknown>;
  assert.equal(detail.cnhNumber, "99887766554");
});
