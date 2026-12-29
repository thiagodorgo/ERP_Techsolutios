import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Client } from "pg";

import type { createPrismaClient } from "../../src/database/pg-connection.js";

const exec = promisify(execFile);
const resolve = createRequire(import.meta.url).resolve;
const root = fileURLToPath(new URL("../../", import.meta.url));
const migrations = path.join(root, "prisma/migrations");
const schema = path.join(root, "prisma/schema.prisma");
const phaseKey = "F10_YARD_FIXTURE_PHASE";
export const historicalYardFixture = process.env[phaseKey] === "before-f3";

async function closingMigration(): Promise<string | undefined> {
  const matches = (await readdir(migrations, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^\d{14}_yard_branch_required$/.test(entry.name));
  assert.ok(matches.length <= 1, "esperada uma única migração de fechamento de filial do pátio");
  return matches[0]?.name;
}

export async function assertYardFixturePhase(admin: ReturnType<typeof createPrismaClient>): Promise<void> {
  const required = !historicalYardFixture && Boolean(await closingMigration());
  const rows = await admin.$queryRaw<Array<{ required: boolean }>>`
    SELECT attnotnull AS required FROM pg_attribute
    WHERE attrelid = 'public.yards'::regclass AND attname = 'branch_id' AND NOT attisdropped
  `;
  assert.deepEqual(rows, [{ required }], historicalYardFixture
    ? "preparação inválida: pátio sem filial exige o prefixo anterior ao fechamento F3"
    : "preparação inválida: yards.branch_id não corresponde às migrações do head");
}

async function prisma(args: string[], env: NodeJS.ProcessEnv, timeout: number) {
  await exec(process.execPath, [resolve("prisma/build/index.js"), ...args], {
    cwd: root, env, timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
}

// Mesmo arranjo do drill de perfil CT-e: Prisma deploy com uma lista de migrações por prefixo.
async function deployBeforeClosing(env: NodeJS.ProcessEnv): Promise<string[]> {
  const closing = await closingMigration();
  if (!closing) {
    await prisma(["migrate", "deploy"], env, 540_000);
    return [];
  }

  const staging = await mkdtemp(path.join(root, "node_modules", "f10-yard-prefix-"));
  const prefix = path.join(staging, "migrations");
  await mkdir(prefix);
  for (const entry of await readdir(migrations, { withFileTypes: true })) {
    // A escolha do termo é aditiva e também integra o schema gerado para o pátio histórico.
    if ((entry.isDirectory() && (entry.name < closing || entry.name.endsWith("_term_template_user_selected"))) ||
        entry.name === "migration_lock.toml") {
      await cp(path.join(migrations, entry.name), path.join(prefix, entry.name), { recursive: true });
    }
  }
  const config = path.join(staging, "prisma.config.mjs");
  await writeFile(config, [
    `import * as lib from ${JSON.stringify(pathToFileURL(resolve("prisma/config")).href)};`,
    "const defineConfig = lib.defineConfig ?? lib.default.defineConfig;",
    `export default defineConfig({ schema: ${JSON.stringify(schema)},`,
    `migrations: { path: ${JSON.stringify(prefix)} }, datasource: { url: process.env.DATABASE_URL } });`,
  ].join("\n"));
  await prisma(["migrate", "deploy", "--config", config], env, 540_000);

  // O cliente final falha ao ler NULL num campo String. Gere o cliente do prefixo
  // para o processo histórico, sem alterar o cliente gerado das demais suítes.
  const currentSchema = await readFile(schema, "utf8");
  const yard = /^model Yard \{[\s\S]*?^\}/m;
  const client = /^generator client \{[\s\S]*?^\}/m;
  assert.match(currentSchema, yard);
  assert.match(currentSchema, client);
  // O gerador prisma-client-js resolve seus pacotes a partir do diretório do schema.
  const generation = await mkdtemp(path.join(root, "node_modules", ".f10-yard-schema-"));
  const historicalSchema = path.join(generation, "schema.prisma");
  const historicalClient = path.join(staging, "client");
  await writeFile(historicalSchema, currentSchema
    .replace(yard, (model) => {
      const branchId = /^([ \t]*branch_id[ \t]+)String\??(?=[ \t])/m;
      const branch = /^([ \t]*branch[ \t]+)Branch\??(?=[ \t])/m;
      assert.match(model, branchId);
      assert.match(model, branch);
      return model.replace(branchId, "$1String?").replace(branch, "$1Branch?");
    })
    .replace(client, (generator) => generator.replace(/\}$/, `  output = ${JSON.stringify(historicalClient)}\n}`)));
  // A geração do schema completo compete por CPU com os demais arquivos no runner.
  await prisma(["generate", "--schema", historicalSchema], env, 240_000).catch((error: Error & {
    code?: string | number;
    signal?: NodeJS.Signals;
  }) => {
    throw new Error(`Falha ao gerar Prisma para o prefixo F3 (${error.signal ?? error.code ?? "sem status"})
${error.message}`, { cause: error });
  });

  const loader = path.join(staging, "prisma-loader.mjs");
  await writeFile(loader, `export function resolve(specifier, context, nextResolve) {
    const client = ${JSON.stringify(pathToFileURL(path.join(historicalClient, "index.js")).href)};
    return nextResolve(specifier === "@prisma/client" ? client : specifier, context);
  }\n`);
  const preload = `import { register } from "node:module"; register(${JSON.stringify(pathToFileURL(loader).href)});`;
  return ["--import", `data:text/javascript,${encodeURIComponent(preload)}`];
}

export async function runHistoricalYardFixture(sourceUrl: string, testUrl: string): Promise<string> {
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  try {
    const database = `f10_yard_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
    try {
      const url = new URL(sourceUrl);
      url.pathname = `/${database}`;
      // Cada fase importa e usa o próprio singleton Prisma durante os testes HTTP.
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        DATABASE_URL: url.href,
        [phaseKey]: "before-f3",
        PRISMA_GENERATE_SKIP_AUTOINSTALL: "true",
        NODE_PATH: [path.join(root, "node_modules"), process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
      };
      delete env.NODE_TEST_CONTEXT;
      const preload = await deployBeforeClosing(env);
      const result = await exec(process.execPath, [
        "--test", "--test-reporter=tap", ...preload, "--import", "tsx", fileURLToPath(testUrl),
      ], { cwd: root, env, timeout: 180_000 }).catch((error: Error & { stdout?: string }) => {
        throw new Error(`Falha no processo histórico F10\n${error.stdout ?? ""}`, { cause: error });
      });
      assert.match(result.stdout, /^# pass [1-9]\d*$/m, "o processo histórico deve executar testes");
      assert.match(result.stdout, /^# skipped 0$/m, "o processo histórico deve executar todos os casos");
      return result.stdout.trim();
    } finally {
      await admin.query(`DROP DATABASE "${database}"`);
    }
  } finally {
    await admin.end();
  }
}
