// Trem 2212c — união do #1082 (volta de diárias em fatias) com o #1092 (anulado não gera diária). Nenhum dos dois PRs,
// sozinho, prova que a CONTAGEM do que falta também exclui o anulado. Sonda do julgador do #1092, trazida como está.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
process.env.CORE_SAAS_PERSISTENCE = "memory"; process.env.LOG_LEVEL = "silent";
const url = process.env.DATABASE_URL!; const D = 86_400_000;
const { createPrismaClient } = await import("../src/database/pg-connection.js");
const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
const { ChargeService } = await import("../src/modules/charging/charge.service.js");
const admin = createPrismaClient(url); let role: EphemeralRole;
before(async () => { role = await createEphemeralRole(admin, url); });
after(async () => { await role?.drop(); await admin.$disconnect(); });
const service = () => new ChargeService(new RlsPrismaChargeRepository(role.client), async () => ({ id: randomUUID(), tenantId: "s", priceTableId: randomUUID(), name: "D", unitPrice: 10, currency: "BRL", origin: "test", status: "active", isActive: true, createdAt: new Date(), updatedAt: new Date() }));
async function org() {
  const x = randomUUID().slice(0, 8); const t = await admin.tenant.create({ data: { name: `U ${x}`, slug: `u-${x}` } });
  const c = await admin.serviceCatalog.create({ data: { tenant_id: t.id, name: "D" } });
  const p = await admin.jurisdictionProfile.create({ data: { tenant_id: t.id, name: x, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: c.id } });
  return { t: t.id, p: p.id };
}
// forma: V = vivo; N = anulado novo (congelado); A = anulado antigo (sem frozen_at). Ids em ordem.
async function seed(o: { t: string; p: string }, forma: string, now: Date) {
  await admin.$executeRawUnsafe(`INSERT INTO impound_processes (id, tenant_id, profile_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, status, entered_at, voided_at, frozen_at)
    SELECT ('0000' || substr($1::text,1,4) || '-' || substr($1::text,5,4) || '-4000-8000-' || lpad(g::text,12,'0'))::uuid, $1::uuid, $2::uuid, 'TST'||lpad(g::text,5,'0'),'M','M','C','A',false,
      CASE WHEN f='V' THEN 'ACTIVE_CUSTODY' ELSE 'CANCELLED' END, $3::timestamptz, CASE WHEN f<>'V' THEN $4::timestamptz END, CASE WHEN f='N' THEN $4::timestamptz END
    FROM (SELECT g, substr($5::text, g, 1) f FROM generate_series(1, length($5::text)) g) q`, o.t, o.p, new Date(now.getTime() - D), now, forma);
}
const falta = async (t: string, cur: string | null) => (await admin.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int n FROM impound_processes WHERE tenant_id=$1::uuid AND status<>'CANCELLED' AND ($2::uuid IS NULL OR id>$2::uuid)", t, cur))[0]!.n;
const conta = async (t: string) => (await admin.$queryRawUnsafe<Array<{ vivos: number; anulados: number }>>("SELECT count(*) FILTER (WHERE p.status<>'CANCELLED')::int vivos, count(*) FILTER (WHERE p.status='CANCELLED')::int anulados FROM process_charges c JOIN impound_processes p ON p.id=c.process_id WHERE c.tenant_id=$1::uuid AND c.kind='DAILY'", t))[0]!;
async function volta(t: string, now: Date, max: number, entre?: () => Promise<void>) {
  const s = service(); const fatias: unknown[] = []; let proc = 0;
  for (let i = 0; i < 30; i += 1) {
    const r = await s.accrueTenantSlice(t, { clock: () => now.getTime(), maxProcesses: max, maxMs: Number.POSITIVE_INFINITY, minIntervalMs: 0 });
    proc += r.processed; const run = await admin.dailyAccrualRun.findUniqueOrThrow({ where: { id: r.runId! } }) as unknown as { cursor_process_id: string | null; remaining_count: number; processed_count: number };
    const real = await falta(t, run.cursor_process_id);
    fatias.push(`${r.outcome} visitou=${r.processed} falta=${r.remaining} gravado=${run.remaining_count} real=${real}`);
    assert.deepEqual([r.remaining, run.remaining_count], [real, real], `falta certa: ${fatias.join(" | ")}`);
    if (r.outcome === "completed") return { fatias, proc, total: run.processed_count };
    if (i === 0) await entre?.();
  }
  assert.fail(`a volta não terminou: ${fatias.join(" | ")}`);
}
test("U1 450 processos, um terço anulado no meio, fatias de 100: total certo e a volta termina", async () => {
  const o = await org(); const now = new Date(); await seed(o, "VNVAVV".repeat(75), now);
  const r = await volta(o.t, now, 100); console.log("# U1", JSON.stringify(r), JSON.stringify(await conta(o.t)));
  assert.deepEqual([r.proc, r.total, await conta(o.t)], [300, 300, { vivos: 300, anulados: 0 }]);
});
test("U2 dez vivos ainda não visitados são anulados entre a 1ª e a 2ª fatia", async () => {
  const o = await org(); const now = new Date(); await seed(o, "VAV".repeat(100), now);
  const r = await volta(o.t, now, 80, async () => { const n = await admin.$executeRawUnsafe("UPDATE impound_processes SET status='CANCELLED', voided_at=$2::timestamptz WHERE id IN (SELECT id FROM impound_processes WHERE tenant_id=$1::uuid AND status<>'CANCELLED' ORDER BY id DESC LIMIT 10)", o.t, now); assert.equal(n, 10); });
  console.log("# U2", JSON.stringify(r), JSON.stringify(await conta(o.t)));
  assert.deepEqual([r.proc, await conta(o.t)], [190, { vivos: 190, anulados: 0 }]);
});
test("U3 cauda só de anulados e fatia do tamanho exato: termina na hora; organização só de anulados termina em zero", async () => {
  const now = new Date(); const o = await org(); await seed(o, "V".repeat(200) + "A".repeat(150) + "N".repeat(50), now);
  const r = await volta(o.t, now, 200); const z = await org(); await seed(z, "AN".repeat(120), now); const q = await volta(z.t, now, 50);
  console.log("# U3", JSON.stringify(r), JSON.stringify(q), JSON.stringify(await conta(z.t)));
  assert.deepEqual([r.proc, r.fatias.length, q.proc, q.fatias.length, await conta(z.t)], [200, 1, 0, 1, { vivos: 0, anulados: 0 }]);
});
