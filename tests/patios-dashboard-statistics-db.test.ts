// B-LEG-M13-06 (fatia 06a) — estatísticas por período do painel de pátios: caminho PostgreSQL
// (CORE_SAAS_PERSISTENCE=prisma). Cobre T-09, T-21, T-22, T-23, T-24, T-25, T-26, T-28 e o lado -db de T-06
// (rótulos/ordem/zero honesto com dados reais) do plano (Emendas 2/3; D-DONO-0612-M13-06).
//
// Contrato testado (Emenda 3 §E3.1/§E3.2):
//   - janela meio-aberta [startDate 00:00, endDate+1d 00:00) em UTC; corte = min(endExclusive, now);
//   - restrição ativa no corte: valid_from < corte E (valid_to nulo OU valid_to >= corte);
//   - Pendências Financeiras = FINANCING ativa no corte ∪ débito em aberto no corte, contado UMA vez;
//   - percentual = quantidade*100/apreendidos com 2 casas; base zero = null;
//   - lista analítica = coorte (processos ENTRADOS no período).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, beforeEach } from "node:test";

// Uma referência por cenário: a semente e a consulta não podem mudar de dia após um await.
beforeEach((t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
});

const connectionString = process.env.DATABASE_URL;

type BootstrapClient = any;

function uniq(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function bootstrap(connection: string) {
  const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
  const { RlsPatiosDashboardRepository } = await import("../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: connection }) });
  return { client, repo: new RlsPatiosDashboardRepository(client) };
}

// Semeia uma organização com processos, restrições e encargos para os testes -db.
async function seedStatisticsScenario(
  client: BootstrapClient,
  suffix: string,
  seedFn: (tx: any, tenantId: string, profileId: string) => Promise<Record<string, any>>,
) {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Stats ${suffix}`, slug: `stats-${suffix}` } });
  const tenantId = tenant.id;

  const result = await withTenantRls(client, tenantId, async (tx: any) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantId}::uuid, 'Perfil Stats', 'PUBLIC_AGREEMENT') RETURNING id
    `;
    return seedFn(tx, tenantId, profile.id);
  });

  return { tenantId, ...result };
}

// Helper: insere processo com entered_at
async function insertProcess(tx: any, tenantId: string, profileId: string, enteredAt: Date, status = "ACTIVE_CUSTODY"): Promise<string> {
  const [proc] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
     VALUES ('${tenantId}'::uuid, '${profileId}'::uuid, 'Autoridade', true, 'Placa adulterada', '${status}', '${enteredAt.toISOString()}'::timestamptz, 1, '${"a".repeat(64)}')
     RETURNING id`,
  );
  await tx.$executeRawUnsafe(
    `INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
     VALUES ('${tenantId}'::uuid, '${proc.id}'::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"IN_REMOVAL"}'::jsonb, '${enteredAt.toISOString()}', '${"b".repeat(64)}', '${"a".repeat(64)}')`,
  );
  return proc.id;
}

// Helper: insere restrição legal
async function insertRestriction(
  tx: any, tenantId: string, processId: string, type: string,
  validFrom: Date, validTo?: Date, legacyBlockCode?: string, reason = "Test reason",
  closureReason?: string,
): Promise<void> {
  await tx.$executeRawUnsafe(
    `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, origin, valid_from, valid_to, legacy_block_code, reason, closure_reason)
     VALUES ('${tenantId}'::uuid, '${processId}'::uuid, '${type}', 'MANUAL', '${validFrom.toISOString()}'::timestamptz, ${validTo ? `'${validTo.toISOString()}'::timestamptz` : "NULL"}, ${legacyBlockCode ? `'${legacyBlockCode}'` : "NULL"}, '${reason}', ${validTo ? (closureReason ? `'${closureReason}'` : "'Test closure'") : "NULL"})`,
  );
}

