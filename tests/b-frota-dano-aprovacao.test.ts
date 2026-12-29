import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryDamageRepository } from "../src/modules/damages/damage.repository.js";
import {
  DamageService,
  deriveStatementDebit,
  type DamageReferenceResolvers,
} from "../src/modules/damages/damage.service.js";
import type { Damage, DamageActorContext } from "../src/modules/damages/damage.types.js";
import {
  buildDamageDiscountApprovedAudit,
  buildDamageDiscountRejectedAudit,
} from "../src/modules/damages/damage.controller.js";
import { toDamageDto, toDamageListDto } from "../src/modules/damages/damage.dto.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import {
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
  resolvePermissionsForRoles,
} from "../src/modules/core-saas/permissions/catalog.js";
import {
  createMemoryOperatorProfileService,
  getMemoryOperatorProfileRepositoryForTests,
  resetOperatorProfileRuntimeForTests,
} from "../src/modules/operator-profiles/operator-profile.service.js";
import {
  createMemoryProfessionalStatementService,
  resetProfessionalStatementRuntimeForTests,
  type ProfessionalStatementService,
} from "../src/modules/professional-statements/professional-statement.service.js";

const TENANT = randomUUID();
const VEHICLE_V = randomUUID();
const WORK_ORDER_OK = randomUUID();

// B-FROTA-DANO-APROVACAO — o ator usa a lista de profissionais da organização (resolveResponsible) e o
// rail interno do extrato (PR-03 reusado). Service-level: a decisão de permissão fica na rota.
const managerActor: DamageActorContext = {
  tenantId: TENANT,
  userId: randomUUID(),
  roles: ["tenant_admin"],
  permissions: ["damages:approve_discount"],
};

// B-FROTA-DANO-APROVACAO (CA-04/CA-07) — o APROVADOR é OUTRO CPF (senão a segregação 403 recusa o self-approval).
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

type Harness = {
  readonly service: DamageService;
  readonly statementService: ProfessionalStatementService;
  readonly repository: InMemoryDamageRepository;
  readonly profileId: string;
};

async function buildHarness(reachUsers?: DamageReferenceResolvers["reachUsers"]): Promise<Harness> {
  resetProfessionalStatementRuntimeForTests();
  resetOperatorProfileRuntimeForTests();
  const profile = await createMemoryOperatorProfileService().create(managerActor, {
    user_id: randomUUID(),
    full_name: "Motorista Responsável",
    phone: "11999990000",
  });
  const statementService = createMemoryProfessionalStatementService();
  const references: DamageReferenceResolvers = {
    reachUsers,
    resolveVehicle: async (_actor, id) => id === VEHICLE_V,
    resolveWorkOrder: async (_actor, id) => id === WORK_ORDER_OK,
    responsibleOwners: (tenantId, ids) => getMemoryOperatorProfileRepositoryForTests().findByIds(tenantId, ids),
    resolveResponsibleUser: async (actorCtx, id) => {
      try {
        const resolved = await createMemoryOperatorProfileService().get(actorCtx, id);
        return resolved.userId;
      } catch {
        return undefined;
      }
    },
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
    repository,
    profileId: profile.id,
  };
}

