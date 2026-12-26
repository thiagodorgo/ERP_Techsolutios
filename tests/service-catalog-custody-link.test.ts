import { exigenciasDoServico } from "./helpers/service-requirements.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// D-DONO-2312-CHAMADO-SERVICO-RECIBO — regras de negócio do campo "Abre custódia com o perfil"
// no cadastro de Serviços (modo memory, sem banco):
//   T-01 criação expõe custodyProfileId/Name no DTO e na lista;
//   T-02 só UM serviço ATIVO por organização abre custódia (2ª gravação → 409 nomeando o existente; desativar libera);
//   T-03 perfil de outra organização → recusado como inexistente (404); perfil desativado → recusado (422);
//   T-04 PATCH limpa a ligação (custodyProfileId null) e re-liga;
//   T-05 criar serviço INATIVO com ligação é permitido; REATIVAR quando outro ativo já abre custódia → recusado.

type CustodyLinkError = {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly details?: { readonly existingServiceName?: string };
};

async function seedProfile(
  repo: Awaited<ReturnType<typeof jurisdictionRepo>>,
  tenantId: string,
  name: string,
  active = true,
) {
  return repo.createProfile({
    tenantId,
    name,
    scope: "PUBLIC_AGREEMENT",
    ownerNotifDays: 10,
    noticeEdictDay: 30,
    auctionEligibleDay: 60,
    auctionEdictBusinessDays: 15,
    dailyModel: "ROLLING_24H",
    dailyCap: "SIX_MONTHS",
    releaseRequirements: [],
    active,
  });
}

async function jurisdictionRepo() {
  const { getMemoryJurisdictionRepositoryForTests } = await import(
    "../src/modules/jurisdiction/jurisdiction.service.js"
  );
  return getMemoryJurisdictionRepositoryForTests();
}

async function loadModules() {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, toServiceCatalogDto }, { resetJurisdictionRuntimeForTests }] =
    await Promise.all([
      import("../src/modules/service-catalog/index.js"),
      import("../src/modules/jurisdiction/index.js"),
    ]);
  return { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, toServiceCatalogDto, resetJurisdictionRuntimeForTests };
}

async function catchCustodyLinkError(action: () => Promise<unknown>): Promise<CustodyLinkError> {
  try {
    await action();
  } catch (error) {
    return error as CustodyLinkError;
  }
  assert.fail("esperava uma recusa, mas a operação concluiu");
}

function actor(tenantId: string, userId: string, permissions: readonly string[]) {
  return { tenantId, userId, roles: ["manager"], permissions } as never;
}

test("T-08: renomeação e desativação do perfil refletem nas leituras e não prendem serviço", async () => {
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, resetJurisdictionRuntimeForTests } = await loadModules();
  const jurisdiction = await jurisdictionRepo();
  const service = createMemoryServiceCatalogService();
  const tenant = randomUUID();
  const manager = actor(tenant, randomUUID(), ["service_catalog:read", "service_catalog:create", "service_catalog:update"]);
  try {
    const profile = await seedProfile(jurisdiction, tenant, "Nome anterior");
    const created = await service.create(manager, exigenciasDoServico({ name: "Guincho", custodyProfileId: profile.id }));
    await jurisdiction.updateProfile({ tenantId: tenant, profileId: profile.id, name: "Nome atualizado", active: false });
    assert.equal((await service.get(manager, created.id)).custodyProfileName, "Nome atualizado");
    assert.equal((await service.list(manager, {})).items[0]?.custodyProfileName, "Nome atualizado");
    assert.equal((await service.update(manager, created.id, { description: "Alterada" })).description, "Alterada");
    assert.equal((await service.update(manager, created.id, { custodyProfileId: profile.id })).custodyProfileId, profile.id);
    assert.equal((await service.update(manager, created.id, { isActive: false })).isActive, false);
    assert.equal((await service.update(manager, created.id, { isActive: true })).isActive, true);
    assert.equal((await service.update(manager, created.id, { custodyProfileId: null })).custodyProfileId, undefined);
    const error = await catchCustodyLinkError(() => service.update(manager, created.id, { custodyProfileId: profile.id }));
    assert.equal(error.reason, "custody_profile_inactive");
  } finally {
    resetServiceCatalogRuntimeForTests();
    resetJurisdictionRuntimeForTests();
  }
});

