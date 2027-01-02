import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-FECHA-PATIO-RENAJUD (F1) — a trava do Renajud no PostgreSQL. A regra mora no banco (dois gatilhos, em
// `impound_processes` e em `yard_spots`): vale para rota, função ou SQL cru. Tudo roda com papel efêmero
// NOSUPERUSER NOBYPASSRLS, em organizações novas, e sem depender de semente (banco só migrado basta).
// Todo caso confere o MOTIVO da recusa, nunca só "deu erro": o banco recusaria mesmo sem a guarda do código.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { Prisma } from "@prisma/client";

import type { ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { buildApplicationName, captureSettled, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import type { EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit, exitAuthorization, judicialMandado } from "./helpers/exit-authorization.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const baseUrl = process.env.DATABASE_URL;

if (!baseUrl) {
  test("b-fecha-patio-renajud-db exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const APPLICATION = buildApplicationName("renajud");
  const url = withApplicationName(baseUrl, APPLICATION);
  process.env.DATABASE_URL = url;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { PrismaReleaseRepository, RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
  const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { ReleaseService } = await import("../src/modules/release/release.service.js");
  const { SAIDA_POR_STATUS } = await import("../src/modules/impound/impound-renajud.js");
  // B-RECICLAGEM-DIRETA-DESLIGA: a reciclagem nasce desligada; os casos do Renajud a ligam para provar o código guardado.
  const { env } = await import("../src/config/env.js");
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  env.AUCTION_DIRECT_RECYCLING_ENABLED = true;

  const admin = createPrismaClient(url);
  let role: EphemeralRole;
  const tenants: string[] = [];

  before(async () => {
    role = await createEphemeralRole(admin, url);
  });

  after(async () => {
    try {
      await role?.drop();
      const { prisma } = await import("../src/database/prisma.js");
      await prisma.$disconnect();
      for (const tenantId of tenants) await dropOrganization(tenantId);
    } finally {
      await admin.$disconnect();
    }
  });

  // Limpeza escopada às organizações desta suíte. `replica` só para apagar os livros imutáveis (cadeia, saídas).
  async function dropOrganization(tenantId: string): Promise<void> {
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const table of [
        "release_requirement_checks", "impound_releases", "process_charges", "process_exits", "impound_void_actions", "impound_holds",
        "impound_outbox_events", "custody_events", "auction_attempts", "auction_edicts", "process_legal_restrictions", "yard_spots", "yard_areas",
        "impound_processes", "user_permission_grants", "user_role_assignments", "user_access_scopes", "yards", "branches", "jurisdiction_profiles", "audit_logs", "users", "impound_process_documents", "service_catalog", "price_tables", "tariffs",
      ]) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
      // Neste teardown o Postgres não executa a cascata das FKs. Limpa o vínculo antes do papel.
      const roles = await tx.role.findMany({ where: { tenant_id: tenantId }, select: { id: true } });
      const roleIds = roles.map(({ id }) => id);
      await tx.rolePermission.deleteMany({ where: { role_id: { in: roleIds } } });
      await tx.role.deleteMany({ where: { tenant_id: tenantId } });
      assert.equal(await tx.rolePermission.count({ where: { role_id: { in: roleIds } } }), 0);
      await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
    }, { timeout: 60_000 });
  }

  // ── sementes ─────────────────────────────────────────────────────────────────────────────────────────────────
  type YardSeed = { readonly yardId: string; readonly spots: readonly string[] };
  type Organization = { readonly tenantId: string; readonly profileId: string; readonly userId: string };

  async function organization(): Promise<Organization> {
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: `Organização Renajud ${suffix}`, slug: `renajud-${suffix}` } });
    tenants.push(tenant.id);
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Operador", email: `renajud-${suffix}@example.invalid` } });
    return { tenantId: tenant.id, profileId: profile.id, userId: user.id };
  }

  async function yard(org: Organization): Promise<YardSeed> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, org.tenantId);
    const created = await admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: branchId, name: `Pátio ${randomUUID().slice(0, 8)}`, address: "Rua X, 1" } });
    const area = await admin.yardArea.create({ data: { tenant_id: org.tenantId, yard_id: created.id, kind: "BLOCK", name: "Q1" } });
    const spots: string[] = [];
    for (const code of ["S1", "S2", "S3"]) {
      spots.push((await admin.yardSpot.create({ data: { tenant_id: org.tenantId, area_id: area.id, code } })).id);
    }
    return { yardId: created.id, spots };
  }

  const ENTERED = new Date(Date.now() - 3 * 86_400_000);
  const FROZEN = new Date(Date.now() - 2 * 86_400_000);
  async function processIn(org: Organization, status: ImpoundStatus, yardId?: string, enteredAt = ENTERED): Promise<string> {
    const row = await admin.impoundProcess.create({ data: {
      tenant_id: org.tenantId, profile_id: org.profileId, yard_id: yardId ?? null, origin_authority: "Autoridade",
      vehicle_plate: "ABC1D23", status, entered_at: enteredAt, ...(status === "RELEASE_IN_PROGRESS" ? { frozen_at: FROZEN } : {}),
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    return row.id;
  }

  /** `clock_timestamp()` do próprio banco: a hora da regra é a do servidor, não a do Node. */
  async function renajud(org: Organization, processId: string, validity: "ativo" | "encerrado" | "futuro" = "ativo"): Promise<void> {
    const [from, to] = { ativo: ["-1 day", null], encerrado: ["-2 days", "-1 day"], futuro: ["1 day", null] }[validity] as [string, string | null];
    await admin.$executeRaw`
      INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, 'RENAJUD', 'Restrição de trânsito', 'MANUAL',
              clock_timestamp() + ${from}::interval, clock_timestamp() + ${to}::interval, ${to === null ? null : "Baixa"})`;
  }

  async function releaseFor(org: Organization, processId: string, kind: "STANDARD" | "FOR_REPAIR"): Promise<string> {
    const row = await admin.impoundRelease.create({ data: {
      tenant_id: org.tenantId, process_id: processId, kind, status: "AUTHORIZED", recipient_name: "Quem Retira", recipient_phone: "11987654321", recipient_street: "Rua Um",
      authority_approved_by: org.userId, authority_approved_at: new Date(),
      ...(kind === "FOR_REPAIR" ? { repair_deadline: new Date(Date.now() + 20 * 86_400_000) } : {}),
    } });
    return row.id;
  }

  /** Processo pronto para consumar: liberação autorizada e livro quitado. */
  async function readyToConsume(org: Organization) {
    const processId = await processIn(org, "RELEASE_IN_PROGRESS");
    const releaseId = await releaseFor(org, processId, "STANDARD");
    await admin.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, 'REMOVAL', 1, 150.00, 150.00, now())`;
    return { processId, consume: {
      tenantId: org.tenantId, processId, releaseId, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "150.00", overAccruedDailyIds: [],
      eventPayload: { event: "RELEASE", releaseId, settledTotal: "150.00" }, occurredAt: new Date(),
      chargeBasis: { expectedDailyCount: 0, enteredAt: ENTERED, frozenAt: FROZEN },
    } as const };
  }

  async function sale(org: Organization, processId: string, round: number, outcome: "SOLD" | "NO_PAYMENT", recordedBy: string | null = org.userId): Promise<void> {
    await admin.auctionAttempt.create({ data: {
      tenant_id: org.tenantId, process_id: processId, round_number: round, outcome, recorded_by: recordedBy,
      ...(outcome === "SOLD" ? { winner_ref: "Arrematante 1", sold_amount: "100.00", sale_note_reference: "NOTA-1" } : { defaulted_sale_round: round - 1 }),
    } });
  }

  // ── leituras ─────────────────────────────────────────────────────────────────────────────────────────────────
  const processRow = async (id: string) => {
    const row = await admin.impoundProcess.findUniqueOrThrow({ where: { id } });
    return { status: row.status, yardId: row.yard_id };
  };
  const spotRow = async (id: string) => {
    const row = await admin.yardSpot.findUniqueOrThrow({ where: { id } });
    return { status: row.status, processId: row.current_process_id };
  };
  async function outcomeOf(work: Promise<unknown>): Promise<string> {
    try {
      await work;
      return "passou";
    } catch (error) {
      const e = error as { reason?: string; statusCode?: number; message?: string };
      return e.reason ? `${e.statusCode} ${e.reason}` : `erro cru: ${String(e.message).slice(-300)}`;
    }
  }
  const impound = () => new RlsPrismaImpoundRepository(role.client);
  const releases = () => new RlsPrismaReleaseRepository(role.client);
  const assign = (org: Organization, processId: string, spotId: string) =>
    outcomeOf(impound().assignSpotAtomic({ tenantId: org.tenantId, processId, spotId, occurredAt: new Date() }));
  const move = (org: Organization, processId: string, fromSpotId: string, toSpotId: string) =>
    outcomeOf(impound().moveSpotAtomic({ tenantId: org.tenantId, processId, fromSpotId, toSpotId, occurredAt: new Date() }));
  const vacate = (org: Organization, processId: string, spotId: string) =>
    outcomeOf(impound().vacateSpotAtomic({ tenantId: org.tenantId, processId, spotId, occurredAt: new Date() }));
  /** A saída relê, sob a trava, o alcance de quem autoriza: só quem passa por ela recebe a organização inteira. */
  const reachAll = (org: Organization) => admin.$executeRaw`
    INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
    VALUES (${org.tenantId}::uuid, ${org.userId}::uuid, 'ORGANIZATION', ${org.userId}::uuid, ${org.userId}::uuid) ON CONFLICT DO NOTHING`;
  const otherDestination = async (org: Organization, processId: string) => {
    await reachAll(org);
    const authorization = await exitAuthorization({ tenantId: org.tenantId }, processId, admin);
    return outcomeOf(impound().performOtherDestinationExit({
      tenantId: org.tenantId, processId, destinationType: "OTHER", exitAt: new Date(), recordedAt: new Date(), reason: "Retirada documentada", actorId: org.userId, authorization,
    }));
  };

  const RELEASE = "409 release_renajud_active";
  const EXIT = "409 exit_blocked_by_renajud";
  const RECYCLING = "409 recycling_blocked_by_renajud";
  const VOID = "409 void_blocked_by_renajud";

  // ── testes ───────────────────────────────────────────────────────────────────────────────────────────────────
  test("RENAJUD-05 -db: Renajud de outra organização não trava; outro pátio e outra organização dão 404 antes da trava", async () => {
    const [A, B] = [await organization(), await organization()];
    const [P1, P2, PB] = [await yard(A), await yard(A), await yard(B)];
    const [free, neighbour, otherYard, foreign] = [
      await processIn(A, "ACTIVE_CUSTODY", P1.yardId, new Date()), await processIn(A, "ACTIVE_CUSTODY", P1.yardId),
      await processIn(A, "ACTIVE_CUSTODY", P2.yardId), await processIn(B, "ACTIVE_CUSTODY", PB.yardId),
    ];
    for (const [org, id] of [[A, neighbour], [A, otherYard], [B, foreign]] as const) await renajud(org, id);
    const chargeState = { nDueNow: 0, persistedDailyCount: 0, nAccrueAtFreeze: 0, settledTotal: "0.00", overAccruedDailyIds: [] };
    const service = new ReleaseService(
      releases(), impound(), (async () => chargeState) as never, (async () => ({ accrued: 0, skipped: 0, errors: 0 })) as never, undefined,
      { accessScopes: { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: P1.yardId }] } } as never,
    );
    const actor = { tenantId: A.tenantId, userId: A.userId };
    const NOT_FOUND = "404 process_not_found";
    assert.equal(await outcomeOf(service.start(actor, foreign, {})), NOT_FOUND, "processo de outra organização");
    assert.equal(await outcomeOf(service.start(actor, randomUUID(), {})), NOT_FOUND, "processo inexistente");
    assert.equal(await outcomeOf(service.start(actor, otherYard, {})), NOT_FOUND, "pátio fora do acesso, com Renajud");
    assert.equal(await outcomeOf(service.start(actor, neighbour, {})), RELEASE, "controle: este tem Renajud");
    assert.equal(await outcomeOf(service.start(actor, free, { ...recipientForStart })), "passou", "Renajud da organização B e do vizinho não travam");
    assert.equal((await processRow(free)).status, "RELEASE_IN_PROGRESS");
  });

  test("RENAJUD-06 -db: Renajud confirmado antes do FOR UPDATE impede a consumação; inserção concorrente espera o lock", async () => {
    const org = await organization();
    // (a) chamando o repositório direto (sem a conferência do serviço).
    const blocked = await readyToConsume(org);
    await renajud(org, blocked.processId);
    assert.equal(await outcomeOf(releases().consumeReleaseAtomic(blocked.consume)), RELEASE);
    assert.equal((await processRow(blocked.processId)).status, "RELEASE_IN_PROGRESS");

    // As outras três portas atômicas da liberação, também sem o serviço.
    const custody = await processIn(org, "ACTIVE_CUSTODY");
    const repair = await processIn(org, "ACTIVE_CUSTODY");
    const repairReleaseId = await releaseFor(org, repair, "FOR_REPAIR");
    await renajud(org, custody);
    await renajud(org, repair);
    assert.equal(await outcomeOf(releases().startReleaseAtomic({
      tenantId: org.tenantId, processId: custody, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: new Date(),
      chargeBasis: { expectedDailyCount: 0, enteredAt: ENTERED, frozenAt: new Date() },
    })), RELEASE, "abrir");
    assert.equal(await outcomeOf(releases().startForRepairDossier({
      tenantId: org.tenantId, processId: custody, expectedStatus: "ACTIVE_CUSTODY", repairDeadline: new Date(Date.now() + 86_400_000),
    })), RELEASE, "montar o dossiê de reparo");
    assert.equal(await outcomeOf(releases().exitForRepairAtomic({
      tenantId: org.tenantId, processId: repair, releaseId: repairReleaseId, expectedFrom: "ACTIVE_CUSTODY", occurredAt: new Date(),
    })), RELEASE, "sair para reparo");

    // (b) a consumação segura o processo; o Renajud gravado ao mesmo tempo espera e só entra depois dela.
    const racing = await readyToConsume(org);
    let insertion: ReturnType<typeof captureSettled<void>> | undefined;
    await withTenantRls(role.client, org.tenantId, async (tx) => {
      await new PrismaReleaseRepository(tx).consumeReleaseAtomic(racing.consume);
      insertion = captureSettled(renajud(org, racing.processId));
      await waitForOwnBlockedStatement(admin, { applicationName: APPLICATION, fragment: "INSERT INTO process_legal_restrictions", label: "o Renajud espera a consumação" });
    });
    assert.equal((await insertion!).status, "fulfilled");
    assert.equal((await processRow(racing.processId)).status, "RELEASED");
  });

  test("RENAJUD-13 -db: saída para outro destino e as duas reciclagens recusam dentro da transação; Renajud de outra organização não trava", async () => {
    const [A, B] = [await organization(), await organization()];
    const auction = new RlsPrismaAuctionRepository(role.client);
    const basis = { expectedDailyCount: 0, enteredAt: ENTERED, frozenAt: null };
    const scrap = (org: Organization, processId: string) => outcomeOf(auction.reclassifyScrapAtomic({
      tenantId: org.tenantId, processId, expectedFrom: "AUCTION_ELIGIBLE", maxAttempts: 2, chargeBasis: basis, occurredAt: new Date(),
    } as Parameters<typeof auction.reclassifyScrapAtomic>[0]));
    const unrecoverable = (org: Organization, processId: string) => outcomeOf(auction.reclassifyUnrecoverableAtomic({
      tenantId: org.tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", chargeBasis: basis, occurredAt: new Date(),
    } as Parameters<typeof auction.reclassifyUnrecoverableAtomic>[0]));

    for (const [status, run, reason] of [
      ["ACTIVE_CUSTODY", otherDestination, EXIT], ["AUCTION_ELIGIBLE", scrap, RECYCLING], ["ACTIVE_CUSTODY", unrecoverable, RECYCLING],
    ] as const) {
      const blocked = await processIn(A, status);
      await renajud(A, blocked);
      assert.equal(await run(A, blocked), reason);
      assert.equal((await processRow(blocked)).status, status, "nada mudou");
      const free = await processIn(B, status);
      assert.ok(!(await run(B, free)).includes("renajud"), "o Renajud da organização A não trava a B");
    }
  });

  test("RENAJUD-12 -db: reciclagem recusada por Renajud não descongela, não lança diária e não escreve na cadeia", async () => {
    const org = await organization();
    await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: org.tenantId, name: "Diária" } });
    const table = await admin.priceTable.create({ data: { tenant_id: org.tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: {
      tenant_id: org.tenantId, price_table_id: table.id, service_catalog_id: catalog.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL",
      origin: "test", status: "active", is_active: true,
    } });
    await admin.jurisdictionProfile.update({ where: { id: org.profileId }, data: { daily_service_catalog_id: catalog.id } });
    // Congelado de verdade e com diária vencida: é o que a recusa não pode mexer.
    const frozen = async (status: "ACTIVE_CUSTODY" | "AUCTION_ELIGIBLE"): Promise<string> => {
      const id = await processIn(org, status);
      await admin.impoundProcess.update({ where: { id }, data: { frozen_at: FROZEN, regime_daily_service_catalog_id: catalog.id, ...(status === "ACTIVE_CUSTODY" ? { entered_at: new Date(Date.now() - 370 * 86_400_000) } : {}) } });
      if (status === "AUCTION_ELIGIBLE") for (const round of [1, 2]) {
        await admin.auctionEdict.create({ data: {
          tenant_id: org.tenantId, process_id: id, round_number: round, classification: "SCRAP", edict_reference: `EDITAL-${round}`,
          published_at: new Date(), business_days: 15, status: "CLOSED",
        } });
        await admin.auctionAttempt.create({ data: { tenant_id: org.tenantId, process_id: id, round_number: round, outcome: "DESERTED" } });
      }
      return id;
    };
    const state = async (id: string) => {
      const row = await admin.impoundProcess.findUniqueOrThrow({ where: { id } });
      return {
        status: row.status, frozenAt: row.frozen_at?.toISOString(), chainHead: row.custody_seq_head,
        events: await admin.custodyEvent.count({ where: { tenant_id: org.tenantId, process_id: id } }),
        charges: (await admin.processCharge.findMany({ where: { tenant_id: org.tenantId, process_id: id } })).map((charge) => charge.kind),
      };
    };
    const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
    const service = await createDefaultAuctionService();
    const actor = { tenantId: org.tenantId, userId: org.userId };
    const scrap = (id: string) => outcomeOf(service.reclassifyScrap(actor, id));
    const unrecoverable = (id: string) => outcomeOf(service.reclassifyUnrecoverable(actor, id, { legal_basis: "OVER_ONE_YEAR", classification: "UNRECOVERABLE", reason: "Laudo de inservibilidade" }));
    for (const [status, run] of [["AUCTION_ELIGIBLE", scrap], ["ACTIVE_CUSTODY", unrecoverable]] as const) {
      const blocked = await frozen(status);
      await renajud(org, blocked);
      const before = await state(blocked);
      assert.equal(await run(blocked), RECYCLING, status);
      assert.deepEqual(await state(blocked), before, `${status}: a recusa não deixa efeito`);

      const control = await frozen(status);
      if (status === "ACTIVE_CUSTODY") await admin.processNotification.create({ data: { tenant_id: org.tenantId, process_id: control, kind: "OWNER_INITIAL", status: "WAIVED", reason: "Dispensa documentada para o cenário", due_at: new Date() } });
      assert.equal(await run(control), "passou", `${status}: o mesmo arranjo, sem Renajud, recicla`);
      const after = await state(control);
      assert.ok(after.charges.includes("DAILY") && after.frozenAt !== FROZEN.toISOString(), `${status}: e aí sim lança diária e troca o congelamento`);
    }
  });

  // B-RECICLAGEM-DIRETA-DESLIGA (T-06) — com a chave no padrão (desligada), nada chega ao banco. O serviço roda sobre o papel
  // sem atalho; a permissão é provada com sessão de verdade, perfil e negação gravados no banco.
  test("reciclagem desligada nao toca no banco", async () => {
    const [flags] = await role.client.$queryRaw<Array<{ super: boolean; bypass: boolean }>>`
      SELECT rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(flags, { super: false, bypass: false }, "papel sem atalho");

    const [A, B] = [await organization(), await organization()];
    await admin.tenant.updateMany({ where: { id: { in: [A.tenantId, B.tenantId] } }, data: { modules: ["dashboard", "patios", "impound", "finance"] } });
    const [P1, P2, PB] = [await yard(A), await yard(A), await yard(B)];
    await admin.userAccessScope.create({ data: { tenant_id: A.tenantId, user_id: A.userId, scope_type: "YARD", yard_id: P1.yardId, created_by: A.userId, updated_by: A.userId } });
    for (const org of [A, B]) {
      const catalog = await admin.serviceCatalog.create({ data: { tenant_id: org.tenantId, name: "Diária" } });
      const table = await admin.priceTable.create({ data: { tenant_id: org.tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
      await admin.tariff.create({ data: {
        tenant_id: org.tenantId, price_table_id: table.id, service_catalog_id: catalog.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL",
        origin: "test", status: "active", is_active: true,
      } });
      await admin.jurisdictionProfile.update({ where: { id: org.profileId }, data: { daily_service_catalog_id: catalog.id } });
    }
    // Congelado pelo sistema antigo e com diária vencida: reciclar descongelaria e lançaria.
    const seeded = async (org: Organization, yardId: string, status: "ACTIVE_CUSTODY" | "AUCTION_ELIGIBLE"): Promise<string> => {
      const id = await processIn(org, status, yardId);
      const profile = await admin.jurisdictionProfile.findUniqueOrThrow({ where: { id: org.profileId } });
      await admin.impoundProcess.update({ where: { id }, data: { frozen_at: FROZEN, regime_daily_service_catalog_id: profile.daily_service_catalog_id } });
      if (status === "AUCTION_ELIGIBLE") for (const round of [1, 2]) {
        await admin.auctionEdict.create({ data: {
          tenant_id: org.tenantId, process_id: id, round_number: round, classification: "SCRAP", edict_reference: `EDITAL-${round}`,
          published_at: new Date(), business_days: 15, status: "CLOSED",
        } });
        await admin.auctionAttempt.create({ data: { tenant_id: org.tenantId, process_id: id, round_number: round, outcome: "DESERTED" } });
      }
      return id;
    };
    const places = { "próprio pátio": [A, P1.yardId], "outro pátio": [A, P2.yardId], "outra organização": [B, PB.yardId] } as const;
    const vehicles: Array<{ label: string; id: string; act: "scrap" | "unrecoverable" }> = [];
    for (const [label, [org, yardId]] of Object.entries(places)) {
      vehicles.push({ label, act: "unrecoverable", id: await seeded(org, yardId, "ACTIVE_CUSTODY") });
      vehicles.push({ label, act: "scrap", id: await seeded(org, yardId, "AUCTION_ELIGIBLE") });
    }
    /** Linhas inteiras do processo, das cobranças, da cadeia, do leilão e das saídas, como estão gravadas. */
    const rows = async (): Promise<unknown> => {
      const found: Record<string, unknown> = {};
      for (const [table, key] of [["impound_processes", "id"], ["process_charges", "process_id"], ["custody_events", "process_id"], ["auction_edicts", "process_id"], ["auction_attempts", "process_id"], ["process_exits", "process_id"]] as const) {
        found[table] = await admin.$queryRawUnsafe(`SELECT to_jsonb(t) AS row FROM "${table}" t WHERE t.${key} = ANY($1::uuid[]) ORDER BY t.id`, vehicles.map(({ id }) => id));
      }
      return found;
    };

    const { AuctionService } = await import("../src/modules/auction/auction.service.js");
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { createResolveTariff } = await import("../src/modules/tariffs/tariff-resolution.js");
    const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
    const charge = new ChargeService(new RlsPrismaChargeRepository(role.client), await createResolveTariff());
    const service = new AuctionService(
      new RlsPrismaAuctionRepository(role.client), impound(), async () => undefined, async () => [],
      async () => ({ valid: true }) as never, (tenantId, processId) => releases().hasActiveRelease(tenantId, processId),
      (tenantId, processId, now, actorId) => charge.accrueProcess(tenantId, processId, now, actorId),
      (tenantId, processId, now) => charge.getReleaseChargeState(tenantId, processId, now),
      async () => true, async () => true, undefined, new RlsUserAccessScopeRepository(role.client),
    );
    const actor = { tenantId: A.tenantId, userId: A.userId };
    const DISABLED = "409 direct_recycling_disabled";
    const run = (act: "scrap" | "unrecoverable", id: string) => outcomeOf(act === "scrap"
      ? service.reclassifyScrap(actor, id) : service.reclassifyUnrecoverable(actor, id, { legal_basis: "OVER_ONE_YEAR", classification: "UNRECOVERABLE", reason: "Laudo de inservibilidade" }));

    // A sessão de verdade: perfil do Operador e da Consulta e negação individual, lidos do banco.
    const { createApp } = await import("../src/app.js");
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const { ensurePermission } = await import("./helpers/db-permissions.js");
    // Banco só migrado: `impound:transition` do Operador vem do provisionamento do deploy (db:provision-rbac), aditivo.
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const operatorRole = await admin.role.findFirstOrThrow({ where: { tenant_id: null, key: "legacy_yard_operator" } });
    for (const key of ["impound:read", "impound:transition", "auction:manage"] as const) {
      assert.ok((ROLE_PERMISSIONS.legacy_yard_operator as readonly string[]).includes(key), `o catálogo dá ${key} ao Operador`);
      const { id: permission_id } = await ensurePermission(admin as never, key);
      await admin.rolePermission.createMany({ data: [{ role_id: operatorRole.id, permission_id }], skipDuplicates: true });
    }
    const session = async (roleKey: string, denied?: string, yardId?: string): Promise<string> => {
      const email = `reciclagem-${randomUUID()}@example.invalid`;
      const user = await admin.user.create({ data: { tenant_id: A.tenantId, name: roleKey, email, status: "active" } });
      const { id: role_id } = await admin.role.findFirstOrThrow({ where: { tenant_id: null, key: roleKey } });
      await admin.userRoleAssignment.create({ data: { tenant_id: A.tenantId, user_id: user.id, role_id } });
      await admin.userAccessScope.create({ data: { tenant_id: A.tenantId, user_id: user.id, ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }), created_by: user.id, updated_by: user.id } });
      if (denied) await admin.userPermissionGrant.create({ data: {
        tenant_id: A.tenantId, user_id: user.id, permission_id: (await ensurePermission(admin as never, denied)).id, effect: "deny",
        starts_at: new Date(Date.now() - 3_600_000), reason: "Negação individual do teste", created_by: user.id, updated_by: user.id,
      } });
      return signAccessToken({ user_id: user.id, tenant_id: A.tenantId, email, roles: [roleKey] });
    };
    const tokens = { operador: await session("legacy_yard_operator"), "operador sem mudar situação": await session("legacy_yard_operator", "impound:transition"), consulta: await session("legacy_consultation"), "operador de um pátio": await session("legacy_yard_operator", undefined, P1.yardId) };

    const server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    const chave = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
    const chaveReciclagem = env.AUCTION_DIRECT_RECYCLING_ENABLED;
    env.AUCTION_DIRECT_RECYCLING_ENABLED = false;
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = (await import("../src/config/env.js")).envSchema.parse({}).AUCTION_INTERNAL_CONDUCT_ENABLED; // o padrão do servidor
    try {
      if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
      const before = await rows();
      const answers: Record<string, string> = {};
      for (const { label, act, id } of vehicles) answers[`${label} · ${act}`] = await run(act, id);
      assert.deepEqual(answers, Object.fromEntries(vehicles.map(({ label, act }) => [`${label} · ${act}`, DISABLED])), "a mesma recusa em qualquer lugar");
      assert.deepEqual(await rows(), before, "processo, cobranças, cadeia e leilão idênticos");

      const own = vehicles[0]!.id;
      const http: Record<string, string[]> = {};
      for (const [who, token] of Object.entries(tokens)) {
        http[who] = [];
        for (const [action, body] of [["reclassify-unrecoverable", { classification: "UNRECOVERABLE", reason: "Laudo" }], ["reclassify-scrap", {}]] as const) {
          const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${own}/auction/${action}`, {
            method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/patios/processos" }, body: JSON.stringify(body),
          });
          http[who].push(`${response.status} ${((await response.json()) as { error?: { reason?: string } }).error?.reason}`);
        }
      }
      const FORBIDDEN = "403 permission_required";
      const AREA = "403 area_needs_whole_company"; // a trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) recusa antes, sem ler o processo
      assert.deepEqual(http, { operador: [DISABLED, DISABLED], "operador sem mudar situação": [FORBIDDEN, FORBIDDEN], consulta: [FORBIDDEN, FORBIDDEN], "operador de um pátio": [AREA, AREA] });
      assert.deepEqual(await rows(), before, "nem pela rota");

      // A leitura não muda: 404 igual para outra organização, outro pátio e inexistente.
      assert.equal((await service.get(actor, own)).status, "ACTIVE_CUSTODY");
      for (const id of [vehicles[2]!.id, vehicles[4]!.id, randomUUID()]) assert.equal(await outcomeOf(service.get(actor, id)), "404 process_not_found");
    } finally {
      env.AUCTION_INTERNAL_CONDUCT_ENABLED = chave;
      env.AUCTION_DIRECT_RECYCLING_ENABLED = chaveReciclagem;
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  test("RENAJUD-16 -db: troca de pátio recusada desfaz a vaga; todo status que trava é recusado", async () => {
    const org = await organization();
    const [A, B] = [await yard(org), await yard(org)];
    const id = await processIn(org, "ACTIVE_CUSTODY");
    await renajud(org, id);
    assert.equal(await assign(org, id, A.spots[0]!), "passou", "primeira vaga");

    assert.equal(await move(org, id, A.spots[0]!, B.spots[0]!), EXIT, "um passo");
    assert.deepEqual(await spotRow(A.spots[0]!), { status: "OCCUPIED", processId: id }, "a vaga de origem volta a ficar ocupada");
    assert.deepEqual(await spotRow(B.spots[0]!), { status: "FREE", processId: null });
    assert.equal(await move(org, id, A.spots[0]!, A.spots[1]!), "passou", "vaga do mesmo pátio");

    assert.equal(await vacate(org, id, A.spots[1]!), "passou");
    assert.equal(await assign(org, id, B.spots[0]!), EXIT, "dois passos");
    assert.deepEqual(await spotRow(B.spots[0]!), { status: "FREE", processId: null });
    assert.equal((await processRow(id)).yardId, A.yardId);
    assert.equal(await assign(org, id, A.spots[0]!), "passou", "volta ao mesmo pátio");
    assert.equal(await admin.custodyEvent.count({ where: { tenant_id: org.tenantId, process_id: id, type: "YARD_TRANSFER" } }), 0);

    const reasons: Partial<Record<ImpoundStatus, string>> = { RELEASED: RELEASE, RELEASED_FOR_REPAIR: RELEASE, DIRECT_RECYCLING: RECYCLING, CANCELLED: VOID };
    const transitions: Record<string, string> = {};
    const expected: Record<string, string> = {};
    for (const [status, rule] of Object.entries(SAIDA_POR_STATUS) as Array<[ImpoundStatus, "trava" | "livre"]>) {
      if (status === "ACTIVE_CUSTODY") continue;
      const processId = await processIn(org, "ACTIVE_CUSTODY", A.yardId);
      await renajud(org, processId);
      transitions[status] = await outcomeOf(impound().applyTransition({
        tenantId: org.tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", to: status, setEnteredAt: false, setFrozenAt: false,
        event: { type: "STATUS_CHANGE", payload: { from: "ACTIVE_CUSTODY", to: status }, occurredAt: new Date(), actorId: undefined },
      }));
      expected[status] = rule === "trava" ? reasons[status] ?? EXIT : "passou";
    }
    assert.deepEqual(transitions, expected);

    // Organização B: o mesmo caminho, sem Renajud nela. Quem recusa é a regra de que a vaga não muda o pátio, não o Renajud da outra.
    const other = await organization();
    const [C, D] = [await yard(other), await yard(other)];
    const moving = await processIn(other, "ACTIVE_CUSTODY");
    await assign(other, moving, C.spots[0]!);
    assert.equal(await move(other, moving, C.spots[0]!, D.spots[0]!), "409 yard_transfer_unavailable");
    assert.equal((await processRow(moving)).yardId, C.yardId);
  });

  test("RENAJUD-17 -db: Renajud confirmado depois de abrir e antes de travar impede a saída", async () => {
    const org = await organization();
    const late = await readyToConsume(org);
    assert.equal(await outcomeOf(withTenantRls(role.client, org.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT now()`; // a transação já abriu: now() fica parado aqui
      await admin.$executeRaw`
        INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
        VALUES (${org.tenantId}::uuid, ${late.processId}::uuid, 'RENAJUD', 'Restrição de trânsito', 'MANUAL', clock_timestamp())`;
      await new PrismaReleaseRepository(tx).consumeReleaseAtomic(late.consume);
    })), RELEASE);
    assert.equal((await processRow(late.processId)).status, "RELEASE_IN_PROGRESS");
  });

  test("RENAJUD-18 -db: vaga de outro veículo não se move nem se esvazia pelo processo da URL", async () => {
    const org = await organization();
    const MISMATCH = "409 spot_process_mismatch";
    for (const withRenajud of [true, false]) {
      const [A, B] = [await yard(org), await yard(org)];
      const [occupant, other] = [await processIn(org, "ACTIVE_CUSTODY"), await processIn(org, "ACTIVE_CUSTODY")];
      await assign(org, occupant, A.spots[0]!);
      await assign(org, other, A.spots[1]!);
      if (withRenajud) await renajud(org, occupant);
      const label = `ocupante ${withRenajud ? "com" : "sem"} Renajud`;
      assert.equal(await move(org, other, A.spots[0]!, B.spots[0]!), MISMATCH, `mover para outro pátio, ${label}`);
      assert.equal(await move(org, other, A.spots[0]!, A.spots[2]!), MISMATCH, `mover no mesmo pátio, ${label}`);
      assert.equal(await vacate(org, other, A.spots[0]!), MISMATCH, `esvaziar, ${label}`);
      assert.deepEqual(await spotRow(A.spots[0]!), { status: "OCCUPIED", processId: occupant });
      assert.deepEqual(await spotRow(A.spots[1]!), { status: "OCCUPIED", processId: other });
      assert.deepEqual(await spotRow(B.spots[0]!), { status: "FREE", processId: null });
      assert.deepEqual([(await processRow(occupant)).yardId, (await processRow(other)).yardId], [A.yardId, A.yardId]);
    }
  });

  test("RENAJUD-19 -db: o banco recusa a saída por SQL direto nas duas tabelas", async () => {
    const org = await organization();
    const [A, B] = [await yard(org), await yard(org)];
    const parked = await processIn(org, "ACTIVE_CUSTODY");
    await assign(org, parked, A.spots[0]!);
    const neighbour = await processIn(org, "ACTIVE_CUSTODY", A.yardId); // mesma organização, sem Renajud
    await renajud(org, parked);
    const foreignOrg = await organization();
    await renajud(foreignOrg, await processIn(foreignOrg, "ACTIVE_CUSTODY"));

    const [flags] = await role.client.$queryRaw<Array<{ super: boolean; bypass: boolean }>>`
      SELECT rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(flags, { super: false, bypass: false }, "papel sem atalho");
    const triggers = await admin.$queryRaw<Array<{ name: string; enabled: string }>>`
      SELECT tgname AS name, tgenabled::text AS enabled FROM pg_trigger WHERE tgname LIKE 'renajud_guarda_%' ORDER BY tgname`;
    assert.deepEqual(triggers, [{ name: "renajud_guarda_processo", enabled: "O" }, { name: "renajud_guarda_vaga", enabled: "O" }]);

    // Só SQL, sem nenhuma função do servidor. O que passa é desfeito, para cada caso partir do mesmo estado.
    const sql = async (run: (tx: Prisma.TransactionClient) => Promise<number>): Promise<string> => {
      const UNDO = "desfazer";
      try {
        await withTenantRls(role.client, org.tenantId, async (tx) => {
          assert.equal(await run(tx), 1, "o comando alcança uma linha");
          throw new Error(UNDO);
        });
      } catch (error) {
        const message = String((error as Error).message);
        if (message === UNDO) return "passou";
        if (message.includes("renajud_saida_bloqueada")) return "trava";
        throw error;
      }
      return "não desfez";
    };
    const setStatus = (id: string, status: string) => sql((tx) => tx.$executeRaw`UPDATE impound_processes SET status = ${status} WHERE id = ${id}::uuid`);
    const setYard = (id: string, yardId: string | null) => sql((tx) => tx.$executeRaw`UPDATE impound_processes SET yard_id = ${yardId}::uuid WHERE id = ${id}::uuid`);
    const occupy = (id: string, spotId: string) => sql((tx) => tx.$executeRaw`UPDATE yard_spots SET status = 'OCCUPIED', current_process_id = ${id}::uuid WHERE id = ${spotId}::uuid`);

    // Situação: o banco e a tabela do código dizem a mesma coisa, para TODAS as situações, mais uma inventada.
    const inDatabase: Record<string, string> = {};
    const inCode: Record<string, string> = {};
    for (const [status, rule] of Object.entries(SAIDA_POR_STATUS)) {
      inDatabase[status] = await setStatus(parked, status);
      inCode[status] = status === "ACTIVE_CUSTODY" || rule === "livre" ? "passou" : "trava";
    }
    assert.deepEqual(inDatabase, inCode);
    assert.equal(await setStatus(parked, "SITUACAO_NOVA"), "trava", "situação que ninguém classificou trava");
    assert.equal(await setStatus(neighbour, "RELEASED"), "passou", "Renajud de outro processo, ou de outra organização, não trava este");

    // Pátio e vaga.
    assert.equal(await setYard(parked, B.yardId), "trava", "pátio A para B");
    assert.equal(await setYard(parked, null), "trava", "pátio A para nenhum");
    assert.equal(await setYard(neighbour, B.yardId), "passou");
    assert.equal(await occupy(neighbour, B.spots[0]!), "passou");
    assert.equal(await sql(async (tx) => {
      await tx.$executeRaw`UPDATE yard_spots SET status = 'FREE', current_process_id = NULL WHERE id = ${A.spots[0]!}::uuid`;
      return tx.$executeRaw`UPDATE yard_spots SET status = 'OCCUPIED', current_process_id = ${parked}::uuid WHERE id = ${B.spots[0]!}::uuid`;
    }), "trava", "vaga de outro pátio");
    assert.equal(await sql(async (tx) => {
      await tx.$executeRaw`UPDATE yard_spots SET status = 'FREE', current_process_id = NULL WHERE id = ${A.spots[0]!}::uuid`;
      return tx.$executeRaw`UPDATE yard_spots SET status = 'OCCUPIED', current_process_id = ${parked}::uuid WHERE id = ${A.spots[1]!}::uuid`;
    }), "passou", "vaga do mesmo pátio");
    // Ordem judicial: vale o ato registrado, do próprio processo e do tipo judicial. O nome da situação não basta.
    const byCourt = (kind: "JUDICIAL" | "OTHER_DESTINATION", owner: string) => sql(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, court_case_number, court_name, officer_name, order_reference)
        VALUES (${org.tenantId}::uuid, ${owner}::uuid, ${kind}, 'AUTHORITY', 'Órgão público', now(), now(), '0001', '1a Vara', 'Oficial', 'Oficio 1')`;
      return tx.$executeRaw`UPDATE impound_processes SET status = 'RELEASED_BY_COURT' WHERE id = ${parked}::uuid`;
    });
    assert.equal(await byCourt("JUDICIAL", parked), "passou", "com o ato judicial registrado");
    assert.equal(await byCourt("OTHER_DESTINATION", parked), "trava", "ato que não é judicial");
    assert.equal(await byCourt("JUDICIAL", neighbour), "trava", "ato judicial de outro processo");

    // Dois passos (E-1): voltar para "em remoção" destravaria a troca de pátio.
    assert.equal(await sql(async (tx) => {
      await tx.$executeRaw`UPDATE impound_processes SET status = 'IN_REMOVAL' WHERE id = ${parked}::uuid`;
      return tx.$executeRaw`UPDATE impound_processes SET yard_id = ${B.yardId}::uuid WHERE id = ${parked}::uuid`;
    }), "trava", "voltar para em remoção e trocar de pátio");

    // Validade, pela hora do banco.
    for (const [validity, expected] of [["ativo", "trava"], ["encerrado", "passou"], ["futuro", "passou"]] as const) {
      const id = await processIn(org, "ACTIVE_CUSTODY", A.yardId);
      await renajud(org, id, validity);
      assert.equal(await setStatus(id, "RELEASED"), expected, `Renajud ${validity}`);
    }
    const ending = await processIn(org, "ACTIVE_CUSTODY", A.yardId);
    await admin.$executeRaw`
      INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason)
      VALUES (${org.tenantId}::uuid, ${ending}::uuid, 'RENAJUD', 'Restrição', 'MANUAL', clock_timestamp() - interval '1 day', clock_timestamp() + interval '1 day', 'Baixa')`;
    assert.equal(await setStatus(ending, "RELEASED"), "trava", "Renajud com fim no futuro ainda trava");
    for (const type of ["THEFT", "BLOCK", "FINANCING", "JUDICIAL_CASE"]) {
      const id = await processIn(org, "ACTIVE_CUSTODY", A.yardId);
      await admin.$executeRaw`
        INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
        VALUES (${org.tenantId}::uuid, ${id}::uuid, ${type}, 'Restrição', 'MANUAL', clock_timestamp() - interval '1 day')`;
      assert.equal(await setStatus(id, "RELEASED"), "passou", `${type} segue só alerta`);
    }
  });

  test("RENAJUD-20 -db: leiloado só com arremate registrado", async () => {
    const org = await organization();
    const A = await yard(org);
    const auctioned = async (record: (id: string) => Promise<void>): Promise<string> => {
      const id = await processIn(org, "AUCTION_CLOSED", A.yardId);
      await renajud(org, id);
      await record(id);
      return id;
    };
    const sold = await auctioned((id) => sale(org, id, 1, "SOLD"));
    const withoutSale = await auctioned(async () => undefined);
    const undone = await auctioned(async (id) => { await sale(org, id, 1, "SOLD"); await sale(org, id, 2, "NO_PAYMENT"); });
    const withoutAuthor = await auctioned((id) => sale(org, id, 1, "SOLD", null));
    const resold = await auctioned(async (id) => { await sale(org, id, 1, "SOLD"); await sale(org, id, 2, "NO_PAYMENT"); await sale(org, id, 3, "SOLD"); });
    // B-LEG-M06-05a — a saída genérica recusa todo arrematado; quem o leva é a retirada, que faz esta mudança de situação.
    const leaveAuctioned = (id: string) => outcomeOf(impound().applyTransition({
      tenantId: org.tenantId, processId: id, expectedFrom: "AUCTION_CLOSED", to: "TRANSFERRED_OUT", setEnteredAt: false, setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: "AUCTION_CLOSED", to: "TRANSFERRED_OUT" }, occurredAt: new Date(), actorId: undefined },
    }));
    const PICKUP = "409 exit_requires_auction_pickup";
    assert.equal(await otherDestination(org, sold), PICKUP);
    assert.equal(await leaveAuctioned(sold), "passou");
    assert.equal((await processRow(sold)).status, "TRANSFERRED_OUT");
    assert.equal(await leaveAuctioned(resold), "passou", "revendido depois da inadimplência");
    for (const [id, label] of [[withoutSale, "sem arremate"], [undone, "arremate desfeito por falta de pagamento"], [withoutAuthor, "arremate sem autor"]] as const) {
      assert.equal(await leaveAuctioned(id), EXIT, label);
      assert.equal((await processRow(id)).status, "AUCTION_CLOSED", label);
    }

    // Pela rota: campos de venda no corpo do pedido não fazem um leiloado.
    await reachAll(org);
    const { app } = await import("../src/app.js");
    const server = app.listen(0);
    try {
      if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${withoutSale}/exits`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": org.tenantId, "x-user-id": org.userId, "x-role": "manager" },
        body: JSON.stringify({ destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Retirada", ...(await authorizedExit({ tenantId: org.tenantId }, withoutSale, admin)), sold_amount: "100.00", winner_ref: "Arrematante 1", outcome: "SOLD" }),
      });
      const body = await response.json() as { error?: { reason?: string } };
      assert.equal(`${response.status} ${body.error?.reason}`, PICKUP);
      assert.equal((await processRow(withoutSale)).status, "AUCTION_CLOSED");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  test("RENAJUD-24 -db: sem o contexto da organização, ou com o de outra, o banco dá erro e nunca responde que está livre", async () => {
    const [org, other] = [await organization(), await organization()];
    const [restricted, free] = [await processIn(org, "ACTIVE_CUSTODY"), await processIn(org, "ACTIVE_CUSTODY")];
    await renajud(org, restricted);
    const { hasActiveRenajudTx, assertPhysicalExitAllowedTx } = await import("../src/modules/impound/impound-renajud.js");
    const { YardTransferReader } = await import("../src/modules/impound/impound-yard-transfer.js");
    const readings: Record<string, (tx: Prisma.TransactionClient, id: string) => Promise<unknown>> = {
      renajud_ativo: async (tx, id) => (await tx.$queryRaw<Array<{ answer: boolean }>>`SELECT public.renajud_ativo(${org.tenantId}::uuid, ${id}::uuid) AS answer`)[0]!.answer,
      renajud_bloqueia: async (tx, id) => (await tx.$queryRaw<Array<{ answer: boolean }>>`
        SELECT public.renajud_bloqueia(${org.tenantId}::uuid, ${id}::uuid, 'ACTIVE_CUSTODY', 'RELEASED') AS answer`)[0]!.answer,
      hasActiveRenajudTx: (tx, id) => hasActiveRenajudTx(tx, org.tenantId, id),
      assertPhysicalExitAllowedTx: (tx, id) => assertPhysicalExitAllowedTx(tx, {
        tenantId: org.tenantId, processId: id, from: { status: "ACTIVE_CUSTODY" }, to: { status: "RELEASED" },
      }, new YardTransferReader(tx)).then(() => false, (error: { reason?: string }) => { if (error.reason) return true; throw error; }),
    };
    const answer = async (work: Promise<unknown>) => {
      try {
        return await work;
      } catch (error) {
        if (String((error as Error).message).includes("renajud_processo_invisivel")) return "erro";
        throw error;
      }
    };
    for (const [name, read] of Object.entries(readings)) {
      assert.deepEqual({
        semContexto: await answer(role.client.$transaction((tx) => read(tx, restricted))),
        outraOrganizacao: await answer(withTenantRls(role.client, other.tenantId, (tx) => read(tx, restricted))),
        comRenajud: await answer(withTenantRls(role.client, org.tenantId, (tx) => read(tx, restricted))),
        semRenajud: await answer(withTenantRls(role.client, org.tenantId, (tx) => read(tx, free))),
      }, { semContexto: "erro", outraOrganizacao: "erro", comRenajud: true, semRenajud: false }, name);
    }
  });

  test("RENAJUD-23 -db: a saída judicial real passa com Renajud ativo e grava o ato antes da situação", async () => {
    const org = await organization();
    const A = await yard(org);
    const id = await processIn(org, "ACTIVE_CUSTODY");
    await assign(org, id, A.spots[0]!);
    await renajud(org, id);
    const { document_id: mandado } = await judicialMandado({ tenantId: org.tenantId }, id, admin);
    assert.equal(await outcomeOf(impound().performJudicialExit({
      tenantId: org.tenantId, processId: id, courtCaseNumber: "0001234-56.2026.8.26.0100", courtName: "1a Vara Civel", officerName: "Oficial",
      officerFunctionalId: "FUNC-123", orderReference: "Oficio 123/2026", orderDocumentId: mandado, exitAt: new Date(), debtOpenAmount: "150.00", debtSnapshot: {},
      actorId: org.userId, recordedAt: new Date(),
    })), "passou");
    assert.equal((await processRow(id)).status, "RELEASED_BY_COURT");
    assert.deepEqual(await spotRow(A.spots[0]!), { status: "FREE", processId: null });
  });

  test("RENAJUD-22 -db: anular cadastro com Renajud ativo é recusado", async () => {
    const org = await organization();
    const A = await yard(org);
    const voidRequest = (processId: string, clientActionId: string = randomUUID()) => ({
      tenantId: org.tenantId, processId, yardId: A.yardId, actorId: org.userId, clientActionId, requestHash: "a".repeat(64),
      reason: "Cadastro duplicado documentado", occurredAt: new Date(),
    });
    const blocked = await processIn(org, "ACTIVE_CUSTODY", A.yardId);
    await renajud(org, blocked);
    assert.equal(await outcomeOf(impound().voidProcessAtomic(voidRequest(blocked))), VOID);
    assert.equal((await processRow(blocked)).status, "ACTIVE_CUSTODY");
    assert.equal(await admin.impoundVoidAction.count({ where: { tenant_id: org.tenantId, process_id: blocked } }), 0, "o ato não fica gravado");

    const ended = await processIn(org, "ACTIVE_CUSTODY", A.yardId);
    await renajud(org, ended, "encerrado");
    assert.equal(await outcomeOf(impound().voidProcessAtomic(voidRequest(ended))), "passou");

    const done = await processIn(org, "ACTIVE_CUSTODY", A.yardId);
    const repeated = voidRequest(done);
    const first = await impound().voidProcessAtomic(repeated);
    await renajud(org, done);
    assert.equal((await impound().voidProcessAtomic(repeated)).voidAction.id, first.voidAction.id, "repetir devolve a mesma resposta");
  });
}