test("T-N9 gestão do responsável na decisão do desconto e no replay", async () => {
  const a = randomUUID();
  const b = randomUUID();
  const scope = (...yards: string[]) => resolveUserAccessScope(yards.map(resourceId => ({ type: "YARD", resourceId })));
  const scopes = new Map<string, ReturnType<typeof scope>>();
  const organization = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
  const { service, statementService, repository } = await buildHarness(async ({ actorUserId }) => ({
    actorScope: actorUserId === approverActor.userId ? scope(a) : organization,
    scopeOf: id => scopes.get(id) ?? scope(),
  }));
  const charge = { client_action_id: randomUUID(), decision: "charge", amount: 120, installment_total: 1, first_due_date: "2027-06-01" };
  const waive = { client_action_id: randomUUID(), decision: "waive", reason: "Motivo registrado" };
  const create = async (...yards: string[]) => {
    const profile = await createMemoryOperatorProfileService().create(managerActor, {
      user_id: randomUUID(), full_name: "Profissional", phone: "11999990000",
    });
    scopes.set(profile.userId, scope(...yards));
    return service.create(managerActor, baseBody({ responsible_operator_profile_id: profile.id, custo_real: 300 }));
  };
  const entries = (id: string) => statementService.findActiveBySource(managerActor, "damage", id);

  for (const [yards, error] of [
    [[b], { statusCode: 404, reason: "not_found" }],
    [[a, b], { statusCode: 403, reason: "target_not_manageable" }],
  ] as const) {
    const damage = await create(...yards);
    for (const action of [charge, waive]) {
      await assert.rejects(
        service.decideDiscount(approverActor, damage.id, action),
        error,
        `responsável ${yards.length === 1 ? "B" : "A+B"}, decisão ${action.decision}`,
      );
      assert.equal((await repository.findById(TENANT, damage.id))?.discountStatus, "pending");
      assert.equal((await entries(damage.id)).length, 0);
    }
  }
  const local = await create(a);
  const first = await service.decideDiscount(approverActor, local.id, charge);
  assert.equal(first.damage.discountStatus, "approved");
  assert.equal(first.statementDebit?.totalAmount, 120);
  const saved = await entries(local.id);
  assert.equal(saved.length, 1);
  assert.equal((await service.decideDiscount(approverActor, local.id, charge)).damage.discountStatus, "approved");
  assert.deepEqual(await entries(local.id), saved);

  const shared = await create(a, b);
  const organizationApprover = { ...approverActor, userId: randomUUID() };
  assert.equal((await service.decideDiscount(organizationApprover, shared.id, charge)).damage.discountStatus, "approved");
  const sharedEntries = await entries(shared.id);
  assert.equal(sharedEntries.length, 1);
  await assert.rejects(service.decideDiscount(approverActor, shared.id, charge), { statusCode: 403, reason: "target_not_manageable" });
  assert.deepEqual(await entries(shared.id), sharedEntries);

  const waived = await create(a);
  assert.equal((await service.decideDiscount(approverActor, waived.id, waive)).damage.discountStatus, "rejected");
  assert.equal((await entries(waived.id)).length, 0);
});

// ---------- CA-01 · T-01: o dano declara quem estava com a viatura ----------

test("[CA-01] criar dano exige motorista da organização ou em garagem", async () => {
  const { service } = await buildHarness();
  // Nenhuma escolha → 422 driver_choice_required (sem a regra, 201 sem escolha).
  await assert.rejects(
    () => service.create(managerActor, baseBody({ custo_real: 100 })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "driver_choice_required");
      return true;
    },
  );
  // As duas escolhas ao mesmo tempo → 422 driver_choice_conflict.
  const { profileId } = await buildHarness();
  await assert.rejects(
    () => service.create(managerActor, baseBody({ in_garage: true, responsible_operator_profile_id: profileId })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "driver_choice_conflict");
      return true;
    },
  );
});

test("[CA-01] motorista de outra organização → 400 invalid_operator_profile_reference", async () => {
  const { service } = await buildHarness();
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

// ---------- CA-02 · T-02: sem motorista não há desconto ----------

test("[CA-02] em garagem não aceita proposta e não lança", async () => {
  const { service, statementService } = await buildHarness();

  // Valor junto com in_garage → 422 discount_requires_driver (sem a regra, proposta gravada sem motorista).
  await assert.rejects(
    () => service.create(managerActor, baseBody({ in_garage: true, custo_real: 100, responsible_amount: 50 })),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "discount_requires_driver");
      return true;
    },
  );

  // Em garagem SEM proposta → no_driver, proposta nula, zero lançamento no extrato.
  const created = await service.create(managerActor, baseBody({ in_garage: true, custo_real: 100 }));
  assert.equal(created.discountStatus, "no_driver", "em garagem grava discount_status = no_driver");
  assert.equal(created.responsibleOperatorProfileId, undefined);
  assert.equal(created.discountProposedAmount, undefined);
  assert.equal(created.discountProposedInstallments, undefined);
  assert.equal(created.discountProposedFirstDueDate, undefined);
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 0);
});

