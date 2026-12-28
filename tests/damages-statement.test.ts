import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toDamageDetailDto } from "../src/modules/damages/damage.dto.js";
import { InMemoryDamageRepository } from "../src/modules/damages/damage.repository.js";
import {
  DamageService,
  deriveStatementDebit,
  type DamageReferenceResolvers,
} from "../src/modules/damages/damage.service.js";
import type { Damage, DamageActorContext } from "../src/modules/damages/damage.types.js";
import { parseResponsibleAmount, parseTipo } from "../src/modules/damages/damage.validators.js";
import {
  createMemoryOperatorProfileService,
  getMemoryOperatorProfileRepositoryForTests,
  resetOperatorProfileRuntimeForTests,
} from "../src/modules/operator-profiles/operator-profile.service.js";
import {
  createMemoryProfessionalStatementService,
  getMemoryProfessionalStatementRepositoryForTests,
  resetProfessionalStatementRuntimeForTests,
  type ProfessionalStatementService,
} from "../src/modules/professional-statements/professional-statement.service.js";
import type { InMemoryProfessionalStatementRepository } from "../src/modules/professional-statements/professional-statement.repository.js";

const TENANT = randomUUID();
const VEHICLE_V = randomUUID();
const WORK_ORDER_OK = randomUUID();

const managerActor: DamageActorContext = {
  tenantId: TENANT,
  userId: randomUUID(),
  roles: ["manager"],
  permissions: [],
};

// B-FROTA-DANO-APROVACAO (CA-04/CA-07) — a decisão do desconto é de OUTRO CPF: o registrante (managerActor)
// receberia 403 self_approval. A permissão de decisão é da ROTA (aqui é service-level).
const approverActor: DamageActorContext = {
  tenantId: TENANT,
  userId: randomUUID(),
  roles: ["tenant_admin"],
  permissions: ["damages:approve_discount"],
};

function baseBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    vehicle_id: VEHICLE_V,
    work_order_id: WORK_ORDER_OK,
    data: "2026-06-01T10:00:00.000Z",
    gravidade: "moderada",
    descricao: "Para-choque amassado",
    ...overrides,
  };
}

type ResponsibleHarness = {
  readonly service: DamageService;
  readonly statementService: ProfessionalStatementService;
  readonly statementRepo: InMemoryProfessionalStatementRepository;
  readonly repository: InMemoryDamageRepository;
  readonly profileId: string;
};

// Wire REAL do rail do extrato (memory statement service reusado do PR-07) + operator-profiles memory. O efeito
// service→service NÃO exige `professional_statements:create` do ator (é chamada interna typed/constrangida).
// NÃO cria notificação (Danos não notifica — sem superfície de escalada).
async function buildResponsibleHarness(): Promise<ResponsibleHarness> {
  resetProfessionalStatementRuntimeForTests();
  resetOperatorProfileRuntimeForTests();
  const profile = await createMemoryOperatorProfileService().create(managerActor, {
    user_id: randomUUID(),
    full_name: "Profissional Responsável",
    phone: "11999990000",
  });
  const statementService = createMemoryProfessionalStatementService();
  const statementRepo = getMemoryProfessionalStatementRepositoryForTests();
  const references: DamageReferenceResolvers = {
    resolveVehicle: async (_actor, id) => id === VEHICLE_V,
    resolveWorkOrder: async (_actor, id) => id === WORK_ORDER_OK,
    // Resolve via o service de Profissionais memory (mesmo singleton) → qualquer perfil criado é resolvível;
    // cross-tenant/inexistente → 404 → false → 400 invalid_operator_profile_reference.
    responsibleOwners: (tenantId, ids) => getMemoryOperatorProfileRepositoryForTests().findByIds(tenantId, ids),
    createResponsibleStatementDebit: async (actorCtx, input) => {
      await statementService.createForSource(actorCtx, {
        operatorProfileId: input.operatorProfileId,
        entryType: "damage",
        direction: "debit",
        sourceType: "damage",
        sourceId: input.damage.id,
        amount: input.amount,
        installmentTotal: input.installmentTotal,
        firstDueDate: input.firstDueDate,
        description: `Dano em viatura (${input.damage.gravidade})`,
      });
    },
    removeResponsibleStatementDebit: async (actorCtx, damageId) => {
      await statementService.removeForSource(actorCtx, "damage", damageId);
    },
    getActiveStatementDebit: async (actorCtx, damageId) =>
      deriveStatementDebit(await statementService.findActiveBySource(actorCtx, "damage", damageId)),
  };
  const repository = new InMemoryDamageRepository();
  return {
    service: new DamageService(repository, references),
    statementService,
    statementRepo,
    repository,
    profileId: profile.id,
  };
}

