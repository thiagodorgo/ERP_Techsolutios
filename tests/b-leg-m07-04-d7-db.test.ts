// B-LEG-M07-04 (04c-D7) — provas em PostgreSQL 16 REAL da guarda falha-fechada do rito fiscal.
// Um documento fiscal VIVO (DRAFT/PROCESSING/UNKNOWN/CONFIRMED/CANCELLING) exige rito concluído antes de:
//   estornar no settle (T04C-01/02/03), reabrir (release/revert, T04C-04), corrigir a data de entrada
//   (T04C-12/13-DB/20) ou ajustar manualmente o ledger (ADJUSTMENT não-zero, T04C-16/17). Terminais
//   (REJECTED/CANCELLED) passam; zero e não-ADJUSTMENT não consultam a D7.
// O produto roda sob role EFÊMERA NOSUPERUSER NOBYPASSRLS — sem oráculo: o RLS só entrega o próprio tenant
// (T04C-07). As corridas emissão × estorno/reabertura/correção/ajuste serializam no FOR UPDATE do processo
// (T04C-08/14) — barreira pela fila de lock em pg_stat_activity, nunca sleep.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectRejected,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { abrirCaixa } from "./helpers/financeiro-montagem.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

const APP_NAME = buildApplicationName("m0704c-d7");
const baseConnectionString = process.env.DATABASE_URL;
const connectionString = baseConnectionString ? withApplicationName(baseConnectionString, APP_NAME) : undefined;
if (connectionString) process.env.DATABASE_URL = connectionString;
const rawAdminConnectionString = process.env.ADMIN_DATABASE_URL ?? baseConnectionString;
const adminConnectionString = rawAdminConnectionString ? withApplicationName(rawAdminConnectionString, `${APP_NAME}-adm`) : undefined;

const MS_PER_DAY = 86_400_000;

let admin: any;
let role: EphemeralRole | undefined;
let runtime: any;
let chargeService: any;
let chargeRepository: any;

type FiscalConfig = { classificationId: string; taxRuleId: string; issuerSettingId: string; yardId: string };

function recipient(): Record<string, unknown> {
  return {
    role: "OWNER",
    partyId: randomUUID(),
    displayName: "Tomador Sintetico",
    documentType: "CPF",
    documentKey: "39053344705",
    street: "Rua das Flores",
    number: "120",
    neighborhood: "Centro",
    city: "Sao Paulo",
    state: "SP",
    postalCode: "01310000",
    ibgeCode: "3550308",
  };
}

function isDomainError(error: unknown, statusCode: number, reason: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { statusCode?: unknown }).statusCode === statusCode &&
    (error as { reason?: unknown }).reason === reason
  );
}

function describeError(error: unknown): string {
  return typeof error === "object" && error !== null
    ? `${(error as { statusCode?: unknown }).statusCode ?? "?"}/${(error as { reason?: unknown }).reason ?? "?"}`
    : String(error);
}

function settleActor(tenantId: string, userId: string) {
  return {
    tenantId,
    userId,
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "charging:create", "charging:settle"],
  };
}

function adjustmentInput(tenantId: string, processId: string, userId: string, totalAmount: string, kind = "ADJUSTMENT") {
  // Contrato do ledger: unit_amount/quantity são SEMPRE magnitude (>= 0); só total_amount carrega o sinal.
  const magnitude = Math.abs(Math.round(Number(totalAmount) * 100)) / 100;
  return {
    tenantId,
    processId,
    kind,
    quantity: "1.00",
    unitAmount: magnitude.toFixed(2),
    totalAmount,
    currency: "BRL",
    description: "Ajuste sintetico",
    actorId: userId,
    occurredAt: new Date(),
  };
}

async function createTenant(tag: string): Promise<string> {
  const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
  const tenant = await admin.tenant.create({ data: { name: `D7 ${suffix}`, slug: `d7-${suffix}` } });
  return tenant.id;
}

async function seedUser(tenantId: string, name: string): Promise<string> {
  const [user] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO users (tenant_id, name, email, status)
    VALUES (${tenantId}::uuid, ${name}, ${`${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 6)}@example.test`}, 'active')
    RETURNING id`;
  await admin.$executeRaw`
    INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
    VALUES (${tenantId}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)`;
  return user.id;
}

async function seedProfile(tenantId: string): Promise<string> {
  const [profile] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
    VALUES (${tenantId}::uuid, ${`Perfil ${randomUUID().slice(0, 6)}`}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS')
    RETURNING id`;
  return profile.id;
}

async function seedYard(tenantId: string): Promise<string> {
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
  const [yard] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO yards (tenant_id, branch_id, name, address, city_ibge_code)
    VALUES (${tenantId}::uuid, ${branchId}::uuid, 'Patio Sintetico', 'Rua X, 1', '3550308')
    RETURNING id`;
  return yard.id;
}

async function seedFiscalConfig(tenantId: string, yardId: string, userId: string): Promise<FiscalConfig> {
  // A classificação é da organização. Os vários cenários no mesmo tenant dividem o cadastro.
  const existing = await admin.fiscalServiceClassification.findFirst({
    where: { tenant_id: tenantId, service_code: "06.04", status: "ACTIVE", legacy_duplicate: false },
    select: { id: true },
  });
  const [classification] = existing ? [existing] : await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by)
    VALUES (${tenantId}::uuid, '06.04', 'Estadia e remocao de veiculos', false, false, 'ACTIVE', ${userId}::uuid, now(), ${userId}::uuid, ${userId}::uuid)
    RETURNING id`;
  const [taxRule] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by)
    VALUES (${tenantId}::uuid, ${yardId}::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE', ${userId}::uuid, now(), ${userId}::uuid)
    RETURNING id`;
  const [issuer] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
    VALUES (${tenantId}::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/d7-rito-db', 'ACTIVE', ${userId}::uuid, now(), ${userId}::uuid)
    RETURNING id`;
  return { classificationId: classification.id, taxRuleId: taxRule.id, issuerSettingId: issuer.id, yardId };
}