// ---------- CA-03 · T-03: salvar não lança no extrato ----------

test("[CA-03] salvar com motorista e valor fica aguardando, sem débito", async () => {
  const { service, statementService, profileId } = await buildHarness();
  const created = await service.create(
    managerActor,
    baseBody({
      custo_real: 300,
      responsible_operator_profile_id: profileId,
      responsible_amount: 300,
      responsible_installment_total: 3,
      responsible_first_due_date: "2027-01-10",
    }),
  );

  // Proposta persistida + situação pending; zero débito no extrato (sem a regra, débito criado no salvar).
  assert.equal(created.discountStatus, "pending");
  assert.equal(created.responsibleOperatorProfileId, profileId);
  assert.equal(created.discountProposedAmount, 300);
  assert.equal(created.discountProposedInstallments, 3);
  assert.equal(
    (created.discountProposedFirstDueDate as unknown as Date | undefined)?.toISOString(),
    new Date("2027-01-10").toISOString(),
  );
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 0);
});

// ---------- CA-09 · T-09: depois da decisão, motorista e proposta travam ----------

test("[CA-09] depois da decisão motorista e proposta travam com 409", async () => {
  const { service, statementService, repository, profileId } = await buildHarness();
  const created = await service.create(
    managerActor,
    baseBody({
      custo_real: 300,
      responsible_operator_profile_id: profileId,
      responsible_amount: 250,
      responsible_installment_total: 5,
      responsible_first_due_date: "2027-01-10",
    }),
  );

  // Simula a DECISÃO já tomada (approved) + o débito ativo no extrato: decideDiscount é o passo C-04..07.
  await repository.update({ tenantId: TENANT, damageId: created.id, discountStatus: "approved" });
  await statementService.createForSource(managerActor, {
    operatorProfileId: profileId,
    entryType: "damage",
    direction: "debit",
    sourceType: "damage",
    sourceId: created.id,
    amount: 250,
    installmentTotal: 5,
    firstDueDate: new Date("2027-01-10"),
    description: "Dano em viatura (moderada)",
  });

  const otherProfile = await createMemoryOperatorProfileService().create(managerActor, {
    user_id: randomUUID(),
    full_name: "Outro Motorista",
    phone: "11999990000",
  });

  // Débito ativo antes das tentativas de PATCH: nenhuma delas pode retirá-lo.
  const debitEntriesBefore = (await statementService.findActiveBySource(managerActor, "damage", created.id)).length;
  assert.ok(debitEntriesBefore > 0, "débito (5 parcelas) ativo antes do PATCH");

  const decided = (error: unknown) => {
    const err = error as { statusCode?: number; reason?: string };
    assert.equal(err.statusCode, 409);
    assert.equal(err.reason, "damage_discount_decided");
    return true;
  };
  const locked = (error: unknown) => {
    const err = error as { statusCode?: number; reason?: string };
    assert.equal(err.statusCode, 409);
    assert.equal(err.reason, "damage_statement_locked");
    return true;
  };

  // (a) trocar o motorista → 409 damage_discount_decided (sem a regra, o débito é retirado pelo PATCH).
  await assert.rejects(
    () => service.update(managerActor, created.id, { responsible_operator_profile_id: otherProfile.id }),
    decided,
  );
  // (b) virar "em garagem" → 409.
  await assert.rejects(() => service.update(managerActor, created.id, { in_garage: true }), decided);
  // (c) mudar a proposta → 409.
  await assert.rejects(() => service.update(managerActor, created.id, { responsible_amount: 999 }), decided);
  // (d) editar custo_real com débito ativo → 409 damage_statement_locked (trava atual, mantida).
  await assert.rejects(() => service.update(managerActor, created.id, { custo_real: 123 }), locked);
  // (e) desativar com débito ativo → 409 damage_statement_locked.
  await assert.rejects(() => service.update(managerActor, created.id, { is_active: false }), locked);

  // Campos descritivos seguem editáveis; a decisão e o débito não mudam.
  const updated = await service.update(managerActor, created.id, { descricao: "Para-choque trocado" });
  assert.equal(updated.discountStatus, "approved");
  assert.equal(updated.descricao, "Para-choque trocado");
  assert.equal(
    (await statementService.findActiveBySource(managerActor, "damage", created.id)).length,
    debitEntriesBefore,
    "o débito ativo deve permanecer intacto depois dos PATCHs rejeitados",
  );
});