test("T-09: atualização concorrente em memória preserva ativação e recusa segundo vínculo", async () => {
  const { InMemoryServiceCatalogRepository } = await import("../src/modules/service-catalog/service-catalog.repository.js");
  const { resetJurisdictionRuntimeForTests } = await loadModules();
  const jurisdiction = await jurisdictionRepo();
  const repo = new InMemoryServiceCatalogRepository();
  const tenantId = randomUUID();
  const originalFind = jurisdiction.findProfileById;
  let resume!: () => void;
  let announce!: () => void;
  const held = new Promise<void>((resolve) => { announce = resolve; });
  const continueRead = new Promise<void>((resolve) => { resume = resolve; });
  try {
    const profile = await seedProfile(jurisdiction, tenantId, "Perfil");
    const a = await repo.create({ tenantId, name: "Serviço A", requiresDestination: false, status: "active", isActive: false });
    let holdFirst = true;
    jurisdiction.findProfileById = async (tenant, id) => {
      const result = await originalFind.call(jurisdiction, tenant, id);
      if (holdFirst) { holdFirst = false; announce(); await continueRead; }
      return result;
    };
    const link = repo.update({ tenantId, serviceId: a.id, custodyProfileId: profile.id });
    await held;
    const activate = repo.update({ tenantId, serviceId: a.id, isActive: true });
    // Um turno de eventos drena as microtarefas sem espera por tempo: ou a ativação já
    // terminou, ou está enfileirada atrás da operação que segura a leitura do perfil.
    const finished = await Promise.race([
      activate.then(() => true),
      new Promise<false>((resolve) => setImmediate(() => resolve(false))),
    ]);
    let second: PromiseSettledResult<unknown> | undefined;
    if (finished) {
      [second] = await Promise.allSettled([repo.create({ tenantId, name: "Serviço B", requiresDestination: false, status: "active", custodyProfileId: profile.id })]);
    }
    resume();
    await link;
    await activate;
    if (!finished) {
      [second] = await Promise.allSettled([repo.create({ tenantId, name: "Serviço B", requiresDestination: false, status: "active", custodyProfileId: profile.id })]);
    }
    assert.equal((await repo.findById(tenantId, a.id))?.isActive, true, "ativação confirmada não pode ser perdida");
    assert.equal(second?.status, "rejected");
    if (second?.status === "rejected") assert.equal((second.reason as CustodyLinkError).reason, "custody_profile_already_linked");
    const list = await repo.list({ tenantId, limit: 20, offset: 0 });
    assert.equal(list.items.filter((service) => service.isActive && service.custodyProfileId).length, 1);
  } finally {
    resume();
    jurisdiction.findProfileById = originalFind;
    resetJurisdictionRuntimeForTests();
  }
});

test("T-01: criação com custodyProfileId expõe a ligação no DTO e na lista", async () => {
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, toServiceCatalogDto, resetJurisdictionRuntimeForTests } =
    await loadModules();
  const jurisdiction = await jurisdictionRepo();
  const service = createMemoryServiceCatalogService();
  const tenant = randomUUID();
  const manager = actor(tenant, randomUUID(), ["service_catalog:read", "service_catalog:create", "service_catalog:update"]);

  try {
    const profile = await seedProfile(jurisdiction, tenant, "Convênio municipal");
    const created = await service.create(manager, exigenciasDoServico({
      name: "Guincho leve",
      custodyProfileId: profile.id,
    }));

    assert.equal(created.custodyProfileId, profile.id);
    assert.equal(created.custodyProfileName, "Convênio municipal");

    const dto = toServiceCatalogDto(created) as unknown as { custodyProfileId: string | null; custodyProfileName: string | null };
    assert.equal(dto.custodyProfileId, profile.id);
    assert.equal(dto.custodyProfileName, "Convênio municipal");

    const list = await service.list(manager, { limit: "20" });
    const item = list.items.find((entry) => entry.id === created.id);
    assert.equal(item?.custodyProfileId, profile.id);
    assert.equal(item?.custodyProfileName, "Convênio municipal");
  } finally {
    resetServiceCatalogRuntimeForTests();
    resetJurisdictionRuntimeForTests();
  }
});

test("T-02: só UM serviço ATIVO abre custódia; desativar libera a ligação", async () => {
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, resetJurisdictionRuntimeForTests } = await loadModules();
  const jurisdiction = await jurisdictionRepo();
  const service = createMemoryServiceCatalogService();
  const tenant = randomUUID();
  const manager = actor(tenant, randomUUID(), ["service_catalog:read", "service_catalog:create", "service_catalog:update"]);

  try {
    const profile = await seedProfile(jurisdiction, tenant, "Convênio municipal");
    const first = await service.create(manager, exigenciasDoServico({ name: "Guincho leve", custodyProfileId: profile.id }));

    const error = await catchCustodyLinkError(() =>
      service.create(manager, exigenciasDoServico({ name: "Guincho pesado", custodyProfileId: profile.id })),
    );
    assert.equal(error.statusCode, 409);
    assert.equal(error.reason, "custody_profile_already_linked");
    assert.equal(error.details?.existingServiceName, "Guincho leve");

    // Desativar o primeiro libera a ligação: outro serviço ativo pode assumir.
    await service.update(manager, first.id, { isActive: false });
    const second = await service.create(manager, exigenciasDoServico({ name: "Guincho pesado", custodyProfileId: profile.id }));
    assert.equal(second.custodyProfileId, profile.id);
  } finally {
    resetServiceCatalogRuntimeForTests();
    resetJurisdictionRuntimeForTests();
  }
});

