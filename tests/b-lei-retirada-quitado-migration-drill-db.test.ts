// B-LEI-RETIRADA-QUITADO — T-08: drill da migração 20261225140000_auction_lots_active_excludes_withdrawn.
// Aplica tudo, confere o índice parcial (um lote ATIVO por processo) e o índice comum (retirado pode voltar ao
// MESMO leilão), desfaz pelo rodapé, reaplica e confirma idempotência.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20261225140000_auction_lots_active_excludes_withdrawn";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const connectionString = process.env.DATABASE_URL;

if (!connectionString) throw new Error("T-08 requer DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");

// Parse statements from BEGIN/COMMIT block (strips BEGIN, COMMIT, empty lines)
function statements(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "'" || char === '"') {
      if (quote === char && source[i + 1] === char) { i++; }
      else if (quote === char) { quote = null; }
      else if (!quote) { quote = char; }
    } else if (char === ";" && !quote) {
      const part = source.slice(start, i).trim();
      if (part && part !== "BEGIN" && part !== "COMMIT") result.push(part);
      start = i + 1;
    }
  }
  return result;
}

const ddl = statements(sql);
void ddl;

async function indexDefs(db: ReturnType<typeof createPrismaClient>) {
  return db.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
    `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'auction_lots' ORDER BY indexname`,
  );
}

async function seedLot(db: ReturnType<typeof createPrismaClient>, tenantId: string, processId: string, userId: string, suffix: string, existingEventId?: string) {
  const eventRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
     VALUES ($1::uuid, $2, now() + interval '10 day', 'DRAFT', 1, gen_random_uuid(), $3::uuid, $3::uuid) RETURNING id`,
    tenantId, `Evento ${suffix}`, userId,
  );
  const eventId = existingEventId ?? eventRows[0].id;
  const lotRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid) RETURNING id`,
    tenantId, eventId, processId, userId,
  );
  return { eventId, lotId: lotRows[0].id };
}