// ---------- CA-04/CA-06 · T-06: decisão "cobrar" aprova E lança o débito parcelado ----------

test("[CA-04/CA-06] cobrar aprova o dano e lança o débito parcelado no extrato (idempotente)", async () => {
  const { service, statementService, profileId } = await buildHarness();
  const created = await service.create(
    managerActor,
    baseBody({
      custo_real: 300,
      responsible_operator_profile_id: profileId,
      responsible_amount: 250,
      responsible_installment_total: 5,
      responsible_first_due_date: "2027-01-10",
    }),
  );

  const actionId = randomUUID();
  const decision = await service.decideDiscount(approverActor, created.id, {
    client_action_id: actionId,
    decision: "charge",
    amount: 250,
    installment_total: 5,
    first_due_date: "2027-01-10",
  });

  // A decisão (NOT a proposta) grava approved + quem decidiu; o débito derivado reflete o lançado.
  assert.equal(decision.damage.discountStatus, "approved");
  assert.equal(decision.damage.discountDecidedBy, approverActor.userId);
  assert.equal(decision.damage.discountDecisionReason, undefined);
  assert.equal(decision.damage.discountDecisionActionId, actionId);
  assert.equal(decision.damage.discountProposedAmount, 250, "a proposta persiste intacta (ERRATA 3)");
  assert.ok(decision.damage.discountDecidedAt instanceof Date);

  assert.ok(decision.statementDebit, "o débito ativo deve existir após aprovar cobrança");
  assert.equal(decision.statementDebit!.totalAmount, 250);
  assert.equal(decision.statementDebit!.installmentTotal, 5);
  assert.equal(decision.statementDebit!.firstDueDate.toISOString(), new Date("2027-01-10").toISOString());
  assert.equal(decision.statementDebit!.hasSettled, false);
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 5);

  // Replay pelo MESMO client_action_id + mesma decisão → 200 com o mesmo estado, SEM duplicar o extrato.
  const replayed = await service.decideDiscount(approverActor, created.id, {
    client_action_id: actionId,
    decision: "charge",
    amount: 250,
    installment_total: 5,
    first_due_date: "2027-01-10",
  });
  assert.equal(replayed.damage.discountStatus, "approved");
  assert.equal(replayed.statementDebit!.totalAmount, 250);
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 5);
});

// ---------- CA-06 · T-06: "não cobrar" exige motivo ----------

test("[CA-06] não cobrar exige motivo e não lança", async () => {
  const { service, statementService, profileId } = await buildHarness();

  // (a) waive sem motivo → 422 discount_reason_required (sem a regra, rejected sem motivo).
  const pending1 = await service.create(
    managerActor,
    baseBody({ custo_real: 300, responsible_operator_profile_id: profileId, responsible_amount: 250 }),
  );
  await assert.rejects(
    () => service.decideDiscount(approverActor, pending1.id, { client_action_id: randomUUID(), decision: "waive" }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "discount_reason_required");
      return true;
    },
  );

  // (b) waive com motivo → rejected + motivo gravado, zero débito no extrato.
  const pending2 = await service.create(
    managerActor,
    baseBody({ custo_real: 300, responsible_operator_profile_id: profileId, responsible_amount: 250 }),
  );
  const actionId = randomUUID();
  const decision = await service.decideDiscount(approverActor, pending2.id, {
    client_action_id: actionId,
    decision: "waive",
    reason: "Empresa absorve o custo desta vez",
  });
  assert.equal(decision.damage.discountStatus, "rejected");
  assert.equal(decision.damage.discountDecisionReason, "Empresa absorve o custo desta vez");
  assert.equal(decision.damage.discountDecisionActionId, actionId);
  assert.equal(decision.statementDebit, undefined);
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", pending2.id)).length, 0);
});

// ---------- CA-07 · T-07: segregação — quem registrou e o motorista não decidem ----------

