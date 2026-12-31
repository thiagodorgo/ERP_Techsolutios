import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// Ensaio das duas migrações da triagem em base própria: o estado depois da ida, linha antiga intacta, a volta escrita no
// próprio arquivo, a ida de novo e, a cada sentença, a transação inteira desfeita quando algo falha.

const connectionString = process.env.DATABASE_URL;
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TRIAGEM = "20261226030000_authority_removal_triage";
const CHAVES = "20261226030100_grant_authority_removals";

if (!connectionString) {
  test("drill TRI exige DATABASE_URL e permissão de criar base", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  type Banco = { $queryRawUnsafe: <T>(sql: string, ...v: unknown[]) => Promise<T>; $executeRawUnsafe: (sql: string, ...v: unknown[]) => Promise<number>; $disconnect: () => Promise<void>; $transaction: (f: (tx: Banco) => Promise<void>) => Promise<void> };
  let admin: Banco | undefined;
  let base: Banco | undefined;
  const nome = `triagem_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`;

  let pronto: Promise<Banco> | undefined;
  const banco = () =>
    (pronto ??= (async () => {
      const { createPrismaClient } = await import("../src/database/pg-connection.js");
      admin = createPrismaClient(connectionString) as unknown as Banco;
      await admin.$executeRawUnsafe(`CREATE DATABASE "${nome}" TEMPLATE template0`);
      const alvo = new URL(connectionString);
      alvo.pathname = `/${nome}`;
      execFileSync(process.execPath, [createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js"), "migrate", "deploy"], {
        cwd: ROOT, env: { ...process.env, DATABASE_URL: alvo.toString() }, stdio: "pipe",
      });
      base = createPrismaClient(alvo.toString()) as unknown as Banco;
      return base;
    })());
  after(async () => {
    await pronto?.catch(() => undefined);
    await base?.$disconnect();
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${nome}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  const texto = (migracao: string) => readFileSync(path.join(ROOT, "prisma/migrations", migracao, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
  const partir = (sql: string) => sql.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
  const ida = (migracao: string) => partir(texto(migracao).split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n"));
  // A volta: as linhas comentadas depois de "VOLTA" que são SQL (a prosa em volta não começa por verbo nem é recuada).
  const volta = (migracao: string) => {
    const linhas = texto(migracao).split("\n");
    const inicio = linhas.findIndex((l) => l.startsWith("-- VOLTA"));
    return partir(linhas.slice(inicio + 1).filter((l) => /^--\s+(ALTER|DROP|DELETE|BEGIN|COMMIT)\b/.test(l)).map((l) => l.replace(/^--\s+/, "")).join("\n"));
  };
  const rodar = (db: Banco, sentencas: readonly string[]) => db.$transaction(async (tx) => { for (const s of sentencas) await tx.$executeRawUnsafe(s); });

  const retrato = async (db: Banco) => JSON.stringify([
    await db.$queryRawUnsafe(`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'authority_removal_requests' ORDER BY 1`),
    await db.$queryRawUnsafe(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'authority_removal_requests'::regclass ORDER BY 1`),
    await db.$queryRawUnsafe(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'authority_removal_requests' ORDER BY 1`),
    await db.$queryRawUnsafe(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'authority_removal_requests'::regclass`),
  ]);
  const chaves = (db: Banco) => db.$queryRawUnsafe<Array<{ papel: string; chave: string }>>(`
    SELECT r.key AS papel, p.key AS chave FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
     WHERE p.key LIKE 'authority_removals:%' ORDER BY 1, 2`);

  async function organizacao(db: Banco) {
    const um = async (sql: string, ...v: unknown[]) => (await db.$queryRawUnsafe<Array<{ id: string }>>(sql, ...v))[0]!.id;
    const s = randomUUID().slice(0, 8);
    const org = await um(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, `drill-${s}`);
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const unidade = await um(`INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', $2) RETURNING id::text`, org, `Unidade drill-${s}`);
    const credencial = await um(`INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES ($1::uuid, 'Órgão', $2, 'sintetico', $3::uuid) RETURNING id::text`, org, `drill-${s}`, unidade);
    const servico = await um(`INSERT INTO service_catalog (tenant_id, name, service_type) VALUES ($1::uuid, 'Remoção', 'reboque') RETURNING id::text`, org);
    return { org, credencial, servico };
  }

  test("drill TRI: a ida deixa as colunas, a placa opcional, o RLS forçado e a chave composta do serviço", async () => {
    const db = await banco();
    const agora = await retrato(db);
    for (const nomeDaColuna of ["owner_name", "vehicle_model", "vehicle_color", "service_catalog_id", "raw_input", "joined_entries", "merged_into_id", "client_action_id", "triaged_by", "triaged_at", "new_info_at"]) {
      assert.ok(agora.includes(`"${nomeDaColuna}"`), nomeDaColuna);
    }
    assert.ok(agora.includes(`"relforcerowsecurity":true`));
    const [a, b] = [await organizacao(db), await organizacao(db)];
    const inserir = (colunas: string, valores: string, ...v: unknown[]) =>
      db.$executeRawUnsafe(`INSERT INTO authority_removal_requests (tenant_id, credential_id, status${colunas}) VALUES ($1::uuid, $2::uuid, 'OPEN'${valores})`, a.org, a.credencial, ...v);
    await inserir("", ""); // sem placa
    await inserir(", service_catalog_id", ", $3::uuid", a.servico);
    await assert.rejects(inserir(", service_catalog_id", ", $3::uuid", b.servico), /service_catalog_id_fkey/);
    await db.$executeRawUnsafe(`DELETE FROM authority_removal_requests WHERE tenant_id = $1::uuid`, a.org);
  });

  test("drill TRI: pedido só aponta para outro quando encerrado, e nunca para si mesmo", async () => {
    const db = await banco();
    const { org, credencial } = await organizacao(db);
    const [x, y] = [randomUUID(), randomUUID()];
    for (const id of [x, y]) await db.$executeRawUnsafe(`INSERT INTO authority_removal_requests (id, tenant_id, credential_id, status) VALUES ($1::uuid, $2::uuid, $3::uuid, 'OPEN')`, id, org, credencial);
    const apontar = (para: string, status: string) => db.$executeRawUnsafe(`UPDATE authority_removal_requests SET merged_into_id = $1::uuid, status = $2 WHERE id = $3::uuid`, para, status, x);
    await assert.rejects(apontar(y, "OPEN"), /merged_chk/);
    await assert.rejects(apontar(x, "CANCELLED"), /merged_chk/);
    await apontar(y, "CANCELLED");
    await db.$executeRawUnsafe(`DELETE FROM authority_removal_requests WHERE id = $1::uuid`, x);
    await db.$executeRawUnsafe(`DELETE FROM authority_removal_requests WHERE id = $1::uuid`, y);
  });

  test("drill TRI: volta, ida de novo com linha antiga intacta, e cada sentença que falha desfaz tudo", async () => {
    const db = await banco();
    const depois = await retrato(db);
    const volte = volta(TRIAGEM);
    assert.ok(volte.length >= 9, `a volta escrita no arquivo tem as sentenças (${volte.length})`);
    await rodar(db, volte);
    const antes = await retrato(db);
    assert.ok(!antes.includes("merged_into_id"));
    const { org, credencial } = await organizacao(db);
    await db.$executeRawUnsafe(`INSERT INTO authority_removal_requests (tenant_id, credential_id, plate, status) VALUES ($1::uuid, $2::uuid, 'ANT1G00', 'OPEN')`, org, credencial);
    const sentencas = ida(TRIAGEM);
    for (let k = 1; k <= sentencas.length; k += 1) {
      await assert.rejects(rodar(db, [...sentencas.slice(0, k), "SELECT 1 / 0"]), /division by zero/);
      assert.equal(await retrato(db), antes, `falha depois da sentença ${k}`);
    }
    await rodar(db, sentencas);
    assert.equal(await retrato(db), depois);
    const [linha] = await db.$queryRawUnsafe<unknown[]>(`SELECT plate, status, joined_entries, owner_name, merged_into_id FROM authority_removal_requests WHERE tenant_id = $1::uuid`, org);
    assert.deepEqual(linha, { plate: "ANT1G00", status: "OPEN", joined_entries: [], owner_name: null, merged_into_id: null });
  });

  test("drill TRI: as chaves nascem na ida, a segunda ida não repete, e a volta as tira", async () => {
    const db = await banco();
    const papeis = await db.$queryRawUnsafe<Array<{ key: string }>>(`SELECT key FROM roles WHERE tenant_id IS NULL`);
    const concedidas = await chaves(db);
    assert.ok(!concedidas.some((c) => ["super_admin", "platform_admin", "finance"].includes(c.papel)));
    await rodar(db, ida(CHAVES));
    assert.deepEqual(await chaves(db), concedidas);
    await rodar(db, volta(CHAVES));
    assert.deepEqual(await chaves(db), []);
    await rodar(db, ida(CHAVES));
    assert.deepEqual(await chaves(db), concedidas);
    // Base só migrada: o que existir de papel dos decididos recebe a chave.
    for (const papel of ["tenant_admin", "manager"].filter((k) => papeis.some((p) => p.key === k))) {
      assert.ok(concedidas.some((c) => c.papel === papel && c.chave === "authority_removals:receive"), papel);
    }
  });
}