// B-FROTA-DANO-APROVACAO — §6: um dano `legacy` (débito já lançado na migração) não nasce por nenhum caminho de
// `create` (que grava só pending/no_driver); para exercitar a reversão/troca do LEGADO, o débito é semeado direto
// no repositório/extrato — exatamente o estado que a migração deixa (§4.1 coluna "legacy").
async function seedLegacy(
  harness: ResponsibleHarness,
  options: { responsibleOperatorProfileId?: string; custoReal?: number },
): Promise<Damage> {
  return harness.repository.create({
    tenantId: TENANT,
    vehicleId: VEHICLE_V,
    data: new Date("2026-06-01T10:00:00.000Z"),
    gravidade: "moderada",
    descricao: "Dano legado da migração",
    status: "registrado",
    discountStatus: "legacy",
    responsibleOperatorProfileId: options.responsibleOperatorProfileId,
    custoReal: options.custoReal,
    createdBy: managerActor.userId,
    updatedBy: managerActor.userId,
  });
}

async function seedLegacyDebit(
  harness: ResponsibleHarness,
  damageId: string,
  profileId: string,
  amount: number,
  installmentTotal: number,
): Promise<void> {
  await harness.statementService.createForSource(managerActor, {
    operatorProfileId: profileId,
    entryType: "damage",
    direction: "debit",
    sourceType: "damage",
    sourceId: damageId,
    amount,
    installmentTotal,
    firstDueDate: new Date("2026-07-01T10:00:00.000Z"),
    description: "Dano em viatura (moderada)",
  });
}

function chargeTerms(): Record<string, unknown> {
  return {
    client_action_id: randomUUID(),
    decision: "charge",
    amount: 300,
    installment_total: 1,
    first_due_date: "2026-07-01T10:00:00.000Z",
  };
}

// ---------- DANO-01: rail do extrato (reusa PR-07) — salvar não lança; a decisão charge lança ----------

test("[DANO-01] responsável + valor → pending, proposta gravada, zero débito; débito só depois de charge", async () => {
  const { service, statementService, profileId } = await buildResponsibleHarness();
  const created = await service.create(
    managerActor,
    baseBody({ custo_real: 300, responsible_operator_profile_id: profileId, responsible_amount: 300, responsible_installment_total: 3 }),
  );
  assert.equal(created.responsibleOperatorProfileId, profileId);
  // Salvar/`pending` NÃO lança no extrato: a proposta fica gravada e o débito é zero (sem a regra, débito no salvar).
  assert.equal(created.discountStatus, "pending");
  assert.equal(created.discountProposedAmount, 300);
  assert.equal(created.discountProposedInstallments, 3);
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 0);

  // A decisão charge (OUTRO ator) cria o débito parcelado; amount = valor DECIDIDO (nunca fabricado).
  const decided = await service.decideDiscount(approverActor, created.id, {
    client_action_id: randomUUID(),
    decision: "charge",
    amount: 300,
    installment_total: 3,
    first_due_date: "2026-07-01T10:00:00.000Z",
  });
  assert.equal(decided.damage.discountStatus, "approved");
  const entries = await statementService.findActiveBySource(managerActor, "damage", created.id);
  assert.equal(entries.length, 3);
  assert.equal(entries[0]?.entryType, "damage");
  assert.equal(entries[0]?.direction, "debit");
  assert.equal(entries[0]?.sourceType, "damage");
  assert.equal(
    entries.reduce((sum, entry) => Math.round((sum + entry.amount) * 100) / 100, 0),
    300,
    "Σparcelas = valor DECIDIDO do desconto (nunca fabricado)",
  );
});

test("[DANO-01] reprocessar a MESMA fonte não duplica (idempotente por origem, 2x → 1)", async () => {
  const { service, statementService, profileId } = await buildResponsibleHarness();
  const created = await service.create(
    managerActor,
    baseBody({ custo_real: 100, responsible_operator_profile_id: profileId, responsible_amount: 100 }),
  );
  const actionId = randomUUID();
  await service.decideDiscount(approverActor, created.id, {
    client_action_id: actionId,
    decision: "charge",
    amount: 100,
    installment_total: 1,
    first_due_date: "2026-07-01T10:00:00.000Z",
  });
  // Replay do MESMO client_action_id + MESMA decisão é no-op (não recria o extrato).
  const replayed = await service.decideDiscount(approverActor, created.id, {
    client_action_id: actionId,
    decision: "charge",
    amount: 100,
    installment_total: 1,
    first_due_date: "2026-07-01T10:00:00.000Z",
  });
  assert.equal(replayed.damage.discountStatus, "approved");
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 1);
});