test("[CA-07] quem registrou e o próprio motorista não decidem", async () => {
  const { service, profileId } = await buildHarness();

  const terms = (): Record<string, unknown> => ({
    client_action_id: randomUUID(),
    decision: "charge",
    amount: 250,
    installment_total: 5,
    first_due_date: "2027-01-10",
  });
  const segrega = (error: unknown, reason: string) => {
    const err = error as { statusCode?: number; reason?: string };
    assert.equal(err.statusCode, 403);
    assert.equal(err.reason, reason);
    return true;
  };

  const pending = await service.create(
    managerActor,
    baseBody({
      custo_real: 300,
      responsible_operator_profile_id: profileId,
      responsible_amount: 250,
      responsible_installment_total: 5,
      responsible_first_due_date: "2027-01-10",
    }),
  );

  // (a) quem REGISTROU o dano não decide → 403 damage_discount_self_approval (sem a regra, 200).
  await assert.rejects(
    () => service.decideDiscount(managerActor, pending.id, terms()),
    (error: unknown) => segrega(error, "damage_discount_self_approval"),
  );

  // (b) o MOTORISTA do próprio dano (CPF que decide) não decide → 403 damage_discount_own_debit.
  const responsible = await createMemoryOperatorProfileService().get(managerActor, profileId);
  const driverActor: DamageActorContext = {
    tenantId: TENANT,
    userId: responsible.userId,
    roles: ["tenant_admin"],
    permissions: ["damages:approve_discount"],
  };
  await assert.rejects(
    () => service.decideDiscount(driverActor, pending.id, terms()),
    (error: unknown) => segrega(error, "damage_discount_own_debit"),
  );

  // (c) OUTRO administrador decide normalmente — a decisão é aceita e o dano avança para approved.
  const decided = await service.decideDiscount(approverActor, pending.id, terms());
  assert.equal(decided.damage.discountStatus, "approved");
  assert.equal(decided.damage.discountDecidedBy, approverActor.userId);
});

// ---------- CA-08 · T-08: só tenant_admin com a concessão nominal decide ----------
// A decisão de PERMISSÃO vive na rota (`requirePermission`), não no service — por isso este teste deriva o
// catálogo em memória: sob a M-08 (`key !== "damages:approve_discount" &&` → `true &&`), os admins ganham a
// permissão e a segregação por papel quebra aqui.

test("[CA-08] só tenant_admin e concessão nominal decidem; admins de plataforma recebem 403", () => {
  const APPROVE_DISCOUNT = "damages:approve_discount" as const;

  // A permissão nominal existe no catálogo e o tenant_admin (papel que o plano concede) a resolve.
  assert.ok(PERMISSION_CATALOG.includes(APPROVE_DISCOUNT), "permissão nominal deve existir no catálogo");
  assert.ok(
    resolvePermissionsForRoles(["tenant_admin"] as const).includes(APPROVE_DISCOUNT),
    "tenant_admin resolve damages:approve_discount",
  );

  // Super admin e platform admin NÃO a recebem — a rota lhes devolve 403.
  assert.ok(
    !resolvePermissionsForRoles(["super_admin"] as const).includes(APPROVE_DISCOUNT),
    "super_admin recebe 403",
  );
  assert.ok(
    !resolvePermissionsForRoles(["platform_admin"] as const).includes(APPROVE_DISCOUNT),
    "platform_admin recebe 403",
  );

  // Os demais papéis também não decidem.
  for (const role of ["manager", "finance", "auditor", "operator", "technician", "field_technician", "viewer"] as const) {
    assert.ok(
      !resolvePermissionsForRoles([role]).includes(APPROVE_DISCOUNT),
      `${role} não deve decidir o desconto`,
    );
  }

  // Conferência direta da matriz: só tenant_admin a nomeia; os admins de plataforma, não.
  assert.ok(ROLE_PERMISSIONS.tenant_admin.includes(APPROVE_DISCOUNT));
  assert.ok(!ROLE_PERMISSIONS.super_admin.includes(APPROVE_DISCOUNT));
  assert.ok(!ROLE_PERMISSIONS.platform_admin.includes(APPROVE_DISCOUNT));
});