// Helper: insere encargo (process_charge)
async function insertCharge(
  tx: any, tenantId: string, processId: string,
  kind: string, totalAmount: string, settledAt?: Date, adjustmentOf?: string, createdAt?: Date,
): Promise<string> {
  const [charge] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at, adjustment_of_charge_id, created_at)
     VALUES ('${tenantId}'::uuid, '${processId}'::uuid, '${kind}', 1, CASE WHEN '${totalAmount}'::numeric >= 0 THEN '${totalAmount}'::numeric ELSE '0'::numeric END, '${totalAmount}'::numeric, ${settledAt ? `'${settledAt.toISOString()}'::timestamptz` : "NULL"}, ${adjustmentOf ? `'${adjustmentOf}'::uuid` : "NULL"}, ${createdAt ? `'${createdAt.toISOString()}'::timestamptz` : "now()"})
     RETURNING id`,
  );
  return charge.id;
}

// Helper: insere liberação (saída)
async function insertRelease(tx: any, tenantId: string, processId: string, releasedAt: Date): Promise<void> {
  await tx.$executeRawUnsafe(
    `INSERT INTO impound_releases (tenant_id, process_id, status, released_at)
     VALUES ('${tenantId}'::uuid, '${processId}'::uuid, 'COMPLETED', '${releasedAt.toISOString()}'::timestamptz)`,
  );
}

async function teardown(client: BootstrapClient, tenantId: string): Promise<void> {
  try {
    await client.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRawUnsafe(`DELETE FROM process_charges WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM process_legal_restrictions WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_releases WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_outbox_events WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
    });
    await client.tenant.deleteMany({ where: { id: tenantId } });
  } finally {
    await client.$disconnect();
  }
}

function yyyymmdd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

// ── Testes ──────────────────────────────────────────────────────────────────────────

