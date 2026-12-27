// B-LEG-M05-11 · T-VIG-01/02 -db — vigência da tarifa Stripe no Postgres real: data ambígua ou dia
// inexistente é recusado ANTES da escrita (nenhuma linha criada, nem o rolamento 2031-02-30 → 2031-03-02
// que o parser frouxo produz), e o timestamp ISO com fuso explícito preserva o instante exato no
// timestamptz (equivalente em UTC), usado pelo resolve no corte da vigência.
// Destino: GitHub CI (job backend-postgres), via tests/fixtures/ci-routing/b-leg-m05-11-vigencia-tarifa-db.json.

import "dotenv/config";

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { PrismaProviderTariffRepository } from "../src/modules/subscription-billing/providers/provider-tariff.prisma.js";
import { ProviderTariffError, ProviderTariffService } from "../src/modules/subscription-billing/providers/provider-tariff.service.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M05-11 vigencia-tarifa-db exige DATABASE_URL e banco migrado", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  type Admin = import("@prisma/client").PrismaClient;
  let adminPromise: Promise<Admin> | undefined;
  const admin = () => (adminPromise ??= import("@prisma/client").then(async ({ PrismaClient }) => {
    const client = new PrismaClient({ adapter: createPgAdapter(connectionString!) });
    await client.billingProviderConfig.upsert({
      where: { provider: "stripe" },
      create: { provider: "stripe", kind: "payment", environment: "sandbox" },
      update: {},
    });
    return client;
  }));

  after(async () => {
    if (!adminPromise) return;
    await (await adminPromise).$disconnect();
  });

  const service = async () => new ProviderTariffService(new PrismaProviderTariffRepository(await admin()));
  const DIMENSIONS = { provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0 } as const;
  const payload = (effectiveFrom: string) => ({
    currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0,
    fixedFeeCents: 100, percentageRateMicros: 2500000, calculationRule: "gross_up_minimum_net_v1",
    effectiveFrom,
  });

  test("T-VIG-01-db · vigência ambígua ou dia inexistente é recusada antes da escrita e não cria versão (nem rola)", async () => {
    const svc = await service();
    for (const effectiveFrom of ["01/12/2031", "2031-02-30T00:00:00Z", "2031-12-01", "2031-12-01T00:00:00"]) {
      const error = await svc.create("stripe", payload(effectiveFrom), null).then(() => null, (thrown: unknown) => thrown);
      assert.ok(error instanceof ProviderTariffError, `${effectiveFrom}: esperado ProviderTariffError, veio ${String(error)}`);
      assert.equal(error.code, "provider_tariff_invalid", `${effectiveFrom}: ${error.message}`);
      assert.equal(error.statusCode, 422);
    }
    // Nada foi escrito: nem as leituras literais, nem o que o parser frouxo produziria
    // (2031-02-30 rolado para 2031-03-02; datas sem fuso gravadas como meia-noite local ou UTC).
    const rows = await (await admin()).$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM billing_provider_tariffs
       WHERE provider='stripe' AND effective_from IN (
         '2031-03-02T00:00:00Z','2031-01-12T00:00:00Z','2031-01-12T03:00:00Z',
         '2031-12-01T00:00:00Z','2031-12-01T03:00:00Z')`,
    );
    assert.equal(rows[0]!.n, 0, "nenhuma versão rejeitada pode existir no banco");
  });

  test("T-VIG-02-db · timestamp ISO com offset grava o instante equivalente em UTC e o resolve o usa no corte", async () => {
    const svc = await service();
    const created = await svc.create("stripe", payload("2031-06-01T00:00:00-03:00"), null);
    assert.equal(created.effectiveFrom.toISOString(), "2031-06-01T03:00:00.000Z");
    const stored = await (await admin()).$queryRawUnsafe<Array<{ iso: string }>>(
      `SELECT to_char(effective_from AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS iso
       FROM billing_provider_tariffs
       WHERE provider='stripe' AND effective_from='2031-06-01T03:00:00Z'::timestamptz`,
    );
    assert.deepEqual(stored.map((row) => row.iso), ["2031-06-01T03:00:00.000Z"], "o timestamptz guarda o instante UTC exato");
    const atCut = await svc.resolve(DIMENSIONS, new Date("2031-06-01T03:00:00.000Z"));
    assert.equal(atCut.id, created.id, "no corte do instante gravado, a versão vigente é a criada");
  });
}