// ---------- DANO-04: money honesty (D-Ω4C-DANO-MONEY) ----------

test("[DANO-04] desconto PARCIAL (responsible_amount < custo_real) é permitido", async () => {
  const { service, statementService, profileId } = await buildResponsibleHarness();
  const created = await service.create(
    managerActor,
    baseBody({ custo_real: 500, responsible_operator_profile_id: profileId, responsible_amount: 250 }),
  );
  assert.equal(created.discountProposedAmount, 250);
  const decided = await service.decideDiscount(approverActor, created.id, {
    client_action_id: randomUUID(),
    decision: "charge",
    amount: 250,
    installment_total: 1,
    first_due_date: "2026-07-01T10:00:00.000Z",
  });
  assert.equal(decided.damage.discountStatus, "approved");
  const entries = await statementService.findActiveBySource(managerActor, "damage", created.id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.amount, 250, "cobra só o valor parcial (250 de 500)");
});

test("[DANO-04] responsible_amount > custo_real → 422 responsible_amount_exceeds_total (POST)", async () => {
  const { service, profileId } = await buildResponsibleHarness();
  await assert.rejects(
    () => service.create(managerActor, baseBody({ custo_real: 200, responsible_operator_profile_id: profileId, responsible_amount: 500 })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "responsible_amount_exceeds_total");
      return true;
    },
  );
});

test("[DANO-04] decisão charge com amount > custo_real → 422 responsible_amount_exceeds_total", async () => {
  const { service, profileId } = await buildResponsibleHarness();
  const created = await service.create(
    managerActor,
    baseBody({ custo_real: 200, responsible_operator_profile_id: profileId, responsible_amount: 200 }),
  );
  await assert.rejects(
    () => service.decideDiscount(approverActor, created.id, { ...chargeTerms(), amount: 500 }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "responsible_amount_exceeds_total");
      return true;
    },
  );
});

test("[DANO-04] cobrar sem custo_real → 422 damage_total_required (POST)", async () => {
  const { service, profileId } = await buildResponsibleHarness();
  await assert.rejects(
    () => service.create(managerActor, baseBody({ responsible_operator_profile_id: profileId, responsible_amount: 100 })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "damage_total_required");
      return true;
    },
  );
});

test("[DANO-04] decisão charge sem custo_real → 422 damage_total_required", async () => {
  const { service, profileId } = await buildResponsibleHarness();
  // Motorista SEM custo_real e SEM proposta existe como `pending` (identificação-só); o valor total é exigido
  // só quando há dinheiro a cobrar — repetido na decisão charge.
  const created = await service.create(
    managerActor,
    baseBody({ responsible_operator_profile_id: profileId }),
  );
  await assert.rejects(
    () => service.decideDiscount(approverActor, created.id, chargeTerms()),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "damage_total_required");
      return true;
    },
  );
});

test("[DANO-04] responsible_amount <= 0 → 422 invalid_responsible_amount", async () => {
  const { service, profileId } = await buildResponsibleHarness();
  await assert.rejects(
    () => service.create(managerActor, baseBody({ custo_real: 100, responsible_operator_profile_id: profileId, responsible_amount: 0 })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "invalid_responsible_amount");
      return true;
    },
  );
});

test("[DANO-04] responsável SEM valor → pending sem proposta; zero débito", async () => {
  const { service, statementService, profileId } = await buildResponsibleHarness();
  const created = await service.create(managerActor, baseBody({ custo_real: 300, responsible_operator_profile_id: profileId }));
  assert.equal(created.responsibleOperatorProfileId, profileId);
  assert.equal(created.discountStatus, "pending");
  assert.equal(created.discountProposedAmount, undefined);
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 0);
});

// ---------- DANO-02: reversão / troca (SÓ para dano legacy — débito só nasce na decisão) ----------

test("[DANO-02] limpar o responsável retira o débito do extrato (reversível, legacy)", async () => {
  const harness = await buildResponsibleHarness();
  const legacy = await seedLegacy(harness, { responsibleOperatorProfileId: harness.profileId, custoReal: 100 });
  await seedLegacyDebit(harness, legacy.id, harness.profileId, 100, 1);
  assert.equal((await harness.statementService.findActiveBySource(managerActor, "damage", legacy.id)).length, 1);

  const cleared = await harness.service.update(managerActor, legacy.id, { responsible_operator_profile_id: null });
  assert.equal(cleared.responsibleOperatorProfileId, undefined);
  assert.equal((await harness.statementService.findActiveBySource(managerActor, "damage", legacy.id)).length, 0);
});