if (!connectionString) {
  test("Patios dashboard statistics -db requires DATABASE_URL", {
    skip: "Set DATABASE_URL, start PostgreSQL and run migrations to execute this test.",
  });
} else {
  // T-09 · Isolamento cross-tenant: processo do tenant A não aparece nas estatísticas do tenant B
  test("T-09 · isolamento cross-tenant: processo de A não vaza para B", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();
    const cutoff = new Date();

    // Tenant A: 1 processo com restrição RENAJUD
    const ctxA = await seedStatisticsScenario(client, `a-${suffix}`, async (tx, tid, pid) => {
      const processId = await insertProcess(tx, tid, pid, new Date(Date.now() - 2 * 86_400_000));
      await insertRestriction(tx, tid, processId, "RENAJUD", new Date(Date.now() - 86_400_000));
      return { processIds: [processId] };
    });

    // Tenant B: sem processos
    const ctxB = await seedStatisticsScenario(client, `b-${suffix}`, async (_tx, _tid, _pid) => ({}));

    try {
      const statsA = await repo.getStatistics({
        tenantId: ctxA.tenantId,
        startDate: yyyymmdd(new Date(Date.now() - 7 * 86_400_000)),
        endDate: yyyymmdd(new Date()),
        start: new Date(Date.now() - 7 * 86_400_000),
        endExclusive: new Date(Date.now() + 86_400_000),
        cutoff,
      });
      assert.equal(statsA.indicators.find(i => i.key === "apprehended")!.count, 1);
      assert.equal(statsA.indicators.find(i => i.key === "renajud")!.count, 1);

      const statsB = await repo.getStatistics({
        tenantId: ctxB.tenantId,
        startDate: yyyymmdd(new Date(Date.now() - 7 * 86_400_000)),
        endDate: yyyymmdd(new Date()),
        start: new Date(Date.now() - 7 * 86_400_000),
        endExclusive: new Date(Date.now() + 86_400_000),
        cutoff,
      });
      assert.equal(statsB.indicators.find(i => i.key === "apprehended")!.count, 0, "B não vê processos de A");
      assert.equal(statsB.indicators.find(i => i.key === "renajud")!.count, 0, "B não vê restrições de A");
    } finally {
      await teardown(client, ctxA.tenantId);
      await teardown(client, ctxB.tenantId);
    }
  });

  // T-21 · Q1 nos três tipos: vigência da restrição no corte do período
  test("T-21 · Q1: vigência das restrições no corte do período (passado)", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();

    // Período: 2026-10-01 a 2026-10-31. Corte = 2026-10-31T23:59:59 (fim do período, passado).
    const periodStart = new Date("2026-10-01T00:00:00.000Z");
    const periodEnd = new Date("2026-11-01T00:00:00.000Z"); // endExclusive
    const cutoff = new Date("2026-10-31T23:59:59.999Z");

    const ctx = await seedStatisticsScenario(client, `t21-${suffix}`, async (tx, tid, pid) => {
      // P1: RENAJUD aberta (valid_to null, valid_from antes do corte) → conta
      const p1 = await insertProcess(tx, tid, pid, new Date("2026-10-05T12:00:00.000Z"));
      await insertRestriction(tx, tid, p1, "RENAJUD", new Date("2026-10-01T00:00:00.000Z"));

      // P2: THEFT encerrada antes do fim do período → NÃO conta
      const p2 = await insertProcess(tx, tid, pid, new Date("2026-10-05T12:00:00.000Z"));
      await insertRestriction(tx, tid, p2, "THEFT", new Date("2026-10-01T00:00:00.000Z"), new Date("2026-10-15T00:00:00.000Z"));

      // P3: FINANCING encerrada exatamente em endExclusive → conta (vigência meio-aberta: valid_to >= corte)
      const p3 = await insertProcess(tx, tid, pid, new Date("2026-10-05T12:00:00.000Z"));
      await insertRestriction(tx, tid, p3, "FINANCING", new Date("2026-10-01T00:00:00.000Z"), periodEnd);

      // P4: RENAJUD com valid_from depois do fim → NÃO conta
      const p4 = await insertProcess(tx, tid, pid, new Date("2026-10-05T12:00:00.000Z"));
      await insertRestriction(tx, tid, p4, "RENAJUD", new Date("2026-11-02T00:00:00.000Z"));

      // P5: THEFT encerrada depois do fim → conta
      const p5 = await insertProcess(tx, tid, pid, new Date("2026-10-05T12:00:00.000Z"));
      await insertRestriction(tx, tid, p5, "THEFT", new Date("2026-10-01T00:00:00.000Z"), new Date("2026-11-15T00:00:00.000Z"));

      return { processIds: [p1, p2, p3, p4, p5] };
    });

    try {
      const stats = await repo.getStatistics({
        tenantId: ctx.tenantId,
        startDate: "2026-10-01",
        endDate: "2026-10-31",
        start: periodStart,
        endExclusive: periodEnd,
        cutoff,
      });

      assert.equal(stats.indicators.find(i => i.key === "apprehended")!.count, 5, "D = 5");
      assert.equal(stats.indicators.find(i => i.key === "renajud")!.count, 1, "só P1 (P4 valid_from depois do fim)");
      assert.equal(stats.indicators.find(i => i.key === "theft")!.count, 1, "só P5 (P2 encerrada antes do fim)");
      assert.equal(stats.indicators.find(i => i.key === "financial_pending")!.count, 1, "só P3 (FINANCING ativa)");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  // T-23 · União financiamento ∪ débito em aberto
  test("T-23 · união: FINANCING ∪ débito em aberto conta UMA vez por processo", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();
    const cutoff = new Date(Date.now() + 10_000); // AGORA + 10s para englobar tudo

    const ctx = await seedStatisticsScenario(client, `t23-${suffix}`, async (tx, tid, pid) => {
      const enteredAt = new Date(new Date().toISOString().slice(0, 10) + "T12:00:00.000Z"); // hoje, dentro do periodo
      // P1: FINANCING ativa
      const p1 = await insertProcess(tx, tid, pid, enteredAt);
      await insertRestriction(tx, tid, p1, "FINANCING", new Date(Date.now() - 2 * 86_400_000));
      // P2: REMOVAL em aberto (não quitada)
      const p2 = await insertProcess(tx, tid, pid, enteredAt);
      await insertCharge(tx, tid, p2, "REMOVAL", "100.00");
      // P3: FINANCING + REMOVAL em aberto (conta UMA vez)
      const p3 = await insertProcess(tx, tid, pid, enteredAt);
      await insertRestriction(tx, tid, p3, "FINANCING", new Date(Date.now() - 2 * 86_400_000));
      await insertCharge(tx, tid, p3, "REMOVAL", "50.00");
      // P4: sem pendência
      const p4 = await insertProcess(tx, tid, pid, enteredAt);
      return { processIds: [p1, p2, p3, p4] };
    });

    try {
      const today = yyyymmdd(new Date());
      const tomorrow = yyyymmdd(new Date(Date.now() + 86_400_000));
      const stats = await repo.getStatistics({
        tenantId: ctx.tenantId,
        startDate: today,
        endDate: today,
        start: new Date(`${today}T00:00:00.000Z`),
        endExclusive: new Date(`${tomorrow}T00:00:00.000Z`),
        cutoff,
      });

      assert.equal(stats.indicators.find(i => i.key === "apprehended")!.count, 4, "D = 4");
      const fp = stats.indicators.find(i => i.key === "financial_pending")!;
      assert.equal(fp.count, 3, "P1 + P2 + P3, cada um uma vez");
      assert.equal(fp.percent, "75.00");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  // T-24 · Débito quitado
  test("T-24 · débito quitado: quitado antes do corte NÃO conta; depois do corte conta", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();
    const cutoff = new Date(Date.now() + 10_000);

    const ctx = await seedStatisticsScenario(client, `t24-${suffix}`, async (tx, tid, pid) => {
      const enteredAt = new Date(new Date().toISOString().slice(0, 10) + "T12:00:00.000Z"); // hoje, dentro do periodo
      // P5: REMOVAL quitada antes do corte → NÃO conta
      const p5 = await insertProcess(tx, tid, pid, enteredAt);
      await insertCharge(tx, tid, p5, "REMOVAL", "80.00", new Date(Date.now() - 2 * 86_400_000)); // quitada ontem
      // P6: REMOVAL quitada depois do corte → conta (estava em aberto no corte)
      const p6 = await insertProcess(tx, tid, pid, enteredAt);
      await insertCharge(tx, tid, p6, "REMOVAL", "60.00", new Date(Date.now() + 86_400_000)); // quitada amanhã
      return { processIds: [p5, p6] };
    });

    try {
      const today = yyyymmdd(new Date());
      const tomorrow = yyyymmdd(new Date(Date.now() + 86_400_000));
      const stats = await repo.getStatistics({
        tenantId: ctx.tenantId,
        startDate: today,
        endDate: today,
        start: new Date(`${today}T00:00:00.000Z`),
        endExclusive: new Date(`${tomorrow}T00:00:00.000Z`),
        cutoff,
      });

      assert.equal(stats.indicators.find(i => i.key === "apprehended")!.count, 2, "D = 2");
      assert.equal(stats.indicators.find(i => i.key === "financial_pending")!.count, 1, "só P6 (P5 quitada antes do corte)");
      const rowP6 = stats.analyticalList.find(r => r.debts === "60.00");
      assert.ok(rowP6, "P6 aparece com R$ 60.00 em aberto");
      assert.equal(rowP6!.financingFlag, false);
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  // T-25 · Ajuste não é débito
  test("T-25 · ajuste não conta como débito em aberto; líquido reflete ajuste antes do corte", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();
    const cutoff = new Date(Date.now() + 10_000);

    const ctx = await seedStatisticsScenario(client, `t25-${suffix}`, async (tx, tid, pid) => {
      const enteredAt = new Date(new Date().toISOString().slice(0, 10) + "T12:00:00.000Z"); // hoje, dentro do periodo
      // P7: REMOVAL quitada + ADJUSTMENT posterior → NÃO conta (a REMOVAL foi quitada, ajuste não é débito)
      const p7 = await insertProcess(tx, tid, pid, enteredAt);
      const p7charge = await insertCharge(tx, tid, p7, "REMOVAL", "200.00", new Date(Date.now() - 2 * 86_400_000));
      await insertCharge(tx, tid, p7, "ADJUSTMENT", "-50.00", undefined, p7charge);
      // P8: REMOVAL 100 aberta + ajuste -30 antes do corte + ajuste -20 depois do corte = 70
      const p8 = await insertProcess(tx, tid, pid, enteredAt);
      const p8charge = await insertCharge(tx, tid, p8, "REMOVAL", "100.00");
      await insertCharge(tx, tid, p8, "ADJUSTMENT", "-30.00", undefined, p8charge);
      // ajuste -20 COM created_at DEPOIS do corte → NÃO entra no líquido do corte; com M29 entra e P8 vira 50.00
      await insertCharge(tx, tid, p8, "ADJUSTMENT", "-20.00", undefined, p8charge, new Date(Date.now() + 60_000));
      return { processIds: [p7, p8] };
    });

    try {
      const today = yyyymmdd(new Date());
      const tomorrow = yyyymmdd(new Date(Date.now() + 86_400_000));
      const stats = await repo.getStatistics({
        tenantId: ctx.tenantId,
        startDate: today,
        endDate: today,
        start: new Date(`${today}T00:00:00.000Z`),
        endExclusive: new Date(`${tomorrow}T00:00:00.000Z`),
        cutoff,
      });

      assert.equal(stats.indicators.find(i => i.key === "apprehended")!.count, 2, "D = 2");
      assert.equal(stats.indicators.find(i => i.key === "financial_pending")!.count, 1, "só P8 (P7 quitada, ajuste não é débito)");
      const rowP8 = stats.analyticalList.find(r => r.debts !== "0.00" && r.debts !== "200.00");
      assert.ok(rowP8, "P8 aparece com líquido após ajuste");
      // P8: 100 - 30 = 70 (ajuste -20 depois do corte não entra no líquido do corte)
      assert.equal(rowP8!.debts, "70.00");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  // T-26 · Linha criada depois do corte não conta
  test("T-26 · encargo criado depois do corte não conta como débito em aberto", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();

    // Corte NO PASSADO: só encargos criados antes dele contam
    const cutoff = new Date(Date.now() - 60_000); // 1 minuto atrás

    const ctx = await seedStatisticsScenario(client, `t26-${suffix}`, async (tx, tid, pid) => {
      const enteredAt = new Date(Date.now() - 2 * 86_400_000);
      // P9: REMOVAL criada agora (depois do corte) → NÃO conta
      const p9 = await insertProcess(tx, tid, pid, enteredAt);
      await insertCharge(tx, tid, p9, "REMOVAL", "90.00");
      return { processIds: [p9] };
    });

    try {
      const startDate = yyyymmdd(new Date(Date.now() - 7 * 86_400_000));
      const endDate = yyyymmdd(new Date());
      const stats = await repo.getStatistics({
        tenantId: ctx.tenantId,
        startDate,
        endDate,
        start: new Date(`${startDate}T00:00:00.000Z`),
        endExclusive: new Date(Date.now() + 86_400_000),
        cutoff,
      });

      assert.equal(stats.indicators.find(i => i.key === "apprehended")!.count, 1, "D = 1 (entrada no período)");
      assert.equal(stats.indicators.find(i => i.key === "financial_pending")!.count, 0, "P9: encargo criado depois do corte não conta");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  // T-28 · Isolamento das duas fontes (org B com dados não afeta org A)
  test("T-28 · isolamento: FINANCING e débitos de B não contaminam estatísticas de A", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();
    const cutoff = new Date(Date.now() + 10_000);

    // Org A: 1 processo sem pendências
    const ctxA = await seedStatisticsScenario(client, `a-${suffix}`, async (tx, tid, pid) => {
      const pA = await insertProcess(tx, tid, pid, new Date(new Date().toISOString().slice(0, 10) + "T12:00:00.000Z"));
      return { processIds: [pA] };
    });

    // Org B: 1 processo com FINANCING + débito
    const ctxB = await seedStatisticsScenario(client, `b-${suffix}`, async (tx, tid, pid) => {
      const pB = await insertProcess(tx, tid, pid, new Date(new Date().toISOString().slice(0, 10) + "T12:00:00.000Z"));
      await insertRestriction(tx, tid, pB, "FINANCING", new Date(Date.now() - 2 * 86_400_000));
      await insertCharge(tx, tid, pB, "REMOVAL", "200.00");
      return { processIds: [pB] };
    });

    try {
      const today = yyyymmdd(new Date());
      const tomorrow = yyyymmdd(new Date(Date.now() + 86_400_000));

      const statsA = await repo.getStatistics({
        tenantId: ctxA.tenantId,
        startDate: today,
        endDate: today,
        start: new Date(`${today}T00:00:00.000Z`),
        endExclusive: new Date(`${tomorrow}T00:00:00.000Z`),
        cutoff,
      });
      assert.equal(statsA.indicators.find(i => i.key === "apprehended")!.count, 1, "A: 1 apreendido");
      assert.equal(statsA.indicators.find(i => i.key === "financial_pending")!.count, 0, "A: sem pendência (B não vaza)");

      const statsB = await repo.getStatistics({
        tenantId: ctxB.tenantId,
        startDate: today,
        endDate: today,
        start: new Date(`${today}T00:00:00.000Z`),
        endExclusive: new Date(`${tomorrow}T00:00:00.000Z`),
        cutoff,
      });
      assert.equal(statsB.indicators.find(i => i.key === "apprehended")!.count, 1, "B: 1 apreendido");
      assert.equal(statsB.indicators.find(i => i.key === "financial_pending")!.count, 1, "B: FINANCING ∪ débito");
    } finally {
      await teardown(client, ctxA.tenantId);
      await teardown(client, ctxB.tenantId);
    }
  });

  // T-22 · Coorte: restrição ativa + débito em aberto com entered_at FORA do período
  test("T-22 · coorte: restrição ativa + débito em aberto com entered_at FORA do período não entram no numerador nem em D", async () => {
    const { client, repo } = await bootstrap(connectionString!);
    const suffix = uniq();
    const cutoff = new Date(Date.now() + 10_000);

    const ctx = await seedStatisticsScenario(client, `t22-${suffix}`, async (tx, tid, pid) => {
      // Processo que entrou ONTEM (fora do período de hoje)
      const yesterday = new Date(Date.now() - 24 * 3_600_000);
      const pOut = await insertProcess(tx, tid, pid, yesterday);
      // FINANCING ativa
      await insertRestriction(tx, tid, pOut, "FINANCING", new Date(Date.now() - 2 * 3_600_000));
      // Débito REMOVAL em aberto
      await insertCharge(tx, tid, pOut, "REMOVAL", "80.00");
      return { processIds: [pOut] };
    });

    try {
      const today = yyyymmdd(new Date());
      const tomorrow = yyyymmdd(new Date(Date.now() + 86_400_000));
      const stats = await repo.getStatistics({
        tenantId: ctx.tenantId,
        startDate: today,
        endDate: today,
        start: new Date(`${today}T00:00:00.000Z`),
        endExclusive: new Date(`${tomorrow}T00:00:00.000Z`),
        cutoff,
      });

      assert.equal(stats.indicators.find(i => i.key === "apprehended")!.count, 0, "D = 0 (entrada fora do período)");
      assert.equal(stats.indicators.find(i => i.key === "financial_pending")!.count, 0, "financiamento ∪ débito só vale DENTRO da coorte");
      assert.deepEqual(stats.analyticalList, [], "lista analítica vazia");
      for (const indicator of stats.indicators) {
        assert.equal(indicator.percent, null, `D = 0 → ${indicator.key} null`);
      }
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });
}