test("B-LEI-RETIRADA-QUITADO T-08: drill da migração 20261225140000 — aplica, desfaz, reaplica; índices corretos", async () => {
  assert.ok(connectionString, "DATABASE_URL é obrigatório para T-08");

  const databaseName = `lq_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const admin = createPrismaClient(connectionString);
  let db: ReturnType<typeof createPrismaClient> | undefined;

  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);

    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    const deploy = () => execFileSync(process.execPath, [cli, "migrate", "deploy"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
      timeout: 900_000,
    });

    deploy();
    db = createPrismaClient(target.toString());

    // 1. O parcial único tem o corte withdrawn_at IS NULL; o único antigo virou índice comum.
    let defs = await indexDefs(db);
    const byName = new Map(defs.map((d) => [d.indexname, d.indexdef]));
    assert.ok(byName.has("auction_lots_one_active_process_key"), "índice parcial deve existir");
    assert.ok(byName.get("auction_lots_one_active_process_key")!.includes("UNIQUE"), "parcial deve ser UNIQUE");
    assert.ok(byName.get("auction_lots_one_active_process_key")!.includes("withdrawn_at") && byName.get("auction_lots_one_active_process_key")!.includes("IS NULL"),
      "parcial deve filtrar withdrawn_at IS NULL");
    assert.ok(byName.has("auction_lots_tenant_id_event_id_process_id_idx"), "índice comum deve existir");
    assert.ok(!byName.get("auction_lots_tenant_id_event_id_process_id_idx")!.includes("UNIQUE"), "comum NÃO pode ser UNIQUE");
    assert.ok(!byName.has("auction_lots_tenant_id_event_id_process_id_key"), "único antigo deve ter caído");

    // 2. Semente mínima.
    const tenantRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `lq-t08-${randomUUID().slice(0, 8)}`,
    );
    const tenantId = tenantRows[0].id;
    const profileRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
      tenantId, "Perfil T-08",
    );
    const profileId = profileRows[0].id;
    const userRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Sys', 'sys@test.invalid') RETURNING id", tenantId,
    );
    const userId = userRows[0].id;
    const processRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
        status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id`,
      tenantId, profileId,
    );
    const processId = processRows[0].id;

    // 3. Dois lotes ATIVOS do mesmo processo em eventos distintos → viola o parcial (23505).
    const first = await seedLot(db, tenantId, processId, userId, "a");
    let threw = false;
    try {
      await seedLot(db, tenantId, processId, userId, "b");
    } catch (err: unknown) {
      threw = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(msg.includes("23505") || msg.includes("one_active_process") || msg.includes("duplicate"),
        `dois ativos do mesmo processo devem violar o parcial; got: ${msg}`);
    }
    assert.ok(threw, "segundo lote ativo do mesmo processo deve falhar (unicidade de lote ativo)");

    // 4. Retirado não conta: mesmo (evento, processo) pode receber OUTRO lote depois de marcado retirado.
    await db.$executeRawUnsafe(
      `UPDATE auction_lots SET withdrawn_at = now(), withdraw_reason = 'owner_settled_before_auction'
       WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, tenantId, processId,
    );
    const again = await seedLot(db, tenantId, processId, userId, "c", first.eventId);
    assert.ok(again.lotId, "após retirado, o mesmo veículo volta ao mesmo leilão (índice comum, sem único)");

    // 5. Executa exatamente o rodapé documentado, em transação. Com dois lotes do mesmo
    // veículo/evento, a volta tem de recusar sem alterar índices nem apagar qualquer lote.
    const footer = sql.slice(sql.indexOf("-- Volta (comentada):"));
    const downSql = footer.split("\n").filter((line) => /^-- (BEGIN;|COMMIT;|CREATE |DROP )/.test(line))
      .map((line) => line.slice(3)).join("\n");
    assert.match(downSql, /^BEGIN;/);
    assert.match(downSql, /COMMIT;\s*$/);
    const downStatements = statements(downSql);
    const rollback = () => db!.$transaction(async (tx) => {
      for (const statement of downStatements) await tx.$executeRawUnsafe(statement);
    });
    await assert.rejects(rollback(), (err: unknown) => {
      const error = err as { message?: string; meta?: { code?: string } };
      return error.meta?.code === "23505" || /23505|duplicate key/i.test(error.message ?? "");
    }, "a volta deve recusar o lote duplicado com violação de unicidade");
    const stillThere = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "SELECT id FROM auction_lots WHERE tenant_id = $1::uuid AND id IN ($2::uuid, $3::uuid)",
      tenantId, first.lotId, again.lotId,
    );
    assert.deepEqual(new Set(stillThere.map((row) => row.id)), new Set([first.lotId, again.lotId]));
    const afterRefusal = new Map((await indexDefs(db)).map((d) => [d.indexname, d.indexdef]));
    assert.equal(afterRefusal.get("auction_lots_one_active_process_key"), byName.get("auction_lots_one_active_process_key"));
    assert.equal(afterRefusal.get("auction_lots_tenant_id_event_id_process_id_idx"), byName.get("auction_lots_tenant_id_event_id_process_id_idx"));
    assert.ok(!afterRefusal.has("auction_lots_tenant_id_event_id_process_id_key"));

    // No drill, a escolha explícita é manter o primeiro. Nada é apagado pela volta.
    await db.$executeRawUnsafe("DELETE FROM auction_lots WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, again.lotId);

    // Outro leilão: o índice antigo por evento permite os dois, mas o parcial antigo
    // ainda recusa dois PLANNED do mesmo processo, inclusive o lote retirado.
    const otherEvent = await seedLot(db, tenantId, processId, userId, "outro leilão");
    assert.notEqual(otherEvent.eventId, first.eventId);
    await assert.rejects(rollback(), (err: unknown) => {
      const error = err as { message?: string; meta?: { code?: string } };
      return error.meta?.code === "23505" || /23505|duplicate key/i.test(error.message ?? "");
    }, "a volta também deve recusar PLANNED repetido em eventos distintos");
    const afterOther = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "SELECT id FROM auction_lots WHERE tenant_id = $1::uuid AND id IN ($2::uuid, $3::uuid)",
      tenantId, first.lotId, otherEvent.lotId,
    );
    assert.deepEqual(new Set(afterOther.map((row) => row.id)), new Set([first.lotId, otherEvent.lotId]));
    const indexesAfterOther = new Map((await indexDefs(db)).map((d) => [d.indexname, d.indexdef]));
    assert.equal(indexesAfterOther.get("auction_lots_one_active_process_key"), byName.get("auction_lots_one_active_process_key"));
    assert.equal(indexesAfterOther.get("auction_lots_tenant_id_event_id_process_id_idx"), byName.get("auction_lots_tenant_id_event_id_process_id_idx"));
    assert.ok(!indexesAfterOther.has("auction_lots_tenant_id_event_id_process_id_key"));
    await db.$executeRawUnsafe("DELETE FROM auction_lots WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, otherEvent.lotId);
    await rollback();
    defs = await indexDefs(db);
    const down = new Map(defs.map((d) => [d.indexname, d.indexdef]));
    assert.ok(down.has("auction_lots_tenant_id_event_id_process_id_key"), "único antigo restaurado no down");
    assert.ok(!down.has("auction_lots_tenant_id_event_id_process_id_idx"), "comum removido no down");

    // 6. Re-deploy (idempotência).
    await db.$executeRawUnsafe(
      `DELETE FROM _prisma_migrations WHERE migration_name = '${migration}'`,
    );
    await db.$disconnect();
    db = undefined;
    deploy();
    db = createPrismaClient(target.toString());

    defs = await indexDefs(db);
    const redeploy = new Map(defs.map((d) => [d.indexname, d.indexdef]));
    assert.ok(redeploy.get("auction_lots_one_active_process_key")?.includes("withdrawn_at"),
      "parcial com withdrawn_at de volta após re-deploy");
    assert.ok(redeploy.has("auction_lots_tenant_id_event_id_process_id_idx"), "comum de volta após re-deploy");
    assert.ok(!redeploy.has("auction_lots_tenant_id_event_id_process_id_key"), "único antigo não volta");
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await admin.$disconnect();
  }
});