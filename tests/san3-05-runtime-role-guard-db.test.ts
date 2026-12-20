import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import {
  assertRuntimeDatabaseRoleIfEnforced,
  type RuntimeRoleBootstrapLogger,
} from "../src/database/runtime-role.bootstrap.js";
import {
  probeRuntimeRolePosture,
  RUNTIME_ROLE_CAN_BYPASS_RLS,
  RUNTIME_ROLE_GUARD_SQL,
  RuntimeRoleGuardError,
} from "../src/database/runtime-role.js";
import { forbiddenRuntimeGrants, missingDmlPrivileges } from "./helpers/census-db.js";
import {
  dropEphemeralRoleResilient,
  withRoleCatalogLock,
} from "./helpers/auth-identity-fixture.js";
import { startChildServer, type ChildServer } from "./helpers/child-server.js";

// B-SAN3-05 — T5–T9, T8b–T8d, T14a/b e T15 do plano v3.
// Toda escrita de catálogo fica dentro de `withRoleCatalogLock`; o teardown reutiliza o arnês resiliente.
// Credenciais são aleatórias, vivem só no processo e nunca entram em mensagem de asserção, stdout ou argv.

const connectionString = process.env.DATABASE_URL;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROLE_SCRIPT = path.join(REPO_ROOT, "scripts", "db-runtime-role.sh");
const SAFE_NAME = /^[a-z][a-z0-9_]+$/;

type Escape = {
  readonly via: "atributo" | "posse" | "view";
  readonly rolname: string;
  readonly rolsuper: boolean;
  readonly rolbypassrls: boolean;
  readonly is_self: boolean;
  readonly objetos: number | null;
};

function token(prefix: string): string {
  return `${prefix}_${Date.now()}_${randomBytes(4).toString("hex")}`;
}

function secret(): string {
  return `s305-${randomBytes(18).toString("base64url")}`;
}

function ident(value: string): string {
  assert.match(value, SAFE_NAME);
  return `"${value}"`;
}

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function urlForRole(base: string, role: string, roleSecret: string, setRole?: string): string {
  const url = new URL(base);
  url.username = role;
  url.password = roleSecret;
  if (setRole) url.searchParams.set("options", `-c role=${setRole}`);
  return url.toString();
}

function prismaFor(url: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

async function catalog(admin: PrismaClient, statements: readonly string[]): Promise<void> {
  await withRoleCatalogLock(admin, async (tx) => {
    for (const statement of statements) await tx.$executeRawUnsafe(statement);
  });
}

async function createLogin(
  admin: PrismaClient,
  role: string,
  roleSecret: string,
  attributes = "NOSUPERUSER NOBYPASSRLS NOREPLICATION NOCREATEDB NOCREATEROLE NOINHERIT",
): Promise<void> {
  await catalog(admin, [
    `CREATE ROLE ${ident(role)} LOGIN PASSWORD ${literal(roleSecret)} ${attributes}`,
    `GRANT USAGE ON SCHEMA public TO ${ident(role)}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ident(role)}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ident(role)}`,
  ]);
}

async function dropRole(admin: PrismaClient, role: string): Promise<void> {
  await dropEphemeralRoleResilient(admin, role);
}

async function posture(url: string): Promise<Awaited<ReturnType<typeof probeRuntimeRolePosture>>> {
  const client = prismaFor(url);
  try {
    return await probeRuntimeRolePosture(client);
  } finally {
    await client.$disconnect();
  }
}

function findEscape(rows: readonly Escape[], via: Escape["via"], role: string): Escape {
  const found = rows.find((row) => row.via === via && row.rolname === role);
  assert.ok(found, `escape ${via}/${role} não encontrado: ${JSON.stringify(rows)}`);
  return found;
}

// D-405-PROIBIR-VIEWS (ciclo 4): a via `view` é do BANCO — qualquer view/matview cuja árvore alcança tabela FORCE
// recusa, sem olhar dono nem privilégio. Os casos rodam UM POR VEZ (cria → mede → derruba no finally) e cada um
// afirma o conjunto EXATO de linhas da trava, o que também prova o isolamento entre os casos:
//   COL — view de dono `postgres` sobre T, privilégio SÓ de coluna (SELECT/UPDATE/INSERT) — a forma da C1 da junta 3;
//   COM — view de dono comum sobre T, sem grant nenhum;  MAT — matview de dono comum sobre T, sem grant nenhum;
//   CTL — controle: view de dono `postgres` sobre N (RLS ligada, SEM FORCE) — não pode disparar.
type ViewRuleCase = "COL" | "COM" | "MAT" | "CTL";

const VIEW_RULE_CASES: readonly ViewRuleCase[] = ["COL", "COM", "MAT", "CTL"];

type ViewRuleTables = {
  readonly protectedTable: string;
  readonly plainTable: string;
  readonly commonOwner: string;
};

type ViewRuleObject = { readonly name: string; readonly materialized: boolean; readonly owner: string };

async function createViewRuleTables(admin: PrismaClient): Promise<ViewRuleTables> {
  const protectedTable = token("s305_c4_t");
  const plainTable = token("s305_c4_n");
  const commonOwner = token("s305_c4_common");
  const policy = (table: string): string =>
    `CREATE POLICY ${ident(`${table}_tenant`)} ON public.${ident(table)} USING (tenant_id = current_setting('app.current_tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true))`;
  await catalog(admin, [
    `CREATE ROLE ${ident(commonOwner)} NOLOGIN NOSUPERUSER NOBYPASSRLS NOREPLICATION NOINHERIT`,
    `CREATE TABLE public.${ident(protectedTable)} (tenant_id text NOT NULL, value text NOT NULL)`,
    `ALTER TABLE public.${ident(protectedTable)} ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.${ident(protectedTable)} FORCE ROW LEVEL SECURITY`,
    policy(protectedTable),
    `INSERT INTO public.${ident(protectedTable)} VALUES ('A','a'), ('B','b1'), ('B','b2')`,
    `CREATE TABLE public.${ident(plainTable)} (tenant_id text NOT NULL, value text NOT NULL)`,
    `ALTER TABLE public.${ident(plainTable)} ENABLE ROW LEVEL SECURITY`,
    policy(plainTable),
    `INSERT INTO public.${ident(plainTable)} VALUES ('A','a'), ('B','b1')`,
  ]);
  return { protectedTable, plainTable, commonOwner };
}

async function dropViewRuleTables(admin: PrismaClient, tables: ViewRuleTables): Promise<void> {
  await catalog(admin, [
    `DROP TABLE IF EXISTS public.${ident(tables.protectedTable)}`,
    `DROP TABLE IF EXISTS public.${ident(tables.plainTable)}`,
  ]);
  await dropRole(admin, tables.commonOwner);
}

async function createViewRuleObject(
  admin: PrismaClient,
  tables: ViewRuleTables,
  kase: ViewRuleCase,
  grants: readonly string[],
): Promise<ViewRuleObject> {
  const name = token(`s305_c4_${kase.toLowerCase()}`);
  const materialized = kase === "MAT";
  const owner = kase === "COM" || kase === "MAT" ? tables.commonOwner : "postgres";
  const source = kase === "CTL" ? tables.plainTable : tables.protectedTable;
  const kind = materialized ? "MATERIALIZED VIEW" : "VIEW";
  await catalog(admin, [
    `CREATE ${kind} public.${ident(name)} AS SELECT tenant_id, value FROM public.${ident(source)}${materialized ? " WITH NO DATA" : ""}`,
    ...(owner === "postgres" ? [] : [`ALTER ${kind} public.${ident(name)} OWNER TO ${ident(owner)}`]),
    ...grants.map((grant) => grant.replaceAll("<obj>", `public.${ident(name)}`)),
  ]);
  return { name, materialized, owner };
}

async function dropViewRuleObject(admin: PrismaClient, object: ViewRuleObject): Promise<void> {
  await catalog(admin, [
    `DROP ${object.materialized ? "MATERIALIZED VIEW" : "VIEW"} IF EXISTS public.${ident(object.name)}`,
  ]);
}

async function viewRuleAnchor(
  admin: PrismaClient,
  role: string,
  object: ViewRuleObject,
): Promise<{ table: boolean; column: boolean }> {
  const rows = await admin.$queryRawUnsafe<Array<{ table: boolean; column: boolean }>>(
    `SELECT has_table_privilege(${literal(role)}, 'public.${object.name}'::regclass, 'SELECT,INSERT,UPDATE,DELETE') AS "table", ` +
      `has_any_column_privilege(${literal(role)}, 'public.${object.name}'::regclass, 'SELECT,INSERT,UPDATE') AS "column"`,
  );
  return { table: rows[0]!.table, column: rows[0]!.column };
}

function escapeLines(escapes: readonly Escape[]): string[] {
  return escapes.map((escape) => `${escape.via}/${escape.rolname}/${escape.objetos}`);
}

async function rowsThroughView(url: string, view: string, tenant: string): Promise<string[]> {
  const client = prismaFor(url);
  try {
    return await client.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT set_config('app.current_tenant_id', ${literal(tenant)}, true)`);
      const rows = await tx.$queryRawUnsafe<Array<{ tenant_id: string }>>(
        `SELECT tenant_id FROM public.${ident(view)} ORDER BY tenant_id, value`,
      );
      return rows.map((row) => row.tenant_id);
    });
  } finally {
    await client.$disconnect();
  }
}

async function insertThroughView(url: string, view: string): Promise<void> {
  const client = prismaFor(url);
  try {
    await client.$transaction(async (tx) => {
      await tx.$queryRawUnsafe("SELECT set_config('app.current_tenant_id', 'A', true)");
      await tx.$executeRawUnsafe(`INSERT INTO public.${ident(view)} (tenant_id, value) VALUES ('B', 'insert-b')`);
    });
  } finally {
    await client.$disconnect();
  }
}

async function updateThroughView(url: string, view: string): Promise<number> {
  const client = prismaFor(url);
  try {
    return await client.$transaction(async (tx) => {
      await tx.$queryRawUnsafe("SELECT set_config('app.current_tenant_id', 'A', true)");
      return await tx.$executeRawUnsafe(`UPDATE public.${ident(view)} SET value = 'c4-tocado'`);
    });
  } finally {
    await client.$disconnect();
  }
}

async function reserveFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function psqlEnv(urlText: string, overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const url = new URL(urlText);
  return {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.slice(1),
    ...overrides,
  };
}

type ChildResult = { status: number | null; stdout: string; stderr: string; timedOut: boolean };

async function spawnCommand(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; stdin?: string },
): Promise<ChildResult> {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  child.stdin.end(options.stdin);

  return await new Promise<ChildResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    });
  });
}

async function runCatalogCommand(
  admin: PrismaClient,
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string },
): Promise<ChildResult> {
  return await withRoleCatalogLock(admin, async () => {
    return await spawnCommand(command, args, { ...options, timeoutMs: 20_000 });
  });
}

async function runRoleScript(
  admin: PrismaClient,
  urlText: string,
  role: string,
  roleSecret: string,
  overrides: Record<string, string> = {},
): Promise<ChildResult> {
  const result = await runCatalogCommand(admin, "bash", [ROLE_SCRIPT], {
    cwd: REPO_ROOT,
    env: psqlEnv(urlText, {
      DB_RUNTIME_ROLE: role,
      DB_RUNTIME_PASSWORD: roleSecret,
      ...overrides,
    }),
  });
  assert.equal(result.timedOut, false, "o script do papel excedeu a janela menor que a transação da trava");
  assert.doesNotMatch(
    result.stdout + result.stderr,
    new RegExp(roleSecret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  return result;
}

function runPsqlReadOnly(
  urlText: string,
  args: readonly string[],
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("bash", ["-c", 'exec psql "$@"', "psql", ...args], {
    env: psqlEnv(urlText),
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

async function runCatalogPsql(admin: PrismaClient, urlText: string, args: readonly string[]): Promise<ChildResult> {
  return await runCatalogCommand(admin, "bash", ["-c", 'exec psql "$@"', "psql", ...args], {
    env: psqlEnv(urlText),
  });
}

function loggerSpy(): { logger: RuntimeRoleBootstrapLogger; entries: unknown[] } {
  const entries: unknown[] = [];
  return {
    entries,
    logger: {
      info: (payload, message) => entries.push({ level: "info", payload, message }),
      warn: (payload, message) => entries.push({ level: "warn", payload, message }),
      error: (payload, message) => entries.push({ level: "error", payload, message }),
    },
  };
}

function connectionParts(urlText: string): {
  hostname: string;
  port: string;
  username: string;
  password: string;
  database: string;
} {
  const url = new URL(urlText);
  return {
    hostname: url.hostname,
    port: url.port || "5432",
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
  };
}

function assertConnectionSecretsAbsent(serialized: string, urls: readonly string[]): void {
  const usernames = [...new Set(urls.map((urlText) => connectionParts(urlText).username).filter(Boolean))];
  const allowedIdentityPath = (path: readonly (string | number)[]): boolean => {
    const key = path.at(-1);
    if (key === "session_user" || key === "current_user") return true;
    if (key === "rolname") return path.at(-3) === "escapes";
    return (key === "sessionUser" || key === "currentUser") && path.at(-2) === "error";
  };
  const redactAllowedValues = (current: unknown, path: readonly (string | number)[] = []): unknown => {
    if (typeof current === "string") {
      if (allowedIdentityPath(path) && usernames.includes(current)) return "<role>";
      let redacted = current;
      for (const username of usernames) {
        const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        redacted = redacted.replace(
          new RegExp(`(?:session_user=|current_user=|atributo:|posse:|view:)${escaped}(?=[\\s,.)"\\\\]|$)`, "g"),
          "<role-identity>",
        );
      }
      return redacted;
    }
    if (Array.isArray(current)) return current.map((item, index) => redactAllowedValues(item, [...path, index]));
    if (typeof current === "object" && current !== null) {
      return Object.fromEntries(
        Object.entries(current).map(([key, child]) => [key, redactAllowedValues(child, [...path, key])]),
      );
    }
    return current;
  };
  const redactJson = (text: string): string => {
    try {
      return JSON.stringify(redactAllowedValues(JSON.parse(text)));
    } catch {
      return text;
    }
  };
  let withoutAllowedRoleIdentities = redactJson(serialized);
  if (withoutAllowedRoleIdentities === serialized) {
    withoutAllowedRoleIdentities = serialized
      .split(/\r?\n/)
      .map((line) => redactJson(line))
      .join("\n");
  }
  for (const username of usernames) {
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    withoutAllowedRoleIdentities = withoutAllowedRoleIdentities.replace(
      new RegExp(`(?:session_user=|current_user=|atributo:|posse:|view:)${escaped}(?=[\\s,.)"\\\\]|$)`, "g"),
      "<role-identity>",
    );
  }

  assert.doesNotMatch(withoutAllowedRoleIdentities, /postgresql:\/\/|password/i);
  for (const urlText of urls) {
    const parts = connectionParts(urlText);
    for (const [label, value] of Object.entries(parts)) {
      if (value.length === 0) continue;
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const leaked =
        label === "port"
          ? new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(withoutAllowedRoleIdentities)
          : withoutAllowedRoleIdentities.includes(value);
      assert.equal(leaked, false, `${label} da conexão apareceu no log`);
    }
  }
}

