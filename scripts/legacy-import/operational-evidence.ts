import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import diagnostics from "node:diagnostics_channel";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../../src/database/pg-connection.js";
import { setTenantRlsContext } from "../../src/database/rls.js";
import {
  OperationalEvidenceError, recordMeasuredRestore, recordRehearsal,
  type DatabaseCounts, type EvidenceClock, type EvidenceCommand, type RehearsalContext,
} from "../../src/modules/legacy-import/operational-evidence.js";

/** Bancos descartáveis de nome fixo. A origem nunca pode ser um deles. */
const DISPOSABLE = { restore: "erp_restore_drill", return_pre: "erp_return_pre_drill", return_post: "erp_return_post_drill" } as const;
export type DisposableUse = keyof typeof DISPOSABLE;
const MAX_OUTPUT_BYTES = 1024 * 1024;

export const systemClock: EvidenceClock = {
  startedAt: () => new Date(),
  elapsed: () => Math.floor(performance.now()),
};

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };
const exists = (path: string) => lstat(path).then(() => true, () => false);

/** O recibo é privado: o destino é um arquivo novo, fora de qualquer repositório, já resolvidos os atalhos de pasta. */
export async function resolveReceiptDestination(path: string): Promise<string> {
  const requested = resolve(path);
  const folder = await realpath(dirname(requested)).catch(() => refuse("evidence_destination_invalid"));
  for (let current = folder; ; current = dirname(current)) {
    if (await exists(join(current, ".git"))) refuse("evidence_destination_inside_repository");
    if (dirname(current) === current) break;
  }
  const destination = join(folder, basename(requested));
  if (await exists(destination)) refuse("evidence_destination_exists");
  return destination;
}

export async function writeReceipt(destination: string, receipt: unknown): Promise<void> {
  await writeFile(destination, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 })
    .catch(() => refuse("evidence_destination_exists"));
}

/** Só banco desta máquina. Parâmetro extra na URL poderia trocar o servidor, então é recusado. */
export function readLocalDatabase(value: string | undefined, use: "source" | DisposableUse): URL {
  let url: URL;
  try {
    url = new URL(value ?? "");
  } catch {
    return refuse("evidence_database_invalid");
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const name = decodeURIComponent(url.pathname).slice(1);
  const expected = use === "source" ? !!name && !(Object.values(DISPOSABLE) as string[]).includes(name) : name === DISPOSABLE[use];
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !local || !expected ||
      [...url.searchParams.keys()].some((key) => key !== "schema")) return refuse("evidence_database_not_disposable");
  return url;
}

export async function readOnly<T>(
  url: URL, work: (tx: Prisma.TransactionClient) => Promise<T>, options?: Parameters<ReturnType<typeof createPrismaClient>["$transaction"]>[1],
): Promise<T> {
  const client = createPrismaClient(url.href);
  try {
    return await client.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return work(tx);
    }, options);
  } finally {
    await client.$disconnect();
  }
}

/** Leitura de uma organização só: um retrato único do banco, sem poder gravar, com a organização fixada antes da primeira consulta. */
export function readOnlyTenant<T>(url: URL, tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return readOnly(url, async (tx) => {
    await setTenantRlsContext(tx, tenantId);
    return work(tx);
  }, { isolationLevel: "RepeatableRead", timeout: 10 * 60_000 });
}

// Acesso só do ensaio, em banco local descartável: autorização do orquestrador 30/12 15:53.
export const countTables = (url: URL) => readOnly(url, async (tx) => {
  const [row] = await tx.$queryRaw<[{ tables: number }]>`SELECT count(*)::int AS tables FROM pg_tables WHERE schemaname = 'public'`;
  return row.tables;
});

/** As mesmas quatro contagens do scripts/restore-drill.sh. */
const countDatabase = (url: URL): Promise<DatabaseCounts> => readOnly(url, async (tx) => {
  const [row] = await tx.$queryRaw<[DatabaseCounts]>`
    SELECT (SELECT count(*) FROM tenants)::int AS tenants, (SELECT count(*) FROM users)::int AS users,
           (SELECT count(*) FROM pg_policies WHERE schemaname = 'public')::int AS rls_policies,
           (SELECT count(*) FROM pg_tables WHERE schemaname = 'public')::int AS tables`;
  return row;
});

export async function measureFile(path: string) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += (chunk as Buffer).length;
    hash.update(chunk as Buffer);
  }
  return { bytes, sha256: hash.digest("hex") };
}

/** Entrega o arquivo pela entrada do restaurador e devolve o hash do que entregou. A senha não vai na linha de comando. */
export async function feedFile(path: string, command: EvidenceCommand, env: NodeJS.ProcessEnv): Promise<string> {
  const hash = createHash("sha256");
  const child = spawn(command[0], command.slice(1), { env, shell: false, stdio: ["pipe", "ignore", "ignore"] });
  const finished = new Promise<void>((done, fail) => {
    child.once("error", fail);
    child.once("close", (code) => (code === 0 ? done() : fail(new Error("restore_failed"))));
  });
  const digest = new Transform({ transform(chunk, _encoding, next) { hash.update(chunk); next(null, chunk); } });
  await Promise.all([finished, pipeline(createReadStream(path), digest, child.stdin)]).catch(() => refuse("evidence_restore_failed"));
  return hash.digest("hex");
}

/** Sem herdar PG*: um PGHOSTADDR ou PGSERVICE do ambiente trocaria o servidor conferido. */
const postgresEnv = (url: URL): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("PG"))),
  PGHOST: url.hostname.replace(/^\[|\]$/g, ""), PGPORT: url.port || "5432", PGDATABASE: decodeURIComponent(url.pathname).slice(1),
  PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
});