async function seedFiscalDoc(input: { tenantId: string; processId: string; chargeId: string; userId: string; config: FiscalConfig; status: string }): Promise<string> {
  const [doc] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount,
      currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
      service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
    VALUES (${input.tenantId}::uuid, ${input.processId}::uuid, ${input.chargeId}::uuid, ${input.config.yardId}::uuid, 'NFSE', ${input.status}, 100.00, 'BRL', 'OWNER',
      ${JSON.stringify(recipient())}::jsonb, ${input.config.classificationId}::uuid, ${input.config.taxRuleId}::uuid, ${input.config.issuerSettingId}::uuid,
      ${JSON.stringify({ serviceCode: "06.04" })}::jsonb, ${input.userId}::uuid, ${`ca-d7-${randomUUID()}`}, repeat('d', 64), 'PENDING', ${input.userId}::uuid, ${input.userId}::uuid)
    RETURNING id`;
  return doc.id;
}

async function seedCustodyProcess(tenantId: string, profileId: string, opts: { enteredAt?: Date } = {}): Promise<string> {
  const custodyHash = "a".repeat(64);
  const custodyPrev = "b".repeat(64);
  const [process] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
    VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', ${tenantId}::uuid, ${profileId}::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', ${opts.enteredAt ?? null}, NULL, 1, ${custodyHash})
    RETURNING id`;
  await admin.$executeRaw`
    INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
    VALUES (${tenantId}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"ACTIVE_CUSTODY"}'::jsonb, now(), ${custodyPrev}, ${custodyHash})`;
  return process.id;
}

async function seedDailyPricing(tenantId: string, profileId: string, unitPrice: string): Promise<void> {
  const service = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diaria ${randomUUID().slice(0, 6)}` } });
  await admin.$executeRawUnsafe(
    "UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid",
    service.id,
    tenantId,
    profileId,
  );
  const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true } });
  await admin.tariff.create({
    data: {
      tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id,
      name: "Diaria", billing_mode: "DAILY", unit_price: unitPrice, currency: "BRL", origin: "test", status: "active", is_active: true,
    },
  });
}

async function seedAccount(tenantId: string): Promise<string> {
  const account = await admin.financialAccount.create({
    data: { tenant_id: tenantId, name: `Caixa ${randomUUID()}`, kind: "cash", currency: "BRL", opening_balance: 0, status: "active", is_active: true },
  });
  return account.id;
}

// Espelho do R-0 (settlement-db): a ÚNICA pendência é a diária sobre-acumulada (seq 2) com ADJUSTMENT parcial
// do insider — devido pagável zero, UM estorno líquido no ato de reconciliação.
async function seedOverAccruedSettleScenario(tenantId: string, processId: string): Promise<{ overAccruedChargeId: string }> {
  const dailies = await admin.$queryRaw<Array<{ id: string; period_seq: number }>>`
    INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, settled_at)
    VALUES
      (${tenantId}::uuid, ${processId}::uuid, 'DAILY', 1, CURRENT_DATE, 1, 40.00, 40.00, now()),
      (${tenantId}::uuid, ${processId}::uuid, 'DAILY', 2, CURRENT_DATE, 1, 40.00, 40.00, NULL)
    RETURNING id, period_seq`;
  const over = dailies.find((daily) => daily.period_seq === 2);
  assert.ok(over, "pré-condição: a diária sobre-acumulada é a seq 2");
  await admin.$executeRaw`
    INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, adjustment_of_charge_id)
    VALUES (${tenantId}::uuid, ${processId}::uuid, 'ADJUSTMENT', 1, 20.00, -20.00, ${over.id}::uuid)`;
  return { overAccruedChargeId: over.id };
}

// Processo + REMOVAL + (opcional) nota fiscal: o gatilho mínimo e determinístico do guard D7 via ADJUSTMENT.
async function seedAdjustmentScenario(tenantId: string, opts: { fiscalStatus?: string | null } = {}): Promise<{ processId: string; userId: string; chargeId: string; config: FiscalConfig }> {
  const userId = await seedUser(tenantId, "Operador");
  const profileId = await seedProfile(tenantId);
  const yardId = await seedYard(tenantId);
  const config = await seedFiscalConfig(tenantId, yardId, userId);
  const processId = await seedCustodyProcess(tenantId, profileId);
  const [charge] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency)
    VALUES (${tenantId}::uuid, ${processId}::uuid, 'REMOVAL', 'Remocao sintetica', 1, 150.00, 150.00, 'BRL')
    RETURNING id`;
  if (opts.fiscalStatus) {
    await seedFiscalDoc({ tenantId, processId, chargeId: charge.id, userId, config, status: opts.fiscalStatus });
  }
  return { processId, userId, chargeId: charge.id, config };
}

