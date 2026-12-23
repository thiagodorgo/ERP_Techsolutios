import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-01 — drill da migração aditiva 20261203120000_m04_01_financial_foundation:
//   índice único PARCIAL financial_categories_tenant_kind_name_active_key
//   (tenant_id, kind, name) WHERE is_active=true AND tenant_id IS NOT NULL.
// Prova: duplicata ativa colide (23505); inativa/liberada, kind distinto e outro tenant NÃO colidem;
// sob RLS a organização só vê o próprio catálogo, nunca o de outro tenant.
//
// ISOLAMENTO (lição do CI #707): a suíte Postgres roda arquivos EM PARALELO numa base compartilhada
// (scripts/run-postgres-tests.mjs, concorrência 4). O drill do M12-08 conta as categorias GLOBAIS
// (tenant_id NULL) sem GUC e espera exatamente a dele. Por isso ESTE drill NÃO insere linha global:
// a exclusão do catálogo global do predicado é provada pela DEFINIÇÃO do índice (teste 1), e a
// visibilidade do global sob RLS já é coberta pelo drill do M12-08. Só linhas tenant-scoped (tenant
// aleatório por teste) são inseridas — invisíveis sem GUC e isoladas por organização.
// Padrão: leg-m12-08-financial-classifications-migration-drill-db.test.ts.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261203120000_m04_01_financial_foundation";
const INDEX = "financial_categories_tenant_kind_name_active_key";

let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then((module) => module.prisma as PrismaClient));
}

async function expectUniqueViolation(fn: () => Promise<unknown>): Promise<void> {
  await assert.rejects(fn, (error: unknown) => {
    const code = (error as { code?: string })?.code;
    const message = String((error as { message?: string })?.message ?? "");
    return code === "23505" || message.includes("23505") || message.includes("duplicate key") || message.includes("unique");
  });
}

if (!connectionString) {
  test("B-LEG-M04-01 · drill exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill do índice parcial de classificações financeiras.",
  });
} else {
  test(`${MIGRATION}: índice único parcial existe com o predicado (is_active AND tenant_id NOT NULL, que exclui o global)`, async () => {
    const db = await getPrisma();
    const rows = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = '${INDEX}'`,
    )) as Array<{ indexdef: string }>;
    assert.equal(rows.length, 1, "o índice parcial existe");
    const def = rows[0]!.indexdef.toLowerCase();
    assert.ok(def.includes("unique"), "é UNIQUE");
    assert.ok(def.includes("tenant_id") && def.includes("kind") && def.includes("name"), "chave (tenant_id, kind, name)");
    assert.ok(def.includes("is_active") && def.includes("tenant_id is not null"), "predicado parcial entre ativos da organização (global fica fora)");
  });

  test(`${MIGRATION}: duplicata ativa colide; inativa, kind distinto e outro tenant não colidem`, async () => {
    const db = await getPrisma();
    const slugA = `leg-m0401-a-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const slugB = `leg-m0401-b-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [tenantA, tenantB] = (
      await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1), ($2, $2) RETURNING id`, slugA, slugB)
    ) as Array<{ id: string }>;
    const a = tenantA!.id;
    const b = tenantB!.id;

    // ativa original
    await db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name, is_active) VALUES ($1::uuid, 'ORIGEM', 'Guincho', true)`, a);
    // duplicata ATIVA mesmo tenant/kind/nome → 23505
    await expectUniqueViolation(() =>
      db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name, is_active) VALUES ($1::uuid, 'ORIGEM', 'Guincho', true)`, a),
    );
    // kind distinto → ok
    await db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name, is_active) VALUES ($1::uuid, 'HISTORICO', 'Guincho', true)`, a);
    // outro tenant → ok
    await db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name, is_active) VALUES ($1::uuid, 'ORIGEM', 'Guincho', true)`, b);
    // inativar a original libera o nome para uma nova ativa
    await db.$executeRawUnsafe(`UPDATE financial_categories SET is_active = false WHERE tenant_id = $1::uuid AND kind = 'ORIGEM' AND name = 'Guincho' AND is_active = true`, a);
    await db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name, is_active) VALUES ($1::uuid, 'ORIGEM', 'Guincho', true)`, a);
    // duplicata INATIVA não colide (predicado só conta ativos)
    await db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name, is_active) VALUES ($1::uuid, 'ORIGEM', 'Guincho', false)`, a);
    // reativar uma inativa cujo nome já tem ativa → 23505
    await expectUniqueViolation(() =>
      db.$executeRawUnsafe(`UPDATE financial_categories SET is_active = true WHERE tenant_id = $1::uuid AND kind = 'ORIGEM' AND name = 'Guincho' AND is_active = false`, a),
    );
  });

  test(`${MIGRATION}: sob RLS a organização vê o próprio catálogo, nunca o de outro tenant`, async () => {
    const db = await getPrisma();
    const slugA = `leg-m0401-rls-a-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const slugB = `leg-m0401-rls-b-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [tenantA, tenantB] = (
      await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1), ($2, $2) RETURNING id`, slugA, slugB)
    ) as Array<{ id: string }>;
    await db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name) VALUES ($1::uuid, 'ORIGEM', 'Do A M04')`, tenantA!.id);
    await db.$executeRawUnsafe(`INSERT INTO financial_categories (tenant_id, kind, name) VALUES ($1::uuid, 'ORIGEM', 'Do B M04')`, tenantB!.id);

    const role = await createEphemeralRole(db, connectionString!);
    try {
      const visibleA = await withTenantRls(role.client, tenantA!.id, (tx) =>
        tx.$queryRawUnsafe<Array<{ name: string }>>(`SELECT name FROM financial_categories WHERE kind = 'ORIGEM' AND is_active ORDER BY name`),
      );
      const namesA = visibleA.map((row) => row.name);
      assert.ok(namesA.includes("Do A M04"));
      assert.ok(!namesA.includes("Do B M04"));
    } finally {
      await role.drop();
    }
  });
}