// ---------- CA-08 · T-08 pela ROTA: o portão é `damages:approve_discount`, não `damages:update` ----------
// O teste acima só lê o catálogo. Este chama a rota real (app em memória) com um manager, que TEM
// `damages:update` e NÃO tem `damages:approve_discount`: tem de levar 403 e o dano segue `pending`. Um
// tenant_admin (outro que não quem registrou) decide com 200. Sob a mutação do conferente (rota com
// `damages:update`), o manager passa a decidir e este teste fica vermelho.

test("[CA-08] rota da decisão: manager (só damages:update) recebe 403; tenant_admin decide com 200", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  assert.ok(ROLE_PERMISSIONS.manager.includes("damages:update"), "premissa: manager tem damages:update");
  assert.ok(!ROLE_PERMISSIONS.manager.includes("damages:approve_discount"), "premissa: manager não tem a chave");

  // A tela nominal da Frota é concessão por usuário; aqui entra em todos os papéis (como nas suítes de rota)
  // e sai no fim, para não vazar para os outros testes deste arquivo.
  const snapshot = new Map(
    (Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[]).map((role) => [role, [...ROLE_PERMISSIONS[role]]]),
  );
  const [
    { grantFleetScreensForRouteTests },
    { createApp },
    { resetDamageRuntimeForTests },
    { resetVehicleRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("./helpers/fleet-screen-test-grants.js"),
    import("../src/app.js"),
    import("../src/modules/damages/index.js"),
    import("../src/modules/vehicles/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  grantFleetScreensForRouteTests();
  resetDamageRuntimeForTests();
  resetVehicleRuntimeForTests();
  resetOperatorProfileRuntimeForTests();
  resetProfessionalStatementRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const org = core.createTenant({ name: "Organização Danos T-08", modules: ["dashboard", "work_orders"] });
  const user = (role: string) =>
    core.createUser({ tenantId: org.id, name: `T-08 ${role}`, email: `t08-${role}-${randomUUID()}@example.com`, roles: [role] });
  const registrar = user("tenant_admin");
  const approver = user("tenant_admin");
  const manager = user("manager");
  const headers = (actor: { id: string }, role: string) => ({
    "content-type": "application/json",
    "x-tenant-id": org.id,
    "x-user-id": actor.id,
    "x-role": role,
  });
  const call = async (path: string, method: string, h: Record<string, string>, body?: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const charge = () => ({
    client_action_id: randomUUID(),
    decision: "charge",
    amount: 200,
    installment_total: 2,
    first_due_date: "2027-01-10",
  });

  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const vehicle = await call("/api/v1/vehicles", "POST", headers(registrar, "tenant_admin"), { base_yard_id: "00000000-0000-4000-8000-0000000000b1", plate: "TOI8A08", model: "Guincho" });
    assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));
    const profile = await call("/api/v1/operator-profiles", "POST", headers(registrar, "tenant_admin"), {
      user_id: randomUUID(),
      full_name: "Motorista T-08",
      phone: "11999990000",
    });
    assert.equal(profile.status, 201, JSON.stringify(profile.body));
    const workOrder = await call("/api/v1/work-orders", "POST", headers(registrar, "tenant_admin"), { service_details: { is_vehicle: false }, title: "OS T-08", customerName: "Cliente", serviceAddress: "Rua Exemplo, 1" });
    assert.equal(workOrder.status, 201, JSON.stringify(workOrder.body));
    const damage = await call("/api/v1/damages", "POST", headers(registrar, "tenant_admin"), {
      vehicle_id: vehicle.body.data.id,
      work_order_id: workOrder.body.data.id,
      data: "2026-06-01T00:00:00.000Z",
      gravidade: "moderada",
      descricao: "Dano para a prova da rota",
      custo_real: 300,
      responsible_operator_profile_id: profile.body.data.id,
      responsible_amount: 200,
      responsible_installment_total: 2,
      responsible_first_due_date: "2027-01-10",
    });
    assert.equal(damage.status, 201, JSON.stringify(damage.body));
    const damageId = damage.body.data.id as string;
    const decisionPath = `/api/v1/damages/${damageId}/discount-decision`;

    // manager: tem damages:update, não tem damages:approve_discount → 403 na rota, nada decidido.
    const denied = await call(decisionPath, "POST", headers(manager, "manager"), charge());
    assert.equal(denied.status, 403, `manager não pode decidir o desconto: ${JSON.stringify(denied.body)}`);
    const afterDenied = await call(`/api/v1/damages/${damageId}`, "GET", headers(registrar, "tenant_admin"));
    assert.equal(afterDenied.body.data.discountStatus, "pending", "a recusa 403 não decide o dano");

    // tenant_admin (outro, não quem registrou) com a tela → 200 e o dano aprovado.
    const decided = await call(decisionPath, "POST", headers(approver, "tenant_admin"), charge());
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.data.discountStatus, "approved");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [role, permissions] of snapshot) {
      const live = ROLE_PERMISSIONS[role] as string[];
      live.splice(0, live.length, ...permissions);
    }
    resetDamageRuntimeForTests();
    resetVehicleRuntimeForTests();
  }
});