// Ato de autoridade aprovado + um encargo (FK charge_id da nota) + nota viva: alvo do release/revert.
async function seedApprovedReleaseWithFiscal(tenantId: string): Promise<{ revokerId: string; approverId: string; processId: string; config: FiscalConfig }> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const approverId = await seedUser(tenantId, "Aprovador");
  const revokerId = await seedUser(tenantId, "Revogador");
  const profileId = await seedProfile(tenantId);
  const yardId = await seedYard(tenantId);
  const config = await seedFiscalConfig(tenantId, yardId, approverId);
  // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
  const [unit] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO authority_units (tenant_id, kind, name)
    VALUES (${tenantId}::uuid, 'ORGAO', 'Unidade de Teste')
    RETURNING id`;
  const [credential] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
    VALUES (${tenantId}::uuid, 'Orgao de Teste', ${`cred-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unit!.id}::uuid)
    RETURNING id`;
  const [catalog] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO service_catalog (tenant_id, name, service_type, custody_profile_id)
    VALUES (${tenantId}::uuid, ${`Remocao ${suffix}`}, 'reboque', ${profileId}::uuid)
    RETURNING id`;
  const [workOrder] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO work_orders (tenant_id, code, title, status, completed_at, service_catalog_id)
    VALUES (${tenantId}::uuid, ${`WO-${suffix}`}, 'Remocao', 'completed', now(), ${catalog.id}::uuid)
    RETURNING id`;
  const [process] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes (owner_name, vehicle_model, vehicle_color, tenant_id, profile_id, service_order_id, origin_authority, vehicle_plate, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
    VALUES ('Pessoa proprietária', 'Modelo sintético', 'Prata', ${tenantId}::uuid, ${profileId}::uuid, ${workOrder.id}::uuid, 'Autoridade solicitante', ${`PLA-${suffix}`}, false, NULL, 'RELEASE_IN_PROGRESS', now(), 1, ${"b".repeat(64)})
    RETURNING id`;
  await admin.$executeRaw`
    INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
    VALUES (${tenantId}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"RELEASE_IN_PROGRESS"}'::jsonb, now(), ${"a".repeat(64)}, ${"b".repeat(64)})`;
  const [release] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_releases (tenant_id, process_id, kind, status, recipient_name)
    VALUES (${tenantId}::uuid, ${process.id}::uuid, 'STANDARD', 'AUTHORIZED', 'Fulano de Tal')
    RETURNING id`;
  await admin.$executeRaw`
    UPDATE impound_releases SET authority_approved_by = ${approverId}::uuid, authority_approved_at = now()
    WHERE tenant_id = ${tenantId}::uuid AND id = ${release.id}::uuid`;
  await admin.$queryRaw`
    INSERT INTO release_authority_decisions (tenant_id, release_id, credential_id, decision, decided_at)
    VALUES (${tenantId}::uuid, ${release.id}::uuid, ${credential.id}::uuid, 'APPROVED', now())`;
  await admin.$executeRaw`
    INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
    VALUES (${tenantId}::uuid, ${process.id}::uuid, ${release.id}::uuid, now() + interval '7 days')`;
  const [charge] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency)
    VALUES (${tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', 'Remocao sintetica', 1, 150.00, 150.00, 'BRL')
    RETURNING id`;
  await seedFiscalDoc({ tenantId, processId: process.id, chargeId: charge.id, userId: approverId, config, status: "CONFIRMED" });
  return { revokerId, approverId, processId: process.id, config };
}

async function buildReleaseService(): Promise<any> {
  const { ReleaseService } = await import("../src/modules/release/release.service.js");
  const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
  const repo = new RlsPrismaReleaseRepository(runtime);
  const impound = {
    async findProcessById(tenantId: string, processId: string): Promise<any> {
      return withTenantRls(runtime, tenantId, async (tx: any) => {
        const rows = await tx.$queryRaw<any[]>`
          SELECT id, tenant_id, status, yard_id, profile_id, entered_at, frozen_at
          FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid`;
        if (!rows[0]) return undefined;
        const r = rows[0];
        return { id: r.id, tenantId: r.tenant_id, status: r.status, yardId: r.yard_id, profileId: r.profile_id, enteredAt: r.entered_at, frozenAt: r.frozen_at };
      });
    },
  };
  const chargeState = async () => ({ debtsSettled: true, reconciliationConsistent: true, settledTotal: "0.00", overAccruedDailyIds: [], persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 0 });
  const closeDailies = async () => ({ errors: 0 });
  return new ReleaseService(repo, impound as any, chargeState, closeDailies, undefined, { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never);
}

async function setupEntryCorrection(tenantId: string) {
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
  const { ChargeService } = await import("../src/modules/charging/charge.service.js");

  const requesterId = await seedUser(tenantId, "Requerente");
  const approverId = await seedUser(tenantId, "Aprovador");
  const profileId = await seedProfile(tenantId);
  const yardId = await seedYard(tenantId);
  await seedVehicleType(admin, tenantId);
  const config = await seedFiscalConfig(tenantId, yardId, approverId);

  const serviceCatalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diaria ${randomUUID().slice(0, 6)}` } });
  await admin.$executeRawUnsafe(
    "UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid",
    serviceCatalog.id, tenantId, profileId,
  );
  const priceTable = await admin.priceTable.create({ data: { tenant_id: tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, status: "published" } });
  await admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: priceTable.id, service_catalog_id: serviceCatalog.id, name: "Diaria", billing_mode: "DAILY", unit_price: "10.00", origin: "test" } });

  const impound = new ImpoundService(new RlsPrismaImpoundRepository(runtime));
  const stubTariff = async (): Promise<any> => ({
    id: randomUUID(), tenantId: "stub", priceTableId: randomUUID(), name: "Diaria", unitPrice: 10, currency: "BRL",
    origin: "test", status: "active", isActive: true, createdAt: new Date(), updatedAt: new Date(),
  });
  const charging = new ChargeService(new RlsPrismaChargeRepository(runtime), stubTariff);

  const creator = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:create"] };
  const requester = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver = { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] };
  await impound.grantLateEntry(approver as never, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });

  async function createProcessAt(entry: Date, asOf: Date): Promise<string> {
    const process = await impound.create(creator as never, withSeededVehicleType(creator, {
      owner_name: "Proprietario de teste", vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`, vehicle_brand: "Fiat", vehicle_model: "Uno", vehicle_color: "Prata",
      removal_document_number: `REM-${randomUUID().slice(0, 8)}`,
      yard_id: yardId, profile_id: profileId, origin_authority: "Autoridade solicitante",
      vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria de recepção",
    }));
    await admin.impoundProcess.updateMany({ where: { tenant_id: tenantId, id: process.id }, data: { entered_at: entry, status: "ACTIVE_CUSTODY" } });
    await charging.accrueProcess(tenantId, process.id, asOf);
    return process.id;
  }

  return { requester, approver, impound, charging, createProcessAt, config, approverId, requesterId, yardId };
}