test("[DANO-02] trocar o responsável remove o débito anterior e NÃO cria outro (vai a pending)", async () => {
  const harness = await buildResponsibleHarness();
  const profile2 = await createMemoryOperatorProfileService().create(managerActor, {
    user_id: randomUUID(),
    full_name: "Segundo Profissional",
    phone: "11999990000",
  });
  const legacy = await seedLegacy(harness, { responsibleOperatorProfileId: harness.profileId, custoReal: 200 });
  await seedLegacyDebit(harness, legacy.id, harness.profileId, 200, 1);
  const before = await harness.statementService.findActiveBySource(managerActor, "damage", legacy.id);
  const groupBefore = before[0]?.groupId;
  assert.ok(groupBefore, "débito legado existe antes da troca");

  const changed = await harness.service.update(managerActor, legacy.id, {
    responsible_operator_profile_id: profile2.id,
    responsible_amount: 150,
  });
  assert.equal(changed.responsibleOperatorProfileId, profile2.id);
  assert.equal(changed.discountStatus, "pending", "trocar nunca cria débito — vai a pending (proposta guardada)");
  assert.equal(changed.discountProposedAmount, 150);

  const after = await harness.statementService.findActiveBySource(managerActor, "damage", legacy.id);
  assert.equal(after.length, 0, "o débito legado é retirado e NENHUM novo é criado pela troca");
});

test("[DANO-02] limpar responsável sem débito ativo é no-op (não lança)", async () => {
  const harness = await buildResponsibleHarness();
  const legacy = await seedLegacy(harness, { responsibleOperatorProfileId: harness.profileId, custoReal: 100 });
  const cleared = await harness.service.update(managerActor, legacy.id, { responsible_operator_profile_id: null });
  assert.equal(cleared.responsibleOperatorProfileId, undefined);
  assert.equal((await harness.statementService.findActiveBySource(managerActor, "damage", legacy.id)).length, 0);
});

// ---------- DANO-03: trava (D-Ω4C-DANO-TRAVA) — sobre dano `approved` com débito ativo ----------

async function createApprovedDamage(harness: ResponsibleHarness): Promise<string> {
  const created = await harness.service.create(
    managerActor,
    baseBody({ custo_real: 300, responsible_operator_profile_id: harness.profileId, responsible_amount: 300 }),
  );
  await harness.service.decideDiscount(approverActor, created.id, chargeTerms());
  return created.id;
}

test("[DANO-03] trava: desativar o dano (is_active=false) com débito ativo → 409 damage_statement_locked", async () => {
  const harness = await buildResponsibleHarness();
  const id = await createApprovedDamage(harness);
  await assert.rejects(
    () => harness.service.update(managerActor, id, { is_active: false }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 409);
      assert.equal(err.reason, "damage_statement_locked");
      return true;
    },
  );
});

test("[DANO-03] trava: editar custo_real com débito ativo → 409 damage_statement_locked", async () => {
  const harness = await buildResponsibleHarness();
  const id = await createApprovedDamage(harness);
  await assert.rejects(
    () => harness.service.update(managerActor, id, { custo_real: 400 }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 409);
      assert.equal(err.reason, "damage_statement_locked");
      return true;
    },
  );
});

test("[DANO-03] campos NÃO-financeiros permanecem editáveis com débito ativo", async () => {
  const harness = await buildResponsibleHarness();
  const id = await createApprovedDamage(harness);
  const updated = await harness.service.update(managerActor, id, {
    descricao: "Descrição revisada",
    tipo: "external",
    objeto: "Retrovisor",
    analise_interna: "Nota interna",
  });
  assert.equal(updated.discountStatus, "approved");
  assert.equal(updated.descricao, "Descrição revisada");
  assert.equal(updated.tipo, "external");
  assert.equal(updated.objeto, "Retrovisor");
  assert.equal(updated.analiseInterna, "Nota interna");
});

test("[DANO-03] custo_real IGUAL (no-op) não dispara a trava", async () => {
  const harness = await buildResponsibleHarness();
  const id = await createApprovedDamage(harness);
  const updated = await harness.service.update(managerActor, id, { custo_real: 300, descricao: "ok" });
  assert.equal(updated.custoReal, 300);
  assert.equal(updated.descricao, "ok");
});