// ---------- CA-12 · T-12: auditoria da decisão — crítica e allowlist estrita ----------

test("[CA-12] auditoria da decisão é crítica e só tem chaves permitidas", () => {
  const damageId = randomUUID();

  // Entrada "contaminada": valor, motivo, tenant/action/source ids e CNH NUNCA podem vazar no metadado.
  const tainted: Record<string, unknown> = {
    decision: "charge",
    operatorProfileId: randomUUID(),
    installmentTotal: 5,
    amount: 250,
    reason: "Empresa absorve o custo",
    tenantId: TENANT,
    tenant_id: TENANT,
    clientActionId: randomUUID(),
    client_action_id: randomUUID(),
    sourceId: randomUUID(),
    source_id: randomUUID(),
    cnh: "000.000.000-00",
  };

  // charge → allowlist {decision, operatorProfileId, installmentTotal}.
  const approved = buildDamageDiscountApprovedAudit(tainted as never, damageId);
  assert.equal(approved.action, "damage.discount_approved");
  assert.equal(approved.resourceType, "damage");
  assert.equal(approved.resourceId, damageId);
  assert.equal(approved.outcome, "success");
  assert.equal(approved.severity, "critical");
  assert.deepEqual(
    Object.keys(approved.metadata).sort(),
    ["decision", "installmentTotal", "operatorProfileId"].sort(),
    "approved expõe somente as 3 chaves permitidas",
  );
  assert.equal(approved.metadata.decision, "charge");
  assert.equal(approved.metadata.operatorProfileId, tainted.operatorProfileId);
  assert.equal(approved.metadata.installmentTotal, 5);

  // waive → allowlist {decision, operatorProfileId} (sem parcelsa/motivo).
  const rejected = buildDamageDiscountRejectedAudit(
    { ...tainted, decision: "waive" } as never,
    damageId,
  );
  assert.equal(rejected.action, "damage.discount_rejected");
  assert.equal(rejected.resourceType, "damage");
  assert.equal(rejected.resourceId, damageId);
  assert.equal(rejected.outcome, "success");
  assert.equal(rejected.severity, "critical");
  assert.deepEqual(
    Object.keys(rejected.metadata).sort(),
    ["decision", "operatorProfileId"].sort(),
    "rejected expõe somente as 2 chaves permitidas",
  );
  assert.equal(rejected.metadata.decision, "waive");
});

// ---------- CA-14 · T-14: DTO do dano expõe a decisão, nunca tenantId nem ação ----------