// EMISSÃO EM VOO: segura o FOR UPDATE do processo e grava a nota viva na MESMA transação (o commit libera a
// trava; quem acorda relê sob READ COMMITTED e vê a nota viva).
function holdProcessWithFiscalDoc(tenantId: string, processId: string, chargeId: string, userId: string, config: FiscalConfig) {
  let releaseHolder!: () => void;
  const mayCommit = new Promise<void>((resolve) => { releaseHolder = resolve; });
  let signalReady!: () => void;
  const ready = new Promise<void>((resolve) => { signalReady = resolve; });
  const holder = captureSettled(
    runtime.$transaction(async (tx: any) => {
      await setTenantRlsContext(tx, tenantId);
      await tx.$queryRaw`SELECT id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid FOR UPDATE`;
      await tx.$executeRaw`
        INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount,
          currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
          service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
        VALUES (${tenantId}::uuid, ${processId}::uuid, ${chargeId}::uuid, ${config.yardId}::uuid, 'NFSE', 'CONFIRMED', 100.00, 'BRL', 'OWNER',
          ${JSON.stringify(recipient())}::jsonb, ${config.classificationId}::uuid, ${config.taxRuleId}::uuid, ${config.issuerSettingId}::uuid,
          ${JSON.stringify({ serviceCode: "06.04" })}::jsonb, ${userId}::uuid, ${`ca-d7-race-${randomUUID()}`}, repeat('d', 64), 'PENDING', ${userId}::uuid, ${userId}::uuid)`;
      signalReady();
      await mayCommit;
    }),
  );
  return { holder, ready, release: () => releaseHolder() };
}

// Retrato do dinheiro e da cadeia (ESCOPADO ao processo descartável): o que a atomicidade tem de preservar.
async function snapshot(tenantId: string, processId: string): Promise<Record<string, unknown>> {
  const rows = await admin.$queryRawUnsafe(`
    SELECT
      (SELECT coalesce(json_agg(t ORDER BY t.id), '[]') FROM (SELECT id, kind, quantity::text, unit_amount::text, total_amount::text, settled_at, adjustment_of_charge_id FROM process_charges WHERE tenant_id = '${tenantId}'::uuid AND process_id = '${processId}'::uuid) t) AS charges,
      (SELECT coalesce(json_agg(t ORDER BY t.seq), '[]') FROM (SELECT seq, type, payload, hash FROM custody_events WHERE tenant_id = '${tenantId}'::uuid AND process_id = '${processId}'::uuid) t) AS events,
      (SELECT coalesce(json_agg(t), '[]') FROM (SELECT status, entered_at, frozen_at, custody_seq_head, custody_hash_head FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid AND id = '${processId}'::uuid) t) AS process,
      (SELECT count(*)::int FROM impound_manual_settlements WHERE tenant_id = '${tenantId}'::uuid AND process_id = '${processId}'::uuid) AS acts,
      (SELECT count(*)::int FROM impound_manual_settlement_lines l JOIN impound_manual_settlements s ON s.id = l.settlement_id AND s.tenant_id = l.tenant_id WHERE s.tenant_id = '${tenantId}'::uuid AND s.process_id = '${processId}'::uuid) AS lines,
      (SELECT count(*)::int FROM financial_titles WHERE tenant_id = '${tenantId}'::uuid AND source_type = 'impound_process' AND source_id IN (SELECT id FROM impound_manual_settlements WHERE tenant_id = '${tenantId}'::uuid AND process_id = '${processId}'::uuid)) AS titles,
      (SELECT count(*)::int FROM financial_entries WHERE tenant_id = '${tenantId}'::uuid) AS entries,
      (SELECT count(*)::int FROM fiscal_documents WHERE tenant_id = '${tenantId}'::uuid AND process_id = '${processId}'::uuid) AS fiscal_docs
  `);
  assert.ok(rows[0], "o retrato do processo tem de voltar");
  return JSON.parse(JSON.stringify(rows[0]));
}