test("[DANO-02] removeForSource com parcela liquidada (settled) → 409 statement_entry_locked", async () => {
  const harness = await buildResponsibleHarness();
  const legacy = await seedLegacy(harness, { responsibleOperatorProfileId: harness.profileId, custoReal: 500 });
  await seedLegacyDebit(harness, legacy.id, harness.profileId, 500, 2);
  const entries = await harness.statementService.findActiveBySource(managerActor, "damage", legacy.id);
  assert.equal(entries.length, 2);
  // Fixture PR-03: liquida a 1ª parcela (a transição real pending→settled é da folha PR-14/15).
  assert.equal(harness.statementRepo.settleInstallmentForTests(TENANT, entries[0]!.groupId, 1), true);

  // Limpar o responsável tenta removeForSource → parcela settled → 409 (RN-EXT-01).
  await assert.rejects(
    () => harness.service.update(managerActor, legacy.id, { responsible_operator_profile_id: null }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 409);
      assert.equal(err.reason, "statement_entry_locked");
      return true;
    },
  );
});

// ---------- DANO-05: vínculo / referências ----------

test("[DANO-05] responsável cross-tenant/inexistente → 400 invalid_operator_profile_reference", async () => {
  const { service } = await buildResponsibleHarness();
  await assert.rejects(
    () => service.create(managerActor, baseBody({ custo_real: 100, responsible_operator_profile_id: randomUUID(), responsible_amount: 100 })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 400);
      assert.equal(err.reason, "invalid_operator_profile_reference");
      return true;
    },
  );
});

test("[DANO-05] vínculo assistência/OS: work_order_id cross-tenant → 400 invalid_work_order_reference", async () => {
  const { service, profileId } = await buildResponsibleHarness();
  await assert.rejects(
    () => service.create(managerActor, baseBody({ work_order_id: randomUUID(), responsible_operator_profile_id: profileId, custo_real: 100, responsible_amount: 100 })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 400);
      assert.equal(err.reason, "invalid_work_order_reference");
      return true;
    },
  );
});

// ---------- DANO-06: §2.8 DTO / disposição derivada ----------

test("[DANO-06] DETAIL DTO deriva statementDebit agregado + disposition; nunca expõe tenant_id", async () => {
  const { service, profileId } = await buildResponsibleHarness();
  const created = await service.create(
    managerActor,
    baseBody({ custo_real: 400, responsible_operator_profile_id: profileId, responsible_amount: 400, responsible_installment_total: 2 }),
  );
  await service.decideDiscount(approverActor, created.id, {
    client_action_id: randomUUID(),
    decision: "charge",
    amount: 400,
    installment_total: 2,
    first_due_date: "2026-07-01T10:00:00.000Z",
  });
  const detail = await service.getWithAttachments(managerActor, created.id);
  const dto = toDamageDetailDto(detail) as Record<string, unknown>;

  assert.equal(dto.responsibleOperatorProfileId, profileId);
  assert.equal(dto.disposition, "statement");
  const statementDebit = dto.statementDebit as Record<string, unknown>;
  assert.equal(statementDebit.totalAmount, 400);
  assert.equal(statementDebit.installmentTotal, 2);
  assert.equal(statementDebit.hasSettled, false);
  assert.ok(typeof statementDebit.firstDueDate === "string");

  const serialized = JSON.stringify(dto);
  assert.equal(dto.tenantId, undefined);
  assert.equal(serialized.includes(TENANT), false, "tenant_id NUNCA no DTO (§2.8)");
});

test("[DANO-06] DETAIL DTO: statementDebit null + disposition 'none' sem responsável", async () => {
  const { service } = await buildResponsibleHarness();
  const created = await service.create(managerActor, baseBody({ custo_real: 100, in_garage: true }));
  const detail = await service.getWithAttachments(managerActor, created.id);
  const dto = toDamageDetailDto(detail) as Record<string, unknown>;
  assert.equal(dto.disposition, "none");
  assert.equal(dto.statementDebit, null);
});

// ---------- validators ----------

test("[validação] parseTipo normaliza para o enum-app; parseResponsibleAmount arredonda e rejeita <= 0", () => {
  assert.equal(parseTipo("INTERNAL"), "internal");
  assert.equal(parseTipo("both"), "both");
  assert.throws(() => parseTipo("misto"), /invalid_tipo|tipo must be/);

  assert.equal(parseResponsibleAmount(undefined), undefined);
  assert.equal(parseResponsibleAmount("250.5"), 250.5);
  assert.throws(
    () => parseResponsibleAmount(0),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "invalid_responsible_amount");
      return true;
    },
  );
});