function restoreInto(url: URL, path: string): Promise<string> {
  return feedFile(path, ["pg_restore", "--exit-on-error", "--dbname", DISPOSABLE.restore], postgresEnv(url));
}

/** Copia um banco inteiro para outro, sem arquivo no disco. Falha de qualquer lado recusa a cópia.
 * O chamador só entrega endereços conferidos por `readLocalDatabase`: autorização do orquestrador 30/12 15:53. */
export async function copyDatabase(source: URL, target: URL, commands: { readonly dump: EvidenceCommand; readonly restore: EvidenceCommand } = {
  dump: ["pg_dump", "--format=custom"], restore: ["pg_restore", "--exit-on-error", "--dbname", decodeURIComponent(target.pathname).slice(1)],
}): Promise<void> {
  const start = (command: EvidenceCommand, url: URL, stdio: ("pipe" | "ignore")[]) => {
    const child = spawn(command[0], command.slice(1), { env: postgresEnv(url), shell: false, stdio });
    const finished = new Promise<void>((done, fail) => {
      child.once("error", fail);
      child.once("close", (code) => (code === 0 ? done() : fail(new Error("copy_failed"))));
    });
    return { child, finished };
  };
  const dump = start(commands.dump, source, ["ignore", "pipe", "ignore"]);
  const restore = start(commands.restore, target, ["pipe", "ignore", "ignore"]);
  await Promise.all([dump.finished, restore.finished, pipeline(dump.child.stdout!, restore.child.stdin!)])
    .catch(() => { dump.child.kill(); restore.child.kill(); return refuse("evidence_copy_failed"); });
}

/** Executa um passo do ensaio. O passo recebe o contexto em ERP_REHEARSAL_CONTEXT e responde na última linha da saída. */
export async function runStep(command: EvidenceCommand, context: RehearsalContext): Promise<unknown> {
  const child = spawn(command[0], command.slice(1), {
    env: { ...process.env, ERP_REHEARSAL_CONTEXT: JSON.stringify(context) }, shell: false, stdio: ["ignore", "pipe", "ignore"],
  });
  let output = Buffer.alloc(0);
  child.stdout.on("data", (chunk: Buffer) => { output = Buffer.concat([output, chunk]).subarray(-MAX_OUTPUT_BYTES); });
  await new Promise<void>((done, fail) => {
    child.once("error", fail);
    child.once("close", (code) => (code === 0 ? done() : fail(new Error("step_failed"))));
  });
  return JSON.parse(output.toString("utf8").trimEnd().split("\n").at(-1) ?? "");
}

/** Conta as chamadas de rede que o processo faz além do banco. */
export async function countOutboundCalls<T>(work: () => Promise<T>): Promise<{ readonly value: T; readonly calls: number }> {
  let calls = 0;
  const count = () => { calls++; };
  const channels = ["http.client.request.start", "undici:request:create"];
  for (const channel of channels) diagnostics.subscribe(channel, count);
  try {
    const value = await work();
    return { value, calls };
  } finally {
    for (const channel of channels) diagnostics.unsubscribe(channel, count);
  }
}

/** Linhas que esta transação inseriu, alterou ou apagou, pela contagem do próprio PostgreSQL. Travar linha não conta. */
export async function countDatabaseWrites(tx: Prisma.TransactionClient): Promise<number> {
  const [row] = await tx.$queryRaw<[{ writes: number }]>`
    SELECT coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::int AS writes FROM pg_stat_xact_all_tables`;
  return row.writes;
}

export async function readPrivateJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return refuse("evidence_request_unreadable");
  }
}

/** Mede, sela e só então grava. O destino é conferido antes, para não perder um ensaio longo no fim. */
export async function recordEvidence(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const [name, requestPath, receiptPath, technicalPath] = args;
  const acceptance = name === "acceptance_rehearsal";
  if (!["technical_rehearsal", "acceptance_rehearsal", "measured_restore"].includes(name ?? "") ||
      args.length !== (acceptance ? 4 : 3) || args.some((arg) => arg.startsWith("-"))) refuse("evidence_usage");
  if (env.NODE_ENV === "production") refuse("evidence_production_forbidden");
  const destination = await resolveReceiptDestination(receiptPath!);
  const request = await readPrivateJson(requestPath!);
  let receipt: { readonly integrity_sha256: string };
  if (name === "measured_restore") {
    const source = readLocalDatabase(env.ERP_EVIDENCE_SOURCE_URL, "source");
    const target = readLocalDatabase(env.ERP_EVIDENCE_RESTORE_URL, "restore");
    receipt = await recordMeasuredRestore(request, {
      clock: systemClock, measureBackup: measureFile, countSource: () => countDatabase(source),
      countRestoreTables: () => countTables(target), restore: (path) => restoreInto(target, path), countRestored: () => countDatabase(target),
    });
  } else {
    // As fases herdam o ambiente; um banco remoto configurado recusa o ensaio antes da primeira.
    if (env.DATABASE_URL) readLocalDatabase(env.DATABASE_URL, "source");
    receipt = await recordRehearsal(acceptance ? "acceptance" : "technical", request,
      acceptance ? await readPrivateJson(technicalPath!) : undefined, { clock: systemClock, run: runStep });
  }
  await writeReceipt(destination, receipt);
  return { status: "recorded", evidence: name, integrity_sha256: receipt.integrity_sha256 };
}