function assertRoleNamesOnlyInIdentityFields(value: unknown, urls: readonly string[]): void {
  const usernames = urls.map((urlText) => connectionParts(urlText).username).filter(Boolean);
  const visit = (current: unknown, path: readonly (string | number)[]): void => {
    if (typeof current === "string") {
      for (const username of usernames) {
        if (!current.includes(username)) continue;
        const key = path.at(-1);
        const allowedIdentityValue: boolean =
          ((key === "session_user" || key === "current_user") ||
            (key === "rolname" && path.at(-3) === "escapes") ||
            ((key === "sessionUser" || key === "currentUser") && path.at(-2) === "error")) &&
          current === username;
        const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const viaPattern = new RegExp(
          `(?:session_user=|current_user=|atributo:|posse:|view:)${escaped}(?=[\\s,.)"\\\\]|$)`,
          "g",
        );
        const withoutAllowedVia: string = current.replace(viaPattern, "<role-identity>");
        const allowedViaText: boolean = withoutAllowedVia !== current && !withoutAllowedVia.includes(username);
        assert.equal(
          allowedIdentityValue || allowedViaText,
          true,
          `nome de papel apareceu no campo não-identitário ${key ?? "<raiz>"}`,
        );
      }
      return;
    }
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, [...path, index]));
      return;
    }
    if (typeof current === "object" && current !== null) {
      for (const [childKey, child] of Object.entries(current)) visit(child, [...path, childKey]);
    }
  };
  visit(value, []);
}

function assertConnectionLogsSafe(entries: readonly unknown[], urls: readonly string[]): void {
  assertConnectionSecretsAbsent(JSON.stringify(entries), urls);
  assertRoleNamesOnlyInIdentityFields(entries, urls);
}

async function waitFor(
  child: ReturnType<typeof spawn>,
  predicate: (stdout: string, stderr: string) => boolean,
  timeoutMs: number,
  failOn?: (stdout: string, stderr: string) => boolean,
): Promise<{ stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => (stdout += chunk));
  child.stderr?.on("data", (chunk: string) => (stderr += chunk));
  return await new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = setInterval(() => {
      if (failOn?.(stdout, stderr)) fail("condição proibida de boot apareceu");
      else if (predicate(stdout, stderr)) finish();
      else if (Date.now() - started >= timeoutMs) fail();
    }, 50);
    const onClose = (): void => {
      if (failOn?.(stdout, stderr)) fail("condição proibida de boot apareceu");
      else if (predicate(stdout, stderr)) finish();
      else fail();
    };
    const finish = (): void => {
      clearInterval(poll);
      child.off("close", onClose);
      resolve({ stdout, stderr });
    };
    const fail = (reason = `condição de boot não apareceu em ${timeoutMs}ms`): void => {
      clearInterval(poll);
      child.off("close", onClose);
      reject(new Error(`${reason}\nstdout=${stdout}\nstderr=${stderr}`));
    };
    child.once("close", onClose);
  });
}

async function startBackend(env: NodeJS.ProcessEnv): Promise<ChildServer> {
  return await startChildServer({
    args: ["--import", "tsx", "src/server.ts"],
    cwd: REPO_ROOT,
    env,
    waitForReady: false,
  });
}

async function waitForCloseCode(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<number | null> {
  if (child.exitCode !== null) return child.exitCode;
  return await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off("close", onClose);
      reject(new Error(`processo filho não encerrou em ${timeoutMs}ms`));
    }, timeoutMs);
    const onClose = (code: number | null): void => {
      clearTimeout(timer);
      resolve(code);
    };
    child.once("close", onClose);
  });
}