test("[CA-14] DTO do dano expõe a decisão sem tenantId nem ação", () => {
  const decidedBy = randomUUID();
  const decidedAt = new Date("2026-12-01T12:00:00.000Z");
  const damage: Damage = {
    id: randomUUID(),
    tenantId: TENANT,
    vehicleId: VEHICLE_V,
    responsibleOperatorProfileId: randomUUID(),
    data: new Date("2026-06-01T10:00:00.000Z"),
    gravidade: "moderada",
    descricao: "Para-choque amassado",
    status: "em_tratativa",
    discountStatus: "approved",
    discountProposedAmount: 200,
    discountProposedInstallments: 4,
    discountProposedFirstDueDate: new Date("2027-01-10"),
    discountDecidedBy: decidedBy,
    discountDecidedAt: decidedAt,
    discountDecisionActionId: randomUUID(),
    tipo: "internal",
    custoEstimado: 250,
    custoReal: 300,
    isActive: true,
    createdBy: randomUUID(),
    updatedBy: randomUUID(),
    createdAt: new Date("2026-06-01T10:30:00.000Z"),
    updatedAt: new Date("2026-06-05T10:30:00.000Z"),
  };

  const forbidden = [
    "discountDecisionActionId",
    "discount_status",
    "decided_by",
    "tenantId",
    "tenant_id",
    "created_by",
    "updated_by",
  ];

  const dto = toDamageDto(damage);
  // A decisão é exposta (allowlist)…
  assert.equal(dto.discountStatus, "approved");
  assert.equal(dto.discountProposedAmount, 200);
  assert.equal(dto.discountProposedInstallments, 4);
  assert.equal(dto.discountProposedFirstDueDate, damage.discountProposedFirstDueDate!.toISOString());
  assert.equal(dto.discountDecidedBy, decidedBy);
  assert.equal(dto.discountDecidedAt, decidedAt.toISOString());
  assert.equal(dto.discountDecisionReason, null);
  // …mas a ação de auditoria e o tenant/colunas internas NUNCA saem (CA-14).
  for (const key of forbidden) {
    assert.ok(!(key in dto), `o DTO não pode expor ${key}`);
  }

  // A lista repete a MESMA allowlist (selo da linha, CA-16).
  const list = toDamageListDto({ items: [damage], total: 1, limit: 20, offset: 0 });
  const item = list.items[0];
  assert.equal(item.discountStatus, "approved");
  assert.equal(item.discountDecidedBy, decidedBy);
  assert.equal(item.discountDecisionReason, null);
  for (const key of forbidden) {
    assert.ok(!(key in item), `a lista não pode expor ${key}`);
  }
});
// ---------- CA-04 · T-04 (M-17): a decisão "cobrar" não lança acima do valor total do dano ----------

test("[CA-04] cobrar acima do valor total do dano → 422 responsible_amount_exceeds_total, sem débito", async () => {
  const { service, statementService, profileId } = await buildHarness();
  const created = await service.create(
    managerActor,
    baseBody({ custo_real: 300, responsible_operator_profile_id: profileId, responsible_amount: 250 }),
  );
  await assert.rejects(
    () =>
      service.decideDiscount(approverActor, created.id, {
        client_action_id: randomUUID(),
        decision: "charge",
        amount: 300.01,
        installment_total: 1,
        first_due_date: "2027-01-10",
      }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "responsible_amount_exceeds_total");
      return true;
    },
  );
  const after = await service.get(managerActor, created.id);
  assert.equal(after.discountStatus, "pending");
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 0);
});

// ---------- CA-11 · T-11 (M-11, memória): o dano de outra organização não existe para o ator ----------

test("[CA-11] decidir o dano de outra organização → 404 not_found, nada muda", async () => {
  const { service, statementService, profileId } = await buildHarness();
  const created = await service.create(
    managerActor,
    baseBody({ custo_real: 300, responsible_operator_profile_id: profileId, responsible_amount: 250 }),
  );
  const outsider: DamageActorContext = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["tenant_admin"],
    permissions: ["damages:approve_discount"],
  };
  await assert.rejects(
    () =>
      service.decideDiscount(outsider, created.id, {
        client_action_id: randomUUID(),
        decision: "charge",
        amount: 250,
        installment_total: 1,
        first_due_date: "2027-01-10",
      }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 404);
      assert.equal(err.reason, "not_found");
      return true;
    },
  );
  const after = await service.get(managerActor, created.id);
  assert.equal(after.discountStatus, "pending");
  assert.equal(after.discountDecisionActionId, undefined);
  assert.equal((await statementService.findActiveBySource(managerActor, "damage", created.id)).length, 0);
});