test("T-03: perfil de outra organização é inexistente (404); perfil desativado é recusado (422)", async () => {
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, resetJurisdictionRuntimeForTests } = await loadModules();
  const jurisdiction = await jurisdictionRepo();
  const service = createMemoryServiceCatalogService();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const managerA = actor(tenantA, randomUUID(), ["service_catalog:create"]);

  try {
    const foreignProfile = await seedProfile(jurisdiction, tenantB, "Perfil de B");
    const foreign = await catchCustodyLinkError(() =>
      service.create(managerA, exigenciasDoServico({ name: "Guincho", custodyProfileId: foreignProfile.id })),
    );
    assert.equal(foreign.statusCode, 404);
    assert.equal(foreign.reason === "not_found", true);

    const inactiveProfile = await seedProfile(jurisdiction, tenantA, "Perfil desativado", false);
    const inactive = await catchCustodyLinkError(() =>
      service.create(managerA, exigenciasDoServico({ name: "Guincho", custodyProfileId: inactiveProfile.id })),
    );
    assert.equal(inactive.statusCode, 422);
    assert.equal(inactive.reason, "custody_profile_inactive");
  } finally {
    resetServiceCatalogRuntimeForTests();
    resetJurisdictionRuntimeForTests();
  }
});

test("T-04: PATCH limpa a ligação e re-liga a outro perfil", async () => {
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, resetJurisdictionRuntimeForTests } = await loadModules();
  const jurisdiction = await jurisdictionRepo();
  const service = createMemoryServiceCatalogService();
  const tenant = randomUUID();
  const manager = actor(tenant, randomUUID(), ["service_catalog:read", "service_catalog:create", "service_catalog:update"]);

  try {
    const profileA = await seedProfile(jurisdiction, tenant, "Convênio municipal");
    const profileB = await seedProfile(jurisdiction, tenant, "Contrato privado");
    const created = await service.create(manager, exigenciasDoServico({ name: "Guincho", custodyProfileId: profileA.id }));

    const cleared = await service.update(manager, created.id, { custodyProfileId: null });
    assert.equal(cleared.custodyProfileId, undefined);
    assert.equal(cleared.custodyProfileName, undefined);

    const relinked = await service.update(manager, created.id, { custodyProfileId: profileB.id });
    assert.equal(relinked.custodyProfileId, profileB.id);
    assert.equal(relinked.custodyProfileName, "Contrato privado");
  } finally {
    resetServiceCatalogRuntimeForTests();
    resetJurisdictionRuntimeForTests();
  }
});

test("T-05: serviço INATIVO pode guardar a ligação; REATIVAR quando outro ativo já abre custódia é recusado", async () => {
  const { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests, resetJurisdictionRuntimeForTests } = await loadModules();
  const jurisdiction = await jurisdictionRepo();
  const service = createMemoryServiceCatalogService();
  const tenant = randomUUID();
  const manager = actor(tenant, randomUUID(), ["service_catalog:read", "service_catalog:create", "service_catalog:update"]);

  try {
    const profile = await seedProfile(jurisdiction, tenant, "Convênio municipal");
    await service.create(manager, exigenciasDoServico({ name: "Guincho leve", custodyProfileId: profile.id }));

    // Criar um serviço INATIVO com a mesma ligação é permitido (a regra vale para o ativo).
    const inactive = await service.create(manager, exigenciasDoServico({
      name: "Guincho pesado",
      custodyProfileId: profile.id,
      isActive: false,
    }));
    assert.equal(inactive.isActive, false);
    assert.equal(inactive.custodyProfileId, profile.id);

    // Reativar esbarra no serviço ativo que já abre custódia.
    const error = await catchCustodyLinkError(() => service.update(manager, inactive.id, { isActive: true }));
    assert.equal(error.statusCode, 409);
    assert.equal(error.reason, "custody_profile_already_linked");
    assert.equal(error.details?.existingServiceName, "Guincho leve");
  } finally {
    resetServiceCatalogRuntimeForTests();
    resetJurisdictionRuntimeForTests();
  }
});