const PROD_BASE = {
  NODE_ENV: "production",
  JWT_SECRET: "s305-jwt-production-value-with-32-plus-chars",
  JWT_REFRESH_SECRET: "s305-refresh-production-value",
  CORS_ORIGIN: "https://app.exemplo.com",
  PORTAL_SESSION_SECRET: "s305-portal-session-production-value",
  PORTAL_LOG_SECRET: "s305-portal-log-production-value",
  PORTAL_AUTHORITY_SESSION_SECRET: "s305-authority-production-value",
  PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: "s305-authority-mobile-production-value",
  PORTAL_TENANT_ID: "00000000-0000-0000-0000-000000000001",
  PORTAL_CORS_ORIGIN: "https://consulta.exemplo.com",
  CORE_SAAS_PERSISTENCE: "prisma",
  JOBS_WORKER_ENABLED: "true",
  REDIS_URL: "redis://192.0.2.1:6379",
  LOG_LEVEL: "info",
  // B-EVIDENCIA-DURAVEL — a trava G-STORAGE-DURAVEL do env.ts: produção só sobe com o armazenamento durável da D-014.
  CHECKLIST_STORAGE_PROVIDER: "s3",
  CHECKLIST_STORAGE_S3_BUCKET: "erp-teste-evidencia",
  CHECKLIST_STORAGE_S3_REGION: "us-east-1",
  CHECKLIST_STORAGE_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com",
} as const;

test("T15 · porta da conexão respeita fronteiras numéricas sem afrouxar vazamento", () => {
  const url = "postgresql://role_only:secret_only@db.internal:5432/database_only";
  assert.doesNotThrow(
    () => assertConnectionSecretsAbsent('{"pid":15432}', [url]),
    "a porta da conexão não pode casar como substring de PID ou timestamp",
  );
  assert.throws(
    () => assertConnectionSecretsAbsent('{"database_port":5432}', [url]),
    /port da conexão apareceu no log/,
    "a porta real com fronteiras precisa continuar proibida",
  );
});

test(
  "B-SAN3-05 · o papel de runtime não contorna FORCE RLS",
  { skip: !connectionString, timeout: 180_000 },
  async (suite) => {
    assert.ok(connectionString);
    const admin = prismaFor(connectionString);

    await suite.test("T5/T6/T9 · papel limpo passa; postgres recusa; log não expõe conexão", async () => {
      const clean = token("s305_clean");
      const cleanSecret = secret();
      await createLogin(admin, clean, cleanSecret);
      const cleanClient = prismaFor(urlForRole(connectionString, clean, cleanSecret));
      const cleanLog = loggerSpy();
      try {
        const ok = await assertRuntimeDatabaseRoleIfEnforced({
          enforce: true,
          logger: cleanLog.logger,
          loadClient: async () => cleanClient,
        });
        assert.equal(ok.enforced, true);
        const cleanUrl = urlForRole(connectionString, clean, cleanSecret);
        assertConnectionLogsSafe(cleanLog.entries, [connectionString, cleanUrl]);

        const refusedLog = loggerSpy();
        await assert.rejects(
          () =>
            assertRuntimeDatabaseRoleIfEnforced({
              enforce: true,
              logger: refusedLog.logger,
              loadClient: async () => admin,
            }),
          (error: unknown) => {
            assert.ok(error instanceof RuntimeRoleGuardError);
            assert.equal(error.code, RUNTIME_ROLE_CAN_BYPASS_RLS);
            const self = findEscape(error.escapes as Escape[], "atributo", "postgres");
            assert.equal(self.is_self, true);
            assert.equal(self.rolsuper, true);
            return true;
          },
        );
        assertConnectionLogsSafe(refusedLog.entries, [connectionString]);

        const parts = connectionParts(cleanUrl);
        assert.throws(
          () => assertConnectionLogsSafe([...cleanLog.entries, { database_host: parts.hostname }], [cleanUrl]),
          /hostname da conexão apareceu no log/,
        );
        assert.throws(
          () => assertConnectionLogsSafe([...cleanLog.entries, { database_secret: parts.password }], [cleanUrl]),
          /password|conexão apareceu no log/i,
        );
        assert.throws(
          () => assertConnectionLogsSafe([...cleanLog.entries, { database_user: parts.username }], [cleanUrl]),
          /username da conexão|campo não-identitário database_user/,
        );
        const collisionUrl = "postgresql://same_role:same_role@db.internal:5432/collision_db";
        assert.doesNotThrow(() =>
          assertConnectionSecretsAbsent(
            '{"session_user":"same_role","current_user":"same_role","escapes":[{"rolname":"same_role"}],"error":{"sessionUser":"same_role","currentUser":"same_role"},"message":"atributo:same_role"}',
            [collisionUrl],
          ),
        );
        assert.throws(
          () => assertConnectionSecretsAbsent('{"database_secret":"same_role"}', [collisionUrl]),
          /username|password da conexão apareceu no log/,
        );
        assert.throws(
          () => assertConnectionSecretsAbsent('{"payload":{"sessionUser":"same_role"}}', [collisionUrl]),
          /username|password da conexão apareceu no log/,
        );
      } finally {
        await cleanClient.$disconnect();
        await dropRole(admin, clean);
      }
    });

    await suite.test("T7/T8 · super renomeado e pertença direta, NOINHERIT, cadeia e SET FALSE recusam", async () => {
      const superRole = token("s305_super");
      const bypass = token("s305_bypass");
      const middle = token("s305_mid");
      const apps = [token("s305_appd"), token("s305_appn"), token("s305_appc"), token("s305_apps")];
      const secrets = new Map<string, string>([superRole, ...apps].map((role) => [role, secret()]));
      await catalog(admin, [
        `CREATE ROLE ${ident(superRole)} LOGIN PASSWORD ${literal(secrets.get(superRole)!)} SUPERUSER NOBYPASSRLS`,
        `CREATE ROLE ${ident(bypass)} NOLOGIN BYPASSRLS`,
        `CREATE ROLE ${ident(middle)} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
        ...apps.map((role) =>
          `CREATE ROLE ${ident(role)} LOGIN PASSWORD ${literal(secrets.get(role)!)} NOSUPERUSER NOBYPASSRLS NOINHERIT`,
        ),
        `GRANT ${ident(bypass)} TO ${ident(apps[0]!)}`,
        `GRANT ${ident(bypass)} TO ${ident(apps[1]!)}`,
        `GRANT ${ident(bypass)} TO ${ident(middle)}`,
        `GRANT ${ident(middle)} TO ${ident(apps[2]!)}`,
        `GRANT ${ident(bypass)} TO ${ident(apps[3]!)} WITH SET FALSE`,
      ]);
      try {
        const renamed = await posture(urlForRole(connectionString, superRole, secrets.get(superRole)!));
        const self = findEscape(renamed.escapes as Escape[], "atributo", superRole);
        assert.equal(self.is_self, true);
        assert.equal(self.rolsuper, true);
        for (const role of apps) {
          const result = await posture(urlForRole(connectionString, role, secrets.get(role)!));
          const inherited = findEscape(result.escapes as Escape[], "atributo", bypass);
          assert.equal(inherited.is_self, false);
        }
      } finally {
        for (const role of apps) await dropRole(admin, role);
        await dropRole(admin, middle);
        await dropRole(admin, bypass);
        await dropRole(admin, superRole);
      }
    });

    await suite.test("T8b/T8c · posse e session_user continuam visíveis depois de SET ROLE", async () => {
      const owner = token("s305_owner");
      const member = token("s305_member");
      const clean = token("s305_setrole");
      const table = token("s305_force");
      const ownerSecret = secret();
      const memberSecret = secret();
      const cleanSecret = secret();
      await catalog(admin, [
        `CREATE ROLE ${ident(owner)} LOGIN PASSWORD ${literal(ownerSecret)} NOSUPERUSER NOBYPASSRLS`,
        `CREATE ROLE ${ident(member)} LOGIN PASSWORD ${literal(memberSecret)} NOSUPERUSER NOBYPASSRLS NOINHERIT`,
        `CREATE ROLE ${ident(clean)} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
        `CREATE TABLE public.${ident(table)} (id int primary key)`,
        `ALTER TABLE public.${ident(table)} ENABLE ROW LEVEL SECURITY`,
        `ALTER TABLE public.${ident(table)} FORCE ROW LEVEL SECURITY`,
        `ALTER TABLE public.${ident(table)} OWNER TO ${ident(owner)}`,
        `GRANT ${ident(owner)} TO ${ident(member)}`,
        `GRANT ${ident(clean)} TO ${ident(member)}`,
      ]);
      try {
        const direct = await posture(urlForRole(connectionString, owner, ownerSecret));
        assert.equal(findEscape(direct.escapes as Escape[], "posse", owner).is_self, true);
        const inherited = await posture(urlForRole(connectionString, member, memberSecret));
        assert.equal(findEscape(inherited.escapes as Escape[], "posse", owner).is_self, false);
        const switched = await posture(urlForRole(connectionString, member, memberSecret, clean));
        assert.equal(findEscape(switched.escapes as Escape[], "posse", owner).is_self, false);
        const switchedSuper = await posture(urlForRole(connectionString, "postgres", new URL(connectionString).password, clean));
        assert.equal(findEscape(switchedSuper.escapes as Escape[], "atributo", "postgres").is_self, true);
      } finally {
        await catalog(admin, [
          `ALTER TABLE public.${ident(table)} OWNER TO postgres`,
          `DROP TABLE public.${ident(table)}`,
        ]);
        await dropRole(admin, member);
        await dropRole(admin, owner);
        await dropRole(admin, clean);
      }
    });

    await suite.test("T8c · dois semi-mutantes session_user→current_user perdem exatamente a via do login", async () => {
      const clean = token("s305_mclean");
      const bypass = token("s305_mbypass");
      const owner = token("s305_mowner");
      const loginBypass = token("s305_mblogin");
      const loginOwner = token("s305_mologin");
      const tableOwner = token("s305_motable");
      const credentials = new Map([loginBypass, loginOwner].map((role) => [role, secret()]));
      await catalog(admin, [
        `CREATE ROLE ${ident(clean)} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
        `CREATE ROLE ${ident(bypass)} NOLOGIN BYPASSRLS`,
        `CREATE ROLE ${ident(owner)} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
        ...[loginBypass, loginOwner].map(
          (role) =>
            `CREATE ROLE ${ident(role)} LOGIN PASSWORD ${literal(credentials.get(role)!)} NOSUPERUSER NOBYPASSRLS NOINHERIT`,
        ),
        `GRANT ${ident(clean)} TO ${ident(loginBypass)}, ${ident(loginOwner)}`,
        `GRANT ${ident(bypass)} TO ${ident(loginBypass)}`,
        `GRANT ${ident(owner)} TO ${ident(loginOwner)}`,
        `CREATE TABLE public.${ident(tableOwner)} (id int)`,
        `ALTER TABLE public.${ident(tableOwner)} ENABLE ROW LEVEL SECURITY`,
        `ALTER TABLE public.${ident(tableOwner)} FORCE ROW LEVEL SECURITY`,
        `ALTER TABLE public.${ident(tableOwner)} OWNER TO ${ident(owner)}`,
      ]);
      const cases = [
        {
          login: loginBypass,
          via: "atributo" as const,
          role: bypass,
          from: "pg_has_role(session_user, r.oid, 'MEMBER')",
        },
        {
          login: loginOwner,
          via: "posse" as const,
          role: owner,
          from: "pg_has_role(session_user, c.relowner, 'MEMBER')",
        },
      ];
      try {
        for (const item of cases) {
          const client = prismaFor(urlForRole(connectionString, item.login, credentials.get(item.login)!, clean));
          try {
            const original = await probeRuntimeRolePosture(client);
            findEscape(original.escapes as Escape[], item.via, item.role);
            assert.ok(RUNTIME_ROLE_GUARD_SQL.includes(item.from));
            const mutant = RUNTIME_ROLE_GUARD_SQL.replace(item.from, "false");
            const rows = await client.$queryRawUnsafe<Escape[]>(mutant);
            assert.equal(
              rows.some((row) => row.via === item.via && row.rolname === item.role),
              false,
              `o semi-mutante da via ${item.via} deveria perder o escape do session_user`,
            );
          } finally {
            await client.$disconnect();
          }
        }
      } finally {
        await catalog(admin, [
          `ALTER TABLE public.${ident(tableOwner)} OWNER TO postgres`,
          `DROP TABLE IF EXISTS public.${ident(tableOwner)}`,
        ]);
        for (const role of [loginBypass, loginOwner, owner, bypass, clean]) await dropRole(admin, role);
      }
    });

    await suite.test("T8d · REPLICATION exercível, papel de servidor e view transitiva são recusados", async () => {
      const repl = token("s305_repl");
      const program = token("s305_program");
      const viewer = token("s305_viewer");
      const readAll = token("s305_readall");
      const table = token("s305_vtable");
      const innerView = token("s305_view_i");
      const outerView = token("s305_view_o");
      const slot = token("s305_slot");
      const secrets = new Map([repl, program, viewer, readAll].map((role) => [role, secret()]));
      await catalog(admin, [
        `CREATE ROLE ${ident(repl)} LOGIN PASSWORD ${literal(secrets.get(repl)!)} REPLICATION NOSUPERUSER NOBYPASSRLS`,
        `CREATE ROLE ${ident(program)} LOGIN PASSWORD ${literal(secrets.get(program)!)} NOSUPERUSER NOBYPASSRLS`,
        `CREATE ROLE ${ident(viewer)} LOGIN PASSWORD ${literal(secrets.get(viewer)!)} NOSUPERUSER NOBYPASSRLS`,
        `CREATE ROLE ${ident(readAll)} LOGIN PASSWORD ${literal(secrets.get(readAll)!)} NOSUPERUSER NOBYPASSRLS`,
        `GRANT pg_execute_server_program TO ${ident(program)}`,
        `GRANT pg_read_all_data TO ${ident(readAll)}`,
        `CREATE TABLE public.${ident(table)} (value text)`,
        `ALTER TABLE public.${ident(table)} ENABLE ROW LEVEL SECURITY`,
        `ALTER TABLE public.${ident(table)} FORCE ROW LEVEL SECURITY`,
        `INSERT INTO public.${ident(table)} VALUES ('a'), ('b')`,
        `CREATE VIEW public.${ident(innerView)} AS SELECT * FROM public.${ident(table)}`,
        `CREATE VIEW public.${ident(outerView)} AS SELECT * FROM public.${ident(innerView)}`,
        `GRANT SELECT ON public.${ident(outerView)} TO ${ident(viewer)}`,
      ]);
      try {
        const replication = await posture(urlForRole(connectionString, repl, secrets.get(repl)!));
        findEscape(replication.escapes as Escape[], "atributo", repl);
        const replicationUrl = urlForRole(connectionString, repl, secrets.get(repl)!);
        const replicationClient = prismaFor(replicationUrl);
        try {
          const created = await replicationClient.$queryRawUnsafe<Array<{ slot_name: string }>>(
            `SELECT slot_name FROM pg_create_physical_replication_slot(${literal(slot)})`,
          );
          assert.equal(created[0]?.slot_name, slot, "a porta REPLICATION precisa criar um slot físico real");
          await replicationClient.$executeRawUnsafe(
            `DO $$ BEGIN PERFORM pg_drop_replication_slot(${literal(slot)}); END $$`,
          );
        } finally {
          await replicationClient.$disconnect();
        }
        await catalog(admin, [`ALTER ROLE ${ident(repl)} NOREPLICATION`]);
        const deniedReplicationClient = prismaFor(replicationUrl);
        try {
          await assert.rejects(
            deniedReplicationClient.$queryRawUnsafe(
              `SELECT slot_name FROM pg_create_physical_replication_slot(${literal(slot)})`,
            ),
            /42501|permission denied to use replication slots/i,
            "sem REPLICATION, a mesma porta deve recusar por privilégio",
          );
        } finally {
          await deniedReplicationClient.$disconnect();
        }
        const serverRole = await posture(urlForRole(connectionString, program, secrets.get(program)!));
        findEscape(serverRole.escapes as Escape[], "atributo", "pg_execute_server_program");
        const viaView = await posture(urlForRole(connectionString, viewer, secrets.get(viewer)!));
        assert.equal(findEscape(viaView.escapes as Escape[], "view", "postgres").objetos, 2);
        const readAllPosture = await posture(urlForRole(connectionString, readAll, secrets.get(readAll)!));
        findEscape(readAllPosture.escapes as Escape[], "view", "postgres");

        const programClient = prismaFor(urlForRole(connectionString, program, secrets.get(program)!));
        const viewerClient = prismaFor(urlForRole(connectionString, viewer, secrets.get(viewer)!));
        const readAllClient = prismaFor(urlForRole(connectionString, readAll, secrets.get(readAll)!));
        try {
          const copied = await programClient.$queryRawUnsafe<Array<{ line: string }>>(
            `COPY (SELECT 'porta-programa') TO PROGRAM 'cat >/dev/null'`,
          );
          assert.ok(Array.isArray(copied));
          const visible = await viewerClient.$queryRawUnsafe<Array<{ n: bigint }>>(
            `SELECT count(*)::bigint AS n FROM public.${ident(outerView)}`,
          );
          assert.equal(Number(visible[0]!.n), 2);
          const filtered = await readAllClient.$queryRawUnsafe<Array<{ n: bigint }>>(
            `SELECT count(*)::bigint AS n FROM public.${ident(table)}`,
          );
          assert.equal(Number(filtered[0]!.n), 0);
        } finally {
          await Promise.all([programClient.$disconnect(), viewerClient.$disconnect(), readAllClient.$disconnect()]);
        }
      } finally {
        await admin.$executeRawUnsafe(
          `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = ${literal(slot)}) THEN PERFORM pg_drop_replication_slot(${literal(slot)}); END IF; END $$`,
        );
        await catalog(admin, [
          `DROP VIEW IF EXISTS public.${ident(outerView)}`,
          `DROP VIEW IF EXISTS public.${ident(innerView)}`,
          `DROP TABLE IF EXISTS public.${ident(table)}`,
        ]);
        for (const role of [program, viewer, readAll, repl]) await dropRole(admin, role);
      }
    });

    await suite.test(
      "T8e · qualquer view/matview sobre tabela FORCE recusa, sem olhar dono nem privilégio (D-405-PROIBIR-VIEWS)",
      async () => {
        const tables = await createViewRuleTables(admin);
        const readers = {
          rnone: token("s305_c4_rnone"),
          rsel: token("s305_c4_rsel"),
          rupd: token("s305_c4_rupd"),
          rins: token("s305_c4_rins"),
        };
        const secrets = new Map(Object.values(readers).map((role) => [role, secret()]));
        const readerUrl = (role: string): string => urlForRole(connectionString, role, secrets.get(role)!);
        const lines = async (role: string): Promise<string[]> =>
          escapeLines((await posture(readerUrl(role))).escapes as Escape[]);
        try {
          await catalog(
            admin,
            Object.values(readers).map(
              (role) =>
                `CREATE ROLE ${ident(role)} LOGIN PASSWORD ${literal(secrets.get(role)!)} NOSUPERUSER NOBYPASSRLS NOREPLICATION NOCREATEDB NOCREATEROLE NOINHERIT`,
            ),
          );
          for (const kase of VIEW_RULE_CASES) {
            const grants =
              kase === "COL"
                ? [
                    `GRANT SELECT (tenant_id, value) ON <obj> TO ${ident(readers.rsel)}`,
                    `GRANT UPDATE (value) ON <obj> TO ${ident(readers.rupd)}`,
                    `GRANT INSERT (tenant_id, value) ON <obj> TO ${ident(readers.rins)}`,
                  ]
                : kase === "CTL"
                  ? [`GRANT SELECT ON <obj> TO ${ident(readers.rsel)}`]
                  : [];
            const object = await createViewRuleObject(admin, tables, kase, grants);
            try {
              if (kase === "COL") {
                for (const role of [readers.rsel, readers.rupd, readers.rins]) {
                  assert.deepEqual(
                    await viewRuleAnchor(admin, role, object),
                    { table: false, column: true },
                    `caso COL: a âncora de ${role} precisa ser privilégio SÓ de coluna (tabela=f, coluna=t)`,
                  );
                }
                assert.ok(
                  (await rowsThroughView(readerUrl(readers.rsel), object.name, "A")).includes("B"),
                  "caso COL: SELECT de coluna precisa ler B sob A pela view (o efeito que a regra fecha)",
                );
                const updated = await updateThroughView(readerUrl(readers.rupd), object.name);
                const touched = await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
                  `SELECT count(*)::bigint AS n FROM public.${ident(tables.protectedTable)} WHERE tenant_id = 'B' AND value = 'c4-tocado'`,
                );
                assert.ok(
                  updated >= 1 && Number(touched[0]?.n) >= 1,
                  `caso COL: UPDATE de coluna sem WHERE precisa alterar linha de B sob A (alterou ${updated})`,
                );
                await insertThroughView(readerUrl(readers.rins), object.name);
                const inserted = await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
                  `SELECT count(*)::bigint AS n FROM public.${ident(tables.protectedTable)} WHERE tenant_id = 'B' AND value = 'insert-b'`,
                );
                assert.equal(Number(inserted[0]?.n), 1, "caso COL: INSERT de coluna precisa gravar B sob A pela view");
                for (const role of [readers.rsel, readers.rupd, readers.rins, readers.rnone]) {
                  assert.deepEqual(
                    await lines(role),
                    ["view/postgres/1"],
                    `caso COL: a trava de ${role} precisa recusar exatamente a view ${object.name}`,
                  );
                }
              } else if (kase === "COM" || kase === "MAT") {
                assert.deepEqual(
                  await viewRuleAnchor(admin, readers.rnone, object),
                  { table: false, column: false },
                  `caso ${kase}: a âncora de ${readers.rnone} precisa ser SEM privilégio algum`,
                );
                assert.deepEqual(
                  await lines(readers.rnone),
                  [`view/${tables.commonOwner}/1`],
                  `caso ${kase}: a trava precisa recusar a ${object.materialized ? "matview" : "view"} de dono comum sem grant`,
                );
              } else {
                for (const role of [readers.rsel, readers.rnone]) {
                  assert.deepEqual(
                    await lines(role),
                    [],
                    `caso CTL: view sobre tabela SEM FORCE não pode produzir escape para ${role}`,
                  );
                }
              }
            } finally {
              await dropViewRuleObject(admin, object);
            }
          }
        } finally {
          for (const role of Object.values(readers)) await dropRole(admin, role);
          await dropViewRuleTables(admin, tables);
        }
      },
    );

    await suite.test("T8f · a trava e o MODO 6 avaliam o mesmo CTE, sem view_escape", () => {
      const ctePattern = /WITH RECURSIVE view_walk[\s\S]*?view_force AS \([\s\S]*?\n\s*\)(?=\s*\n\s*SELECT)/g;
      const scriptSource = readFileSync(path.join(REPO_ROOT, "scripts", "db-runtime-role.sh"), "utf8");
      const guardCtes = RUNTIME_ROLE_GUARD_SQL.match(ctePattern) ?? [];
      const scriptCtes = scriptSource.match(ctePattern) ?? [];
      assert.equal(guardCtes.length, 1, "a trava precisa ter exatamente um CTE da propriedade de view");
      assert.equal(scriptCtes.length, 2, "o script precisa ter o mesmo CTE no DO e na linha final");
      const normalized = [guardCtes[0]!, ...scriptCtes].map((value) => value.replace(/\s+/g, ""));
      assert.equal(normalized[1], normalized[0], "o CTE do DO divergiu da trava");
      assert.equal(normalized[2], normalized[0], "o CTE da linha final divergiu da trava");
      assert.doesNotMatch(RUNTIME_ROLE_GUARD_SQL, /view_escape/, "a trava não pode conservar o filtro view_escape");
      assert.doesNotMatch(scriptSource, /view_escape/, "o script não pode conservar o filtro view_escape");
    });

    await suite.test("T14a/b · o procedimento converge, é idempotente e falha fechado nos modos nomeados", async () => {
      const psql = spawnSync("bash", ["-c", "psql --version"], {
        encoding: "utf8",
        timeout: 10_000,
      });
      assert.equal(psql.status, 0, `psql: ausente — pré-requisito da suíte -db\n${psql.stderr ?? ""}`);
      assert.match(psql.stdout ?? "", /psql \(PostgreSQL\) 16\./, "T14b exige psql 16");
      const roleScriptSource = readFileSync(ROLE_SCRIPT, "utf8");
      assert.match(roleScriptSource, /\\password :"role"/);
      assert.match(roleScriptSource, /password_encryption=scram-sha-256/);
      assert.doesNotMatch(roleScriptSource, /san3\.password|:'password'|set_config\([^\n]*password/i);
      assert.doesNotMatch(roleScriptSource, /ALTER ROLE %I WITH PASSWORD %L/);

      const runtime = token("s305_runtime");
      const runtimeSecret = secret();
      const sentinelSchema = token("s305_sentinel");
      const sentinelTable = token("outside_public");
      await catalog(admin, [
        `CREATE SCHEMA ${ident(sentinelSchema)}`,
        `CREATE TABLE ${ident(sentinelSchema)}.${ident(sentinelTable)} (id int)`,
      ]);
      try {
        const expectedDmlRelations = await admin.$queryRawUnsafe<Array<{ relation: string }>>(`
          SELECT format('%I.%I', n.nspname, c.relname) AS relation
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relkind IN ('r', 'p')
           ORDER BY c.relname`);
        assert.ok(expectedDmlRelations.length > 0, "catálogo migrado precisa ter relações públicas r/p");
        const first = await runRoleScript(admin, connectionString, runtime, runtimeSecret);
        assert.equal(first.status, 0, first.stdout + first.stderr);
        // tabelas_com_dml: B-ASS-08 (M5) 133 → 139 — exatamente as 6 tabelas novas (billing_outbox,
        // subscription_statement_invoices, subscription_statement_charges, billing_webhook_events, billing_statement_refs,
        // billing_invoice_sequences) recebem DML pelo DEFAULT PRIVILEGES do script; posse_force e views_sobre_force seguem 0.
        // B-ASS-09 (M6) 139 → 142 — exatamente as 3 tabelas da M6 (economic_groups, economic_group_members, platform_fx_rates).
        // B-APROVACOES-DURAVEIS (item 67) 142 → 143 — exatamente a tabela nova do bloco (operational_approvals).
        // B-APP-ORG-2S (S1) 143 → 144 — exatamente a tabela nova do bloco (user_creation_log).
        // B-GRUPO-GESTOR-1a (FM) 144 → 146 — exatamente as 2 tabelas da migração 20260906000000_group_managers
        // (economic_group_managers, user_deactivation_requests).
        // B-EVIDENCIA-INDICE (F1) 147 → 148 — exatamente a tabela nova do bloco (mobile_evidences, migração
        // 20261127000000_add_mobile_evidences), que recebe DML pelo DEFAULT PRIVILEGES do script.
        // B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B) 148 → 149 — exatamente a tabela nova do bloco (vehicle_types),
        // que recebe DML pelo DEFAULT PRIVILEGES do script.
        // B-LEG-M01-07 149 → 150 — exatamente a tabela nova do bloco (impound_process_documents),
        // que recebe DML pelo DEFAULT PRIVILEGES do script.
        // B-LEG-M01-08 150 → 151 — exatamente a tabela nova do bloco (impound_received_documents, migração
        // 20261201000000_impound_received_documents), que recebe DML pelo DEFAULT PRIVILEGES do script.
        // B-LEG-M01-10: 151 → 153 — exatamente as 2 tabelas novas (yard_price_sheets,
        // yard_price_sheet_items), que recebem DML pelo DEFAULT PRIVILEGES do script.
        // B-LEG-M14-02: 153 → 156 — exatamente as 3 tabelas novas (historical_records,
        // historical_attachments, historical_links), que recebem DML pelo DEFAULT PRIVILEGES do script.
        // B-LEG-M14-04: 156 → 158 — exatamente legacy_import_batches e legacy_record_maps.
        // B-LEG-M11-02: 158 → 159 — exatamente legacy_user_reconciliations.
        // B-LEG-M12-01: 159 → 160 — exatamente geographic_codes.
        // B-LEG-M11-03: 160 → 161 — exatamente user_permission_grants.
        // B-LEG-M14-06: 161 → 162 — exatamente legacy_import_issues.
        // B-LEG-M09-05: 162 → 163 — exatamente release_authority_reversals (migração 20261211120000_m09_05_release_authority_reversal), que recebe DML pelo DEFAULT PRIVILEGES do script.
        assert.match(
          first.stdout,
          new RegExp(`^${runtime}\\|f\\|f\\|f\\|f\\|0\\|0\\|${expectedDmlRelations.length}$`, "m"),
          "stdout precisa declarar o número derivado das relações capturadas antes do provisionamento",
        );
        const dmlRows = await admin.$queryRawUnsafe<
          Array<{ relation: string; privilege: string; granted: boolean }>
        >(`
          SELECT relation,
                 privilege,
                 has_table_privilege(${literal(runtime)}, relation, privilege) AS granted
            FROM unnest(ARRAY[${expectedDmlRelations.map(({ relation }) => literal(relation)).join(",")}]) AS relation
           CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privilege
           ORDER BY relation, privilege`);
        assert.deepEqual(
          missingDmlPrivileges(dmlRows),
          [],
          "runtime DML: quatro privilégios por relação, sem aceitar ANY da lista",
        );
        const forbiddenGrants = await admin.$queryRawUnsafe<
          Array<{ table_schema: string; table_name: string; privilege_type: string; is_grantable: string }>
        >(`
          SELECT table_schema, table_name, privilege_type, is_grantable
            FROM information_schema.role_table_grants
           WHERE grantee = ${literal(runtime)}
             AND (table_schema <> 'public' OR privilege_type = 'TRUNCATE' OR is_grantable = 'YES')
           ORDER BY table_schema, table_name, privilege_type`);
        assert.deepEqual(
          forbiddenRuntimeGrants(forbiddenGrants),
          [],
          "runtime DML: nenhuma concessão fora de public, TRUNCATE ou grant option",
        );
        // B-LEG-M11-04 acrescenta user_access_scopes; expectedDmlRelations deriva a nova relação
        // e mantém a prova individual dos quatro privilégios.
        // B-LEG-M12-02 acrescenta holiday_dates; o catálogo capturado antes do provisionamento
        // deriva a relação e mantém a prova individual dos quatro privilégios.
        // B-LEG-M12-07 acrescenta financial_institutions; o catálogo capturado antes do provisionamento
        // deriva a relação e mantém a prova individual dos quatro privilégios.
        // B-LEG-M12-10 acrescenta faq_items e reference_documents; expectedDmlRelations deriva as duas
        // relações e mantém a prova individual dos quatro privilégios.
        // B-LEG-M14-12 acrescenta legacy_retention_orders; o catálogo capturado antes do provisionamento
        // deriva a relação e mantém a prova individual dos quatro privilégios.
        // B-LEG-M08-01 acrescenta as sete relações da fundação de pessoas; a mesma derivação as inclui.
        const firstPassword = await admin.$queryRawUnsafe<Array<{ rolpassword: string | null }>>(
          `SELECT rolpassword FROM pg_authid WHERE rolname = ${literal(runtime)}`,
        );
        assert.match(firstPassword[0]?.rolpassword ?? "", /^SCRAM-SHA-256\$/);
        const secondSecret = secret();
        const second = await runRoleScript(admin, connectionString, runtime, secondSecret, {
          PGOPTIONS: "-c password_encryption=md5",
        });
        assert.equal(second.status, 0, second.stdout + second.stderr);
        const secondPassword = await admin.$queryRawUnsafe<Array<{ rolpassword: string | null }>>(
          `SELECT rolpassword FROM pg_authid WHERE rolname = ${literal(runtime)}`,
        );
        assert.match(secondPassword[0]?.rolpassword ?? "", /^SCRAM-SHA-256\$/);
        const secondLogin = prismaFor(urlForRole(connectionString, runtime, secondSecret));
        try {
          assert.equal((await probeRuntimeRolePosture(secondLogin)).escapes.length, 0);
        } finally {
          await secondLogin.$disconnect();
        }

        const viewTable = token("s305_script_t");
        const innerView = token("s305_script_vi");
        const outerView = token("s305_script_vo");
        await catalog(admin, [
          `CREATE TABLE public.${ident(viewTable)} (id int)`,
          `ALTER TABLE public.${ident(viewTable)} ENABLE ROW LEVEL SECURITY`,
          `ALTER TABLE public.${ident(viewTable)} FORCE ROW LEVEL SECURITY`,
          `CREATE VIEW public.${ident(innerView)} AS SELECT * FROM public.${ident(viewTable)}`,
          `CREATE VIEW public.${ident(outerView)} AS SELECT * FROM public.${ident(innerView)}`,
          `GRANT SELECT ON public.${ident(outerView)} TO ${ident(runtime)}`,
        ]);
        try {
          const mode6 = await runRoleScript(admin, connectionString, runtime, secret());
          assert.equal(mode6.status, 3, mode6.stdout + mode6.stderr);
          assert.match(mode6.stderr, /MODO 6/);
        } finally {
          await catalog(admin, [
            `REVOKE SELECT ON public.${ident(outerView)} FROM ${ident(runtime)}`,
            `DROP VIEW IF EXISTS public.${ident(outerView)}`,
            `DROP VIEW IF EXISTS public.${ident(innerView)}`,
            `DROP TABLE IF EXISTS public.${ident(viewTable)}`,
          ]);
        }

        const noCreate = token("s305_nocr");
        const noCreateSecret = secret();
        await createLogin(admin, noCreate, noCreateSecret);
        try {
          const denied = await runRoleScript(
            admin,
            urlForRole(connectionString, noCreate, noCreateSecret),
            token("s305_target"),
            secret(),
          );
          assert.equal(denied.status, 3, denied.stdout + denied.stderr);
          assert.match(denied.stderr, /MODO 1/);
        } finally {
          await dropRole(admin, noCreate);
        }

        const loggingAll = await runRoleScript(admin, connectionString, runtime, secret(), {
          PGOPTIONS: "-c log_statement=all",
        });
        assert.equal(loggingAll.status, 0, loggingAll.stdout + loggingAll.stderr);
        assert.doesNotMatch(loggingAll.stderr, /MODO 0/);

        const migrator = token("s305_migrator");
        const migratorSecret = secret();
        const badAttribute = token("s305_mode2");
        const foreignTables = token("s305_mode3");
        const foreignRole = token("s305_mode4");
        const stickyRole = token("s305_mode5");
        const stickyBypass = token("s305_sticky");
        await catalog(admin, [
          `CREATE ROLE ${ident(migrator)} LOGIN PASSWORD ${literal(migratorSecret)} CREATEROLE NOSUPERUSER NOBYPASSRLS`,
          `CREATE ROLE ${ident(badAttribute)} LOGIN BYPASSRLS`,
          `CREATE ROLE ${ident(foreignTables)} LOGIN NOSUPERUSER NOBYPASSRLS`,
          `CREATE ROLE ${ident(foreignRole)} LOGIN NOSUPERUSER NOBYPASSRLS`,
          `CREATE ROLE ${ident(stickyRole)} LOGIN NOSUPERUSER NOBYPASSRLS`,
          `CREATE ROLE ${ident(stickyBypass)} NOLOGIN BYPASSRLS`,
          `GRANT ${ident(badAttribute)} TO ${ident(migrator)} WITH ADMIN OPTION`,
          `GRANT ${ident(foreignTables)} TO ${ident(migrator)} WITH ADMIN OPTION`,
          `GRANT ${ident(stickyRole)} TO ${ident(migrator)} WITH ADMIN OPTION`,
          `GRANT ${ident(stickyBypass)} TO ${ident(stickyRole)}`,
        ]);
        const migratorUrl = urlForRole(connectionString, migrator, migratorSecret);
        try {
          const mode2 = await runRoleScript(admin, migratorUrl, badAttribute, secret(), {
            DB_MIGRATOR_ROLE: migrator,
          });
          assert.equal(mode2.status, 3, mode2.stdout + mode2.stderr);
          assert.match(mode2.stderr, /MODO 2.*BYPASSRLS/s);

          const mode3 = await runRoleScript(admin, migratorUrl, foreignTables, secret(), {
            DB_MIGRATOR_ROLE: migrator,
          });
          assert.equal(mode3.status, 3, mode3.stdout + mode3.stderr);
          assert.match(mode3.stderr, /MODO 3/);

          const mode4 = await runRoleScript(admin, migratorUrl, foreignRole, secret(), {
            DB_MIGRATOR_ROLE: migrator,
          });
          assert.equal(mode4.status, 3, mode4.stdout + mode4.stderr);
          assert.match(mode4.stderr, /MODO 4/);

          const mode5 = await runRoleScript(admin, migratorUrl, stickyRole, secret(), {
            DB_MIGRATOR_ROLE: migrator,
          });
          assert.equal(mode5.status, 3, mode5.stdout + mode5.stderr);
          assert.match(mode5.stderr, /MODO 5/);
        } finally {
          for (const role of [foreignRole, foreignTables, badAttribute, stickyRole, stickyBypass, migrator]) {
            await dropRole(admin, role);
          }
        }

        const chainBypass = token("s305_chain_b");
        const chainMiddle = token("s305_chain_m");
        await catalog(admin, [
          `CREATE ROLE ${ident(chainBypass)} NOLOGIN BYPASSRLS`,
          `CREATE ROLE ${ident(chainMiddle)} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
          `GRANT ${ident(chainBypass)} TO ${ident(chainMiddle)}`,
          `GRANT ${ident(chainMiddle)} TO ${ident(runtime)}`,
        ]);
        try {
          const chain = await runRoleScript(admin, connectionString, runtime, secret());
          assert.equal(chain.status, 0, chain.stdout + chain.stderr);
          const memberships = await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
            `SELECT count(*)::bigint AS n FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = ${literal(runtime)})`,
          );
          assert.equal(Number(memberships[0]!.n), 0, "o primeiro salto da cadeia precisa ser revogado");
        } finally {
          await dropRole(admin, chainMiddle);
          await dropRole(admin, chainBypass);
        }

        const replicationRole = token("s305_script_repl");
        await catalog(admin, [
          `CREATE ROLE ${ident(replicationRole)} NOLOGIN REPLICATION NOSUPERUSER NOBYPASSRLS`,
          `GRANT ${ident(replicationRole)} TO ${ident(runtime)}`,
        ]);
        try {
          const replicationMembership = await runRoleScript(admin, connectionString, runtime, secret());
          assert.equal(replicationMembership.status, 0, replicationMembership.stdout + replicationMembership.stderr);
          const membership = await admin.$queryRawUnsafe<Array<{ member: boolean }>>(`
            SELECT pg_has_role(
              (SELECT oid FROM pg_roles WHERE rolname = ${literal(runtime)}),
              (SELECT oid FROM pg_roles WHERE rolname = ${literal(replicationRole)}),
              'MEMBER'
            ) AS member
          `);
          assert.equal(membership[0]!.member, false, "pertença a papel REPLICATION precisa ser revogada");
        } finally {
          await dropRole(admin, replicationRole);
        }

        const rollbackRole = token("s305_rollback");
        const rollbackTable = token("s305_rollback_t");
        const rollbackBypass = token("s305_rollback_b");
        await catalog(admin, [
          `CREATE ROLE ${ident(rollbackRole)} LOGIN SUPERUSER BYPASSRLS CREATEDB REPLICATION`,
          `CREATE ROLE ${ident(rollbackBypass)} NOLOGIN BYPASSRLS`,
          `GRANT ${ident(rollbackBypass)} TO ${ident(rollbackRole)}`,
          `CREATE TABLE public.${ident(rollbackTable)} (id int)`,
          `ALTER TABLE public.${ident(rollbackTable)} ENABLE ROW LEVEL SECURITY`,
          `ALTER TABLE public.${ident(rollbackTable)} FORCE ROW LEVEL SECURITY`,
          `ALTER TABLE public.${ident(rollbackTable)} OWNER TO ${ident(rollbackRole)}`,
        ]);
        try {
          const rollback = await runRoleScript(admin, connectionString, rollbackRole, secret());
          assert.equal(rollback.status, 3, rollback.stdout + rollback.stderr);
          assert.match(rollback.stderr, /posse:.*MODO 3/s);
          const beforeFix = await admin.$queryRawUnsafe<
            Array<{ rolsuper: boolean; rolbypassrls: boolean; rolreplication: boolean; rolcreatedb: boolean; member: boolean }>
          >(`
            SELECT r.rolsuper, r.rolbypassrls, r.rolreplication, r.rolcreatedb,
                   pg_has_role(r.oid, b.oid, 'MEMBER') AS member
            FROM pg_roles r CROSS JOIN pg_roles b
            WHERE r.rolname = ${literal(rollbackRole)} AND b.rolname = ${literal(rollbackBypass)}
          `);
          assert.deepEqual(beforeFix[0], {
            rolsuper: true,
            rolbypassrls: true,
            rolreplication: true,
            rolcreatedb: true,
            member: true,
          });
          await catalog(admin, [`ALTER TABLE public.${ident(rollbackTable)} OWNER TO postgres`]);
          const fixed = await runRoleScript(admin, connectionString, rollbackRole, secret());
          assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);
          assert.match(
            fixed.stdout,
            new RegExp(`^${rollbackRole}\\|f\\|f\\|f\\|f\\|0\\|0\\|`, "m"),
            "atributos convergem",
          );
        } finally {
          await catalog(admin, [
            `ALTER TABLE IF EXISTS public.${ident(rollbackTable)} OWNER TO postgres`,
            `DROP TABLE IF EXISTS public.${ident(rollbackTable)}`,
          ]);
          await dropRole(admin, rollbackRole);
          await dropRole(admin, rollbackBypass);
        }

        const argvDir = mkdtempSync(path.join(tmpdir(), "s305-argv-"));
        const argvFile = path.join(argvDir, "argv.txt");
        const shim = path.join(argvDir, "psql");
        const argvSecret = secret();
        try {
          writeFileSync(
            shim,
            '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$SAN3_ARGV_FILE"\ncat >/dev/null\nexit 0\n',
            "utf8",
          );
          chmodSync(shim, 0o755);
          const shimmed = await runRoleScript(admin, connectionString, token("s305_argv"), argvSecret, {
            PATH: `${argvDir}${path.delimiter}${process.env.PATH ?? ""}`,
            SAN3_ARGV_FILE: argvFile,
          });
          assert.equal(shimmed.status, 0, shimmed.stdout + shimmed.stderr);
          const argv = readFileSync(argvFile, "utf8");
          assert.doesNotMatch(argv, new RegExp(argvSecret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
          assert.doesNotMatch(argv, /-v\s+password=/);
        } finally {
          rmSync(argvDir, { recursive: true, force: true });
        }

        const migratorOk = token("s305_migok");
        const migratorOkSecret = secret();
        const runtimeOk = token("s305_rtok");
        const database = token("s305_db");
        await catalog(admin, [
          `CREATE ROLE ${ident(migratorOk)} LOGIN PASSWORD ${literal(migratorOkSecret)} CREATEROLE NOSUPERUSER NOBYPASSRLS`,
        ]);
        const created = await runCatalogPsql(admin, connectionString, [
          "-X",
          "-v",
          "ON_ERROR_STOP=1",
          "-c",
          `CREATE DATABASE ${ident(database)} OWNER ${ident(migratorOk)}`,
        ]);
        assert.equal(created.status, 0, created.stdout + created.stderr);
        const databaseUrl = new URL(urlForRole(connectionString, migratorOk, migratorOkSecret));
        databaseUrl.pathname = `/${database}`;
        try {
          const provisioned = await runRoleScript(admin, databaseUrl.toString(), runtimeOk, secret(), {
            DB_MIGRATOR_ROLE: migratorOk,
          });
          assert.equal(provisioned.status, 0, provisioned.stdout + provisioned.stderr);
          assert.match(provisioned.stdout, new RegExp(`^${runtimeOk}\\|f\\|f\\|f\\|f\\|0\\|0\\|0$`, "m"));
          const future = await runCatalogPsql(admin, databaseUrl.toString(), [
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-c",
            "CREATE TABLE public.future_default (id serial primary key)",
          ]);
          assert.equal(future.status, 0, future.stdout + future.stderr);
          const adminDatabaseUrl = new URL(connectionString);
          adminDatabaseUrl.pathname = `/${database}`;
          const privileges = runPsqlReadOnly(adminDatabaseUrl.toString(), [
            "-X",
            "-At",
            "-c",
            `SELECT has_table_privilege(${literal(runtimeOk)}, 'public.future_default', 'SELECT,INSERT,UPDATE,DELETE'), has_sequence_privilege(${literal(runtimeOk)}, 'public.future_default_id_seq', 'USAGE,SELECT')`,
          ]);
          assert.equal(privileges.status, 0, privileges.stdout + privileges.stderr);
          assert.match(privileges.stdout, /^t\|t$/m);
        } finally {
          await withRoleCatalogLock(admin, async () => {
            const terminated = runPsqlReadOnly(connectionString, [
              "-X",
              "-At",
              "-c",
              `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${literal(database)} AND pid <> pg_backend_pid()`,
            ]);
            assert.equal(terminated.status, 0, terminated.stdout + terminated.stderr);
          });
          const dropped = await runCatalogPsql(admin, connectionString, [
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-c",
            `DROP DATABASE ${ident(database)}`,
          ]);
          assert.equal(dropped.status, 0, dropped.stdout + dropped.stderr);
          await dropRole(admin, runtimeOk);
          await dropRole(admin, migratorOk);
        }
      } finally {
        await dropRole(admin, runtime);
        await catalog(admin, [`DROP SCHEMA IF EXISTS ${ident(sentinelSchema)} CASCADE`]);
      }

      const missing = spawnSync("bash", [ROLE_SCRIPT], {
        cwd: REPO_ROOT,
        env: psqlEnv(connectionString, { DB_RUNTIME_PASSWORD: "", DB_RUNTIME_ROLE: token("s305_missing") }),
        encoding: "utf8",
        timeout: 10_000,
      });
      assert.notEqual(missing.status, 0, "senha ausente precisa propagar falha no bash/entrypoint");
    });

    await suite.test(
      "T14c · filhos escritores respeitam a trava única e a guarda estrutural é fechada",
      { timeout: 45_000 },
      async () => {
        const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
        const catalogHelperStart = source.indexOf("async function runCatalogCommand(");
        const roleHelperStart = source.indexOf("async function runRoleScript(");
        const psqlHelperStart = source.indexOf("async function runCatalogPsql(");
        assert.ok(catalogHelperStart >= 0 && roleHelperStart > catalogHelperStart && psqlHelperStart > roleHelperStart);
        const catalogHelper = source.slice(catalogHelperStart, roleHelperStart);
        const roleHelper = source.slice(roleHelperStart, source.indexOf("function runPsqlReadOnly(", roleHelperStart));
        const psqlHelper = source.slice(psqlHelperStart, source.indexOf("async function waitFor(", psqlHelperStart));
        assert.match(catalogHelper, /withRoleCatalogLock\(admin/);
        assert.match(roleHelper, /runCatalogCommand\(admin, "bash", \[ROLE_SCRIPT\]/);
        assert.doesNotMatch(roleHelper, /spawnCommand\(/);
        assert.match(psqlHelper, /runCatalogCommand\(admin, "bash"/);
        assert.equal((source.match(/\bspawnCommand\(/g) ?? []).length, 2);
        assert.equal((source.match(/\brunCatalogCommand\(/g) ?? []).length, 4);
        assert.equal((source.match(/\bROLE_SCRIPT\b/g) ?? []).length, 5);
        const helperWriters = (source.match(/\bstartChildServer\(/g) ?? []).length;
        const directWriters = (source.match(/\bspawn\(/g) ?? []).length;
        assert.equal(helperWriters + directWriters, 2);
        assert.equal((source.match(/\bspawnSync\(/g) ?? []).length, 3);

        const heldClient = prismaFor(connectionString);
        const observer = prismaFor(connectionString);
        const role = token("s305_canary");
        const roleSecret = secret();
        let releaseLock: (() => void) | undefined;
        let announceLocked: (() => void) | undefined;
        const locked = new Promise<void>((resolve) => (announceLocked = resolve));
        const release = new Promise<void>((resolve) => (releaseLock = resolve));
        let holder: Promise<void> | undefined;
        let action: Promise<ChildResult> | undefined;
        try {
          holder = withRoleCatalogLock(heldClient, async () => {
            announceLocked?.();
            await release;
          });
          await locked;
          action = runRoleScript(admin, connectionString, role, roleSecret);
          await new Promise((resolve) => setTimeout(resolve, 400));
          const beforeRelease = await observer.$queryRawUnsafe<Array<{ n: bigint }>>(
            `SELECT count(*)::bigint AS n FROM pg_roles WHERE rolname = ${literal(role)}`,
          );
          assert.equal(Number(beforeRelease[0]!.n), 0, "nenhum efeito de catálogo pode preceder a trava");
          releaseLock?.();
          await holder;
          const result = await action;
          assert.equal(result.timedOut, false);
          assert.equal(result.status, 0, result.stdout + result.stderr);
          const afterRelease = await observer.$queryRawUnsafe<Array<{ n: bigint }>>(
            `SELECT count(*)::bigint AS n FROM pg_roles WHERE rolname = ${literal(role)}`,
          );
          assert.equal(Number(afterRelease[0]!.n), 1);
        } finally {
          releaseLock?.();
          await holder?.catch(() => undefined);
          await action?.catch(() => undefined);
          await dropRole(admin, role);
          await Promise.all([heldClient.$disconnect(), observer.$disconnect()]);
        }
      },
    );

    await suite.test(
      "T14d · MODO 6: qualquer view/matview sobre tabela FORCE recusa o papel novo, sem olhar dono nem privilégio",
      { timeout: 90_000 },
      async () => {
        const tables = await createViewRuleTables(admin);
        try {
          for (const kase of VIEW_RULE_CASES) {
            const runtime = token(`s305_c4_rt_${kase.toLowerCase()}`);
            await catalog(admin, [
              `CREATE ROLE ${ident(runtime)} NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOREPLICATION NOCREATEDB NOCREATEROLE`,
            ]);
            let object: ViewRuleObject | undefined;
            try {
              object = await createViewRuleObject(
                admin,
                tables,
                kase,
                kase === "COL" ? [`GRANT SELECT (tenant_id, value) ON <obj> TO ${ident(runtime)}`] : [],
              );
              assert.deepEqual(
                await viewRuleAnchor(admin, runtime, object),
                { table: false, column: kase === "COL" },
                `caso ${kase}: âncora imediatamente antes do script (tabela=f; coluna=${kase === "COL" ? "t" : "f"})`,
              );
              const result = await runRoleScript(admin, connectionString, runtime, secret());
              if (kase === "CTL") {
                assert.equal(result.status, 0, `caso CTL: view sobre tabela SEM FORCE deveria convergir\n${result.stdout}${result.stderr}`);
                assert.match(
                  result.stdout,
                  new RegExp(`^${runtime}\\|f\\|f\\|f\\|f\\|0\\|0\\|`, "m"),
                  "caso CTL: precisa terminar com posse=0 e views=0",
                );
              } else {
                assert.equal(result.status, 3, `caso ${kase}: status deveria ser 3\n${result.stdout}${result.stderr}`);
                assert.match(result.stderr, /MODO 6/, `caso ${kase}: a mensagem precisa nomear MODO 6`);
                assert.match(
                  result.stderr,
                  new RegExp(`por 1 via\\(s\\): view:${object.name}\\.`),
                  `caso ${kase}: MODO 6 precisa nomear exatamente a view do caso`,
                );
              }
            } finally {
              if (object) await dropViewRuleObject(admin, object);
              await dropRole(admin, runtime);
            }
          }
        } finally {
          await dropViewRuleTables(admin, tables);
        }
      },
    );

    await suite.test(
      "T15 · boot real recusa super antes do Redis e aceita papel limpo",
      { timeout: 90_000 },
      async () => {
        const refuseBoot = async (guard: "default" | "explicit"): Promise<void> => {
          const [port, portalPort] = await Promise.all([reserveFreePort(), reserveFreePort()]);
          const env: NodeJS.ProcessEnv = {
            ...process.env,
            ...PROD_BASE,
            DATABASE_URL: connectionString,
            PORT: String(port),
            PORTAL_PORT: String(portalPort),
          };
          if (guard === "explicit") env.DATABASE_RUNTIME_ROLE_GUARD = "enforce";
          else delete env.DATABASE_RUNTIME_ROLE_GUARD;
          const child = await startBackend(env);
          try {
            const refused = await waitFor(
              child.child,
              (stdout, stderr) => (stdout + stderr).includes("Failed to start ERP Techsolutions API"),
              15_000,
              (stdout, stderr) => (stdout + stderr).includes("ERP Techsolutions API listening"),
            );
            const refusedText = refused.stdout + refused.stderr;
            assert.match(refusedText, /RUNTIME_ROLE_CAN_BYPASS_RLS/);
            const firstFailure = refusedText
              .split(/\r?\n/)
              .find((line) => line.includes("Failed to start ERP Techsolutions API"));
            assert.match(firstFailure ?? "", /RUNTIME_ROLE_CAN_BYPASS_RLS/);
            assert.doesNotMatch(
              refusedText.split("Failed to start ERP Techsolutions API")[0] ?? "",
              /Redis|job worker/i,
            );
            assertConnectionSecretsAbsent(refusedText, [connectionString]);
            assert.equal(await waitForCloseCode(child.child, 60_000), 1, `boot ${guard} precisa sair com código 1`);
          } finally {
            await child.stop();
          }
        };

        await refuseBoot("explicit");
        await refuseBoot("default");

        const clean = token("s305_boot");
        const cleanSecret = secret();
        await createLogin(admin, clean, cleanSecret);
        const cleanUrl = urlForRole(connectionString, clean, cleanSecret);
        const [port, portalPort] = await Promise.all([reserveFreePort(), reserveFreePort()]);
        const cleanEnv: NodeJS.ProcessEnv = {
          ...process.env,
          ...PROD_BASE,
          DATABASE_URL: cleanUrl,
          PORT: String(port),
          PORTAL_PORT: String(portalPort),
        };
        delete cleanEnv.DATABASE_RUNTIME_ROLE_GUARD;
        const cleanBoot = await startBackend(cleanEnv);
        try {
          const accepted = await waitFor(
            cleanBoot.child,
            (stdout, stderr) => (stdout + stderr).includes("runtime database role verified"),
            15_000,
            (stdout, stderr) => (stdout + stderr).includes("Failed to start ERP Techsolutions API"),
          );
          const acceptedText = accepted.stdout + accepted.stderr;
          assert.match(acceptedText, /"escapes":0/);
          assertConnectionSecretsAbsent(acceptedText, [cleanUrl]);
        } finally {
          await cleanBoot.stop();
          await dropRole(admin, clean);
        }
      },
    );

    await admin.$disconnect();
  },
);