const TEARDOWN_TABLES = [
  "release_authority_reversals", "release_authority_decisions", "release_requirement_checks",
  "impound_presentation_versions", "impound_presentations", "impound_releases", "impound_manual_settlement_lines", "impound_manual_settlements",
  "financial_entries", "financial_cash_sessions", "financial_titles", "financial_period_closes", "financial_accounts",
  "fiscal_documents", "process_party_roles", "process_charges", "impound_outbox_events",
  "daily_accrual_runs", "impound_late_entry_grants", "impound_daily_suspensions", "authority_removal_requests",
  "custody_events", "impound_processes", "vehicle_types", "work_orders", "fiscal_service_classifications", "fiscal_tax_rules",
  "tenant_fiscal_settings", "tariffs", "price_tables", "service_catalog", "user_access_scopes", "audit_logs",
  "authority_credentials", "authority_units", "portal_access_logs", "yards", "branches", "jurisdiction_profiles", "parties", "users",
];

async function teardownTenant(tenantId: string): Promise<void> {
  await admin.$transaction(async (tx: any) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    for (const table of TEARDOWN_TABLES) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = '${tenantId}'::uuid`);
    }
  });
  await admin.$executeRaw`DELETE FROM branches WHERE tenant_id = ${tenantId}::uuid`;
  await admin.$executeRaw`DELETE FROM tenants WHERE id = ${tenantId}::uuid`;
}

if (!connectionString) {
  test("B-LEG-M07-04 D7 -db requer DATABASE_URL", { skip: "Defina DATABASE_URL para o PostgreSQL descartável." });
} else {
  before(async () => {
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, connectionString!, createPrismaClient);
    runtime = role.client;
    (globalThis as { prisma?: unknown }).prisma = runtime;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    const { env } = await import("../src/config/env.js");
    (env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    await assertApplicationNamePropagated(runtime, APP_NAME);
    const chargeModule = await import("../src/modules/charging/charge.service.js");
    const repoModule = await import("../src/modules/charging/charge-prisma.repository.js");
    chargeService = await chargeModule.createDefaultChargeService();
    chargeRepository = await repoModule.createPrismaChargeRepository();
    const [posture] = await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  });

  after(async () => {
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-01 — settle com estorno líquido e documento vivo: 422 e rollback integral (nada gravado).
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-01 settle com documento fiscal vivo exige rito e faz rollback integral", async () => {
    const tenantId = await createTenant("t04c01");
    try {
      const userId = await seedUser(tenantId, "Operador");
      const profileId = await seedProfile(tenantId);
      const yardId = await seedYard(tenantId);
      const config = await seedFiscalConfig(tenantId, yardId, userId);
      const processId = await seedCustodyProcess(tenantId, profileId, { enteredAt: new Date(Date.now() - (MS_PER_DAY + 2 * 3_600_000)) });
      await seedDailyPricing(tenantId, profileId, "40.00");
      const { overAccruedChargeId } = await seedOverAccruedSettleScenario(tenantId, processId);
      assert.equal((await chargeService.getSettleableDueCents(tenantId, processId))?.dueCents, 0, "pré-condição: devido pagável zero");
      await seedFiscalDoc({ tenantId, processId, chargeId: overAccruedChargeId, userId, config, status: "CONFIRMED" });

      const before = await snapshot(tenantId, processId);
      await assert.rejects(
        chargeService.settle(settleActor(tenantId, userId), processId, { amount: "0.00", client_action_id: randomUUID() }),
        (error: unknown) => isDomainError(error, 422, "fiscal_rito_required"),
        "o ato de reconciliação com estorno líquido e nota viva recusa 422",
      );
      assert.deepEqual(await snapshot(tenantId, processId), before, "rollback integral: nenhum estorno, evento ou carimbo");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-02 — quitação SEM estorno (só REMOVAL) não consulta a D7, mesmo com nota viva no processo.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-02 quitação sem estorno não é bloqueada pela D7", async () => {
    const tenantId = await createTenant("t04c02");
    try {
      const userId = await seedUser(tenantId, "Operador");
      const profileId = await seedProfile(tenantId);
      const yardId = await seedYard(tenantId);
      const config = await seedFiscalConfig(tenantId, yardId, userId);
      const processId = await seedCustodyProcess(tenantId, profileId, { enteredAt: new Date(Date.now() - 3_600_000) });
      const [removal] = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency)
        VALUES (${tenantId}::uuid, ${processId}::uuid, 'REMOVAL', 'Remocao sintetica', 1, 150.00, 150.00, 'BRL')
        RETURNING id`;
      await seedFiscalDoc({ tenantId, processId, chargeId: removal.id, userId, config, status: "CONFIRMED" });
      assert.equal((await chargeService.getSettleableDueCents(tenantId, processId))?.dueCents, 15_000, "pré-condição: 150.00 exigíveis");

      const accountId = await seedAccount(tenantId);
      // B-GRV-PATIO-INTEGRACOES (fixture): a baixa só entra na conta cadastrada do pátio do processo.
      await admin.$executeRaw`UPDATE impound_processes SET yard_id = ${yardId}::uuid WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid`;
      await admin.$executeRaw`UPDATE yards SET financial_account_id = ${accountId}::uuid WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid`;
      await abrirCaixa(admin, tenantId, accountId); // B-J4: receber em dinheiro exige caixa (D-DONO-2212-CINCO, item 3)
      const result = await chargeService.settle(settleActor(tenantId, userId), processId, {
        account_id: accountId, payment_method: "cash", amount: "150.00", client_action_id: randomUUID(),
      });
      assert.equal(result.kind, "settlement", "quitação comum (sem estorno) não consulta a D7");
      assert.equal((result as any).receipt.settledCount, 1, "a linha REMOVAL foi quitada");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-03 — documento terminal (REJECTED) não bloqueia o estorno do ato de reconciliação.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-03 documentos terminais não bloqueiam o estorno", async () => {
    const tenantId = await createTenant("t04c03");
    try {
      const userId = await seedUser(tenantId, "Operador");
      const profileId = await seedProfile(tenantId);
      const yardId = await seedYard(tenantId);
      const config = await seedFiscalConfig(tenantId, yardId, userId);
      const processId = await seedCustodyProcess(tenantId, profileId, { enteredAt: new Date(Date.now() - (MS_PER_DAY + 2 * 3_600_000)) });
      await seedDailyPricing(tenantId, profileId, "40.00");
      const { overAccruedChargeId } = await seedOverAccruedSettleScenario(tenantId, processId);
      assert.equal((await chargeService.getSettleableDueCents(tenantId, processId))?.dueCents, 0, "pré-condição: devido pagável zero");
      await seedFiscalDoc({ tenantId, processId, chargeId: overAccruedChargeId, userId, config, status: "REJECTED" });

      const result = await chargeService.settle(settleActor(tenantId, userId), processId, { amount: "0.00", client_action_id: randomUUID() });
      assert.equal(result.kind, "reconciliation");
      assert.equal((result as any).estornoCount, 1, "terminal deixa estornar a sobre-acumulada");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-04 — release/revert com documento vivo: 422 sem qualquer escrita (revogação, cadeia, custódia).
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-04 release revert com documento vivo responde 422 sem qualquer escrita", async () => {
    const tenantId = await createTenant("t04c04");
    try {
      const { revokerId, processId } = await seedApprovedReleaseWithFiscal(tenantId);
      const before = await snapshot(tenantId, processId);
      const service = await buildReleaseService();
      await assert.rejects(
        service.revert({ tenantId, userId: revokerId }, processId, { reason: "Reanálise", reference: "OF-APROV", client_action_id: randomUUID() }),
        (error: unknown) => isDomainError(error, 422, "fiscal_rito_required"),
        "release/revert com nota viva recusa 422",
      );
      assert.deepEqual(await snapshot(tenantId, processId), before, "nenhuma escrita em custódia, cobrança ou reversão");
      const [n] = await admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${tenantId}::uuid`;
      assert.equal(n.n, 0, "nenhuma revogação gravada");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-07 (estendido) — a D7 usa tenant_id e RLS sem oráculo: a nota viva de B não alcança A.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-07 isolamento da D7 usa tenant e RLS sem oráculo", async () => {
    const tenantA = await createTenant("t04c07a");
    const tenantB = await createTenant("t04c07b");
    try {
      const a = await seedAdjustmentScenario(tenantA, {});
      const b = await seedAdjustmentScenario(tenantB, { fiscalStatus: "CONFIRMED" });

      // A estorna (ADJUSTMENT) sem nota viva ⇒ passa, mesmo com a nota viva do tenant B gravada.
      const createdA = await chargeRepository.createManualCharge(adjustmentInput(tenantA, a.processId, a.userId, "-10.00"));
      assert.equal(createdA.kind, "ADJUSTMENT", "a nota viva do tenant B não alcança o tenant A");

      // B com nota viva ⇒ 422 (a guarda funciona no tenant certo).
      await assert.rejects(
        chargeRepository.createManualCharge(adjustmentInput(tenantB, b.processId, b.userId, "-10.00")),
        (error: unknown) => isDomainError(error, 422, "fiscal_rito_required"),
      );

      // Sem oráculo: a sessão RLS do tenant A não enxerga a nota viva de B (consulta sem filtro = 0).
      const leaked = await withTenantRls(runtime, tenantA, (tx: any) =>
        tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM fiscal_documents`,
      );
      assert.equal(leaked[0].n, 0, "a sessão do tenant A não vê notas de B (fail-closed, sem oráculo)");
    } finally {
      await teardownTenant(tenantA);
      await teardownTenant(tenantB);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-08 — corrida emissão × estorno: o estorno bloqueia no FOR UPDATE e, ao acordar, vê a nota viva.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-08 corrida emissão versus estorno serializa no processo", async () => {
    const tenantId = await createTenant("t04c08");
    try {
      const userId = await seedUser(tenantId, "Operador");
      const profileId = await seedProfile(tenantId);
      const yardId = await seedYard(tenantId);
      const config = await seedFiscalConfig(tenantId, yardId, userId);
      const processId = await seedCustodyProcess(tenantId, profileId, { enteredAt: new Date(Date.now() - (MS_PER_DAY + 2 * 3_600_000)) });
      await seedDailyPricing(tenantId, profileId, "40.00");
      const { overAccruedChargeId } = await seedOverAccruedSettleScenario(tenantId, processId);

      const hold = holdProcessWithFiscalDoc(tenantId, processId, overAccruedChargeId, userId, config);
      await hold.ready;
      const loser = captureSettled(chargeService.settle(settleActor(tenantId, userId), processId, { amount: "0.00", client_action_id: randomUUID() }));
      await waitForOwnBlockedStatement(runtime, { applicationName: APP_NAME, fragment: "impound_processes", label: "estorno bloqueado no FOR UPDATE do processo" });
      hold.release();
      await hold.holder;

      const error = expectRejected(await loser, "estorno perdedor da corrida emissão × estorno");
      assert.equal(isDomainError(error, 422, "fiscal_rito_required"), true, `esperado 422 fiscal_rito_required, veio ${describeError(error)}`);
      const [n] = await admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM fiscal_documents WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid`;
      assert.equal(n.n, 1, "a nota viva da emissão permanece gravada");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-12 — correção da data de entrada com documento terminal preserva o fluxo (corrige e reconcilia).
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-12 correção da data de entrada com terminal preserva o fluxo", async () => {
    const tenantId = await createTenant("t04c12");
    try {
      const h = await setupEntryCorrection(tenantId);
      const asOf = new Date("2026-01-06T03:00:00.000Z");
      const processId = await h.createProcessAt(new Date("2026-01-01T03:00:00.000Z"), asOf);
      const dailies = await admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: processId, kind: "DAILY" }, orderBy: { period_seq: "asc" } });
      assert.equal(dailies.length, 5, "pré-condição: cinco diárias acumuladas");
      await seedFiscalDoc({ tenantId, processId, chargeId: dailies[0].id, userId: h.approverId, config: h.config, status: "REJECTED" });

      const result = await h.impound.update(h.requester as never, processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" });
      assert.equal(result.enteredAt?.toISOString(), "2026-01-04T03:00:00.000Z", "terminal deixa corrigir a entrada");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-13-DB — correção para data MAIS CEDO e estorno SEM líquido não consultam a D7, com nota viva.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-13-DB correção para data mais cedo e estorno sem líquido não consultam a D7, com nota viva", async () => {
    const tenantId = await createTenant("t04c13");
    try {
      const h = await setupEntryCorrection(tenantId);
      const asOf = new Date("2026-01-06T03:00:00.000Z");

      // (a) correção para data MAIS CEDO com nota viva: só acumula, não estorna ⇒ a D7 não é consultada.
      const earlier = await h.createProcessAt(new Date("2026-01-04T03:00:00.000Z"), asOf);
      const earlierDailies = await admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: earlier, kind: "DAILY" }, orderBy: { period_seq: "asc" } });
      assert.equal(earlierDailies.length, 2, "pré-condição: duas diárias (04 e 05)");
      await seedFiscalDoc({ tenantId, processId: earlier, chargeId: earlierDailies[0].id, userId: h.approverId, config: h.config, status: "CONFIRMED" });
      const corrected = await h.impound.update(h.requester as never, earlier, { entered_at: "2026-01-01", entry_date_reason: "Correção documental" });
      assert.equal(corrected.enteredAt?.toISOString(), "2026-01-01T03:00:00.000Z", "correção para mais cedo não consulta a D7");

      // (b) estorno sem líquido (diária já zerada) com nota viva: o predicado residual !== 0 não dispara.
      const netZero = await h.createProcessAt(new Date("2026-01-01T03:00:00.000Z"), asOf);
      const netZeroDailies = await admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: netZero, kind: "DAILY" }, orderBy: { period_seq: "asc" } });
      const target = netZeroDailies[0];
      await admin.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, adjustment_of_charge_id)
        VALUES (${tenantId}::uuid, ${netZero}::uuid, 'ADJUSTMENT', 1, 10.00, -10.00, ${target.id}::uuid)`;
      await seedFiscalDoc({ tenantId, processId: netZero, chargeId: target.id, userId: h.approverId, config: h.config, status: "CONFIRMED" });
      const reversed = await chargeRepository.reverseDailyCharges({
        tenantId,
        processId: netZero,
        estornos: [{ dailyChargeId: target.id, currency: target.currency }],
        description: "Estorno sem líquido",
        actorId: h.requesterId,
        occurredAt: new Date(),
      });
      assert.equal(reversed, 0, "estorno sem líquido não consulta a D7 e não posta compensação");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-14 — corrida emissão × correção da entrada e × ADJUSTMENT manual: serializa no processo.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-14 corrida emissão versus correção da entrada e versus ADJUSTMENT manual serializa no processo", async () => {
    const tenantId = await createTenant("t04c14");
    try {
      const h = await setupEntryCorrection(tenantId);
      const asOf = new Date("2026-01-06T03:00:00.000Z");

      // (a) emissão × correção da entrada.
      const p1 = await h.createProcessAt(new Date("2026-01-01T03:00:00.000Z"), asOf);
      const dailies = await admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: p1, kind: "DAILY" }, orderBy: { period_seq: "asc" } });
      const hold1 = holdProcessWithFiscalDoc(tenantId, p1, dailies[0].id, h.approverId, h.config);
      await hold1.ready;
      const correction = captureSettled(h.impound.update(h.requester as never, p1, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" }));
      await waitForOwnBlockedStatement(runtime, { applicationName: APP_NAME, fragment: "impound_processes", label: "correção bloqueada no FOR UPDATE do processo" });
      hold1.release();
      await hold1.holder;
      const correctionError = expectRejected(await correction, "correção perdedora da corrida");
      assert.equal(isDomainError(correctionError, 422, "fiscal_rito_required"), true, `esperado 422, veio ${describeError(correctionError)}`);
      const [p1row] = await admin.$queryRaw<Array<{ entered_at: Date }>>`SELECT entered_at FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${p1}::uuid`;
      assert.equal(new Date(p1row.entered_at).toISOString(), "2026-01-01T03:00:00.000Z", "entrada não foi corrigida");

      // (b) emissão × ADJUSTMENT manual.
      const s2 = await seedAdjustmentScenario(tenantId, {});
      const hold2 = holdProcessWithFiscalDoc(tenantId, s2.processId, s2.chargeId, s2.userId, s2.config);
      await hold2.ready;
      const adjustment = captureSettled(chargeRepository.createManualCharge(adjustmentInput(tenantId, s2.processId, s2.userId, "-10.00")));
      await waitForOwnBlockedStatement(runtime, { applicationName: APP_NAME, fragment: "impound_processes", label: "ADJUSTMENT bloqueado no FOR UPDATE do processo" });
      hold2.release();
      await hold2.holder;
      const adjustmentError = expectRejected(await adjustment, "ADJUSTMENT perdedor da corrida");
      assert.equal(isDomainError(adjustmentError, 422, "fiscal_rito_required"), true, `esperado 422, veio ${describeError(adjustmentError)}`);
      const [adj] = await admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id = ${tenantId}::uuid AND process_id = ${s2.processId}::uuid AND kind = 'ADJUSTMENT'`;
      assert.equal(adj.n, 0, "nenhum ADJUSTMENT gravado na corrida");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-16 — ADJUSTMENT manual negativo com nota viva exige rito e não grava.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-16 ADJUSTMENT manual negativo com nota viva exige rito e não grava", async () => {
    const tenantId = await createTenant("t04c16");
    try {
      const s = await seedAdjustmentScenario(tenantId, { fiscalStatus: "CONFIRMED" });
      const before = await snapshot(tenantId, s.processId);
      await assert.rejects(
        chargeRepository.createManualCharge(adjustmentInput(tenantId, s.processId, s.userId, "-10.00")),
        (error: unknown) => isDomainError(error, 422, "fiscal_rito_required"),
        "ADJUSTMENT negativo com nota viva recusa 422",
      );
      assert.deepEqual(await snapshot(tenantId, s.processId), before, "nenhum ADJUSTMENT foi gravado");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-17 — ADJUSTMENT manual: positivo com nota viva exige rito; terminal, zero e não-ADJUSTMENT passam.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-17 ADJUSTMENT manual: positivo com nota viva exige rito; terminal, zero e não-ADJUSTMENT não consultam a D7", async () => {
    const tenantId = await createTenant("t04c17");
    try {
      // Positivo + nota viva ⇒ 422 (Emenda 4: ambos os sinais consultam a D7).
      const positive = await seedAdjustmentScenario(tenantId, { fiscalStatus: "CONFIRMED" });
      await assert.rejects(
        chargeRepository.createManualCharge(adjustmentInput(tenantId, positive.processId, positive.userId, "5.00")),
        (error: unknown) => isDomainError(error, 422, "fiscal_rito_required"),
        "ADJUSTMENT positivo com nota viva recusa 422",
      );

      // Terminal (REJECTED) ⇒ passa.
      const terminal = await seedAdjustmentScenario(tenantId, { fiscalStatus: "REJECTED" });
      const createdTerminal = await chargeRepository.createManualCharge(adjustmentInput(tenantId, terminal.processId, terminal.userId, "-10.00"));
      assert.equal(createdTerminal.kind, "ADJUSTMENT");
      assert.equal(createdTerminal.totalAmount, "-10.00", "terminal deixa gravar o ADJUSTMENT negativo");

      // Zero ⇒ passa (não é ajuste; a D7 não é consultada).
      const zero = await seedAdjustmentScenario(tenantId, { fiscalStatus: "CONFIRMED" });
      const createdZero = await chargeRepository.createManualCharge(adjustmentInput(tenantId, zero.processId, zero.userId, "0.00"));
      assert.equal(createdZero.kind, "ADJUSTMENT");

      // Não-ADJUSTMENT (ADDITIONAL) ⇒ passa (a D7 não é consultada).
      const extra = await seedAdjustmentScenario(tenantId, { fiscalStatus: "CONFIRMED" });
      const createdExtra = await chargeRepository.createManualCharge(adjustmentInput(tenantId, extra.processId, extra.userId, "12.00", "ADDITIONAL"));
      assert.equal(createdExtra.kind, "ADDITIONAL");
    } finally {
      await teardownTenant(tenantId);
    }
  });

  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  // T04C-20 — correção da data de entrada com nota viva no Postgres exige rito e faz rollback integral.
  // ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T04C-20 correção da data de entrada com nota viva exige rito e faz rollback integral", async () => {
    const tenantId = await createTenant("t04c20");
    try {
      const h = await setupEntryCorrection(tenantId);
      const asOf = new Date("2026-01-06T03:00:00.000Z");
      const processId = await h.createProcessAt(new Date("2026-01-01T03:00:00.000Z"), asOf);
      const dailies = await admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: processId, kind: "DAILY" }, orderBy: { period_seq: "asc" } });
      assert.equal(dailies.length, 5, "pré-condição: cinco diárias acumuladas");
      await seedFiscalDoc({ tenantId, processId, chargeId: dailies[0].id, userId: h.approverId, config: h.config, status: "CONFIRMED" });

      const before = await snapshot(tenantId, processId);
      await assert.rejects(
        h.impound.update(h.requester as never, processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" }),
        (error: unknown) => isDomainError(error, 422, "fiscal_rito_required"),
        "correção que estorna com nota viva recusa 422",
      );
      assert.deepEqual(await snapshot(tenantId, processId), before, "rollback integral: entrada, eventos e estornos intactos");
    } finally {
      await teardownTenant(tenantId);
    }
  });
}
