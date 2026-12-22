import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import type { LegacyM09Row } from "../src/modules/legacy-import/importers/m09.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-GRV-M09-AUTORIZACAO-APAGADA — recarga no Postgres, com papel NOSUPERUSER NOBYPASSRLS e duas organizações
// que têm o mesmo reboque (mesma placa e mesmo número de origem).

const connectionString = process.env.DATABASE_URL;
const ABC = "ABC1234";
const DEF = "DEF5678";

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1)
  .map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });

function linha(ate: string, extra: LegacyM09Row = {}): LegacyM09Row {
  return { va_id: 1, va_empresa: 8, va_placa_reboque: ABC, va_placa: "", va_liberado_ate: ate, va_apagado: "N", ...extra };
}

if (!connectionString) {
  test("T-04 recarga no banco real exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  test("T-04 recarga no banco real tira a autorização antiga e não toca outra organização", async () => {
    const admin = createPrismaClient(connectionString);
    try {
      const role = await createEphemeralRole(admin, connectionString);
      try {
        const posture = await role.client.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
        assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
        const repository = new PrismaLegacyImportRepository(role.client as unknown as PrismaClient);

        const organizacao = async (nome: string) => {
          const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
          const tenant = await admin.tenant.create({ data: { name: `M09 ${nome} ${suffix}`, slug: `grv-m09-${suffix}` } });
          const tenantId = tenant.id;
          const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: `Filial ${suffix}`, code: `F-${suffix}` } });
          const supplier = await admin.supplier.create({ data: { tenant_id: tenantId, name: `Prestador ${suffix}` } });
          const novoLote = () => repository.createBatch(tenantId, {
            sourceSnapshot: `sintetico-${randomUUID()}`, extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
          });
          const primeiro = await novoLote();
          await repository.putRecordMap(tenantId, {
            sourceSystem: "patio_legacy", sourceTable: "auto_socorro", sourceKey: "26", targetModel: "Supplier",
            targetId: supplier.id, relationType: "1:1", importBatchId: primeiro.id,
          });
          const carregar = async (placas: readonly string[], ...autorizacoes: LegacyM09Row[]) => {
            const lote = await novoLote();
            return repository.projectM09Foundation!(tenantId, {
              sourceSystem: "patio_legacy", importBatchId: lote.id, inventory,
              reboqueRows: placas.map((placa, index) => ({
                rb_id: index + 1, rb_empresa: 8, rb_placa: placa, rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N",
              })),
              veiculoAutorizadoRows: autorizacoes,
              sourceOrganizationMap: { "8": branch.id },
            });
          };
          // Lido pelo papel sem bypass, dentro da organização: [data do reboque 1, data do reboque 2].
          const reboques = () => withTenantRls(role.client, tenantId, async (tx) => {
            const maps = await tx.legacyRecordMap.findMany({
              where: { tenant_id: tenantId, source_table: "reboques", target_model: "ProviderVehicle" }, orderBy: { source_key: "asc" }, select: { target_id: true },
            });
            const rows = await tx.providerVehicle.findMany({ where: { tenant_id: tenantId } });
            return maps.map((map) => rows.find((row) => row.id === map.target_id)!);
          });
          const datas = async () => (await reboques()).map((row) => row.authorized_until?.toISOString().slice(0, 10) ?? null);
          // Edição de pessoa no cadastro do ERP.
          const pessoa = async (posicao: number, data: string) => {
            const { id } = (await reboques())[posicao]!;
            await withTenantRls(role.client, tenantId, (tx) => tx.providerVehicle.update({
              where: { tenant_id_id: { tenant_id: tenantId, id } }, data: { authorized_until: new Date(`${data}T00:00:00.000Z`) },
            }));
          };
          return { carregar, reboques, datas, pessoa };
        };

        const b = await organizacao("B");
        await b.carregar([ABC, DEF], linha("2027-01-15"));
        const bAntes = await b.reboques();
        assert.deepEqual(await b.datas(), ["2027-01-15", null]);

        const casos: ReadonlyArray<{ nome: string; linha: LegacyM09Row; placas?: [string, string]; datas: (string | null)[] }> = [
          { nome: "apagada", linha: linha("2026-12-28", { va_apagado: "S" }), datas: [null, null] },
          { nome: "data impossível", linha: linha("2026-02-31"), datas: [null, null] },
          { nome: "placa inválida", linha: linha("2026-12-28", { va_placa_reboque: "??" }), datas: [null, null] },
          { nome: "outra placa", linha: linha("2026-12-28", { va_placa_reboque: DEF }), datas: [null, "2026-12-28"] },
          { nome: "empresa sem de-para", linha: linha("2026-12-28", { va_empresa: 99 }), datas: [null, null] },
          { nome: "dois reboques, linha apagada", linha: linha("2026-12-28", { va_apagado: "S" }), placas: [ABC, ABC], datas: [null, null] },
          { nome: "dois reboques, data encurtada", linha: linha("2026-12-20"), placas: [ABC, ABC], datas: [null, null] },
          { nome: "dois reboques, linha ainda válida", linha: linha("2026-12-28"), placas: [ABC, ABC], datas: [null, null] },
        ];
        for (const caso of casos) {
          const a = await organizacao("A");
          const primeira = await a.carregar([ABC, DEF], linha("2026-12-28"));
          assert.deepEqual(await a.datas(), ["2026-12-28", null], `${caso.nome}: a primeira carga autoriza`);
          assert.deepEqual(await a.carregar([ABC, DEF], linha("2026-12-28")), primeira, `${caso.nome}: repetir a carga dá o mesmo resultado`);
          assert.deepEqual(await a.datas(), ["2026-12-28", null], `${caso.nome}: repetir a carga não muda a data`);

          await a.carregar(caso.placas ?? [ABC, DEF], caso.linha);
          assert.deepEqual(await a.datas(), caso.datas, caso.nome);
          await a.carregar(caso.placas ?? [ABC, DEF], caso.linha);
          assert.deepEqual(await a.datas(), caso.datas, `${caso.nome}: repetida`);
        }

        // A linha que já autorizou vários reboques deixa de valer: nenhum fica autorizado.
        const quatro = ["AAA1111", "BBB2222", "CCC3333", "DDD4444"];
        const nenhum = [null, null, null, null];
        for (const trocas of [1, 2, 3]) {
          for (const [nome, fim] of [
            ["data impossível", { va_liberado_ate: "2026-02-31" }],
            ["empresa sem de-para", { va_empresa: 99 }],
          ] as const) {
            const a = await organizacao("T");
            for (let i = 0; i <= trocas; i += 1) await a.carregar(quatro, linha(`2027-01-1${i}`, { va_placa_reboque: quatro[i] }));
            assert.deepEqual(await a.datas(), nenhum.map((_, i) => (i === trocas ? `2027-01-1${trocas}` : null)));
            await a.carregar(quatro, linha(`2027-01-1${trocas}`, { va_placa_reboque: quatro[trocas], ...fim }));
            assert.deepEqual(await a.datas(), nenhum, `${trocas} troca(s), ${nome}`);
          }
        }

        // A data dada por outra linha e a posta por pessoa ficam.
        const c = await organizacao("C");
        const tres = quatro.slice(0, 3);
        await c.carregar(tres, linha("2027-01-10", { va_placa_reboque: tres[0] }));
        await c.carregar(tres, linha("2027-01-11", { va_placa_reboque: tres[1] }), linha("2027-03-10", { va_id: 2, va_placa_reboque: tres[0] }));
        await c.carregar(tres, linha("2027-01-12", { va_placa_reboque: tres[2] }));
        await c.pessoa(1, "2027-05-01");
        assert.deepEqual(await c.datas(), ["2027-03-10", "2027-05-01", "2027-01-12"]);
        await c.carregar(tres, linha("2026-02-31", { va_placa_reboque: tres[2] }));
        assert.deepEqual(await c.datas(), ["2027-03-10", "2027-05-01", null], "só sai a data que a própria linha deu");

        assert.deepEqual(await b.reboques(), bAntes, "a organização B não muda em nenhuma coluna");
      } finally {
        await role.drop();
      }
    } finally {
      await admin.$disconnect();
    }
  });
}
