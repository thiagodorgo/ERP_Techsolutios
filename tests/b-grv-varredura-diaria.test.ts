import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  CHARGING_ACCRUAL_RESUME_MS,
  CHARGING_ACCRUAL_SCAN_INTERVAL_MS,
  orderByOldestProgress,
  runAccrualRounds,
} from "../src/modules/charging/charge.accrual.service.js";
import { createChargingAccrueDailyJobHandler } from "../src/modules/charging/charge.jobs.js";
import { PrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { InMemoryChargeRepository, type CheckpointRunInput } from "../src/modules/charging/charge.repository.js";
import { ChargeService, type TenantAccrualSliceOptions } from "../src/modules/charging/charge.service.js";
import type { AccrueProcessResult } from "../src/modules/charging/charge.types.js";

// B-GRV-VARREDURA-DIARIA-500 (F1) — a volta de diárias em fatias: tempo, rodízio, retomada e falha. Relógio falso; a
// leitura dos candidatos é injetada (a memória devolve lista vazia) e a visita é registrada em vez de cobrar. O dinheiro
// (uma linha por dia e por processo) é provado no PostgreSQL, em b-grv-varredura-diaria-db.test.ts.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MINUTE_MS = 60_000;

class PagedRepository extends InMemoryChargeRepository {
  // Banco fora do ar: toda chamada de repositório falha.
  dead = false;
  checkpoints: CheckpointRunInput[] = [];
  onCheckpoint: ((input: CheckpointRunInput) => boolean | undefined) | undefined;

  constructor(private readonly ids: readonly string[]) {
    super({} as never);
  }

  override async listAccrualCandidates(_tenantId?: string, limit = 0, afterId?: string): Promise<readonly string[]> {
    if (this.dead) throw new Error("banco fora do ar");
    return this.ids.filter((id) => afterId === undefined || id > afterId).slice(0, limit);
  }

  override async countAccrualCandidatesAfter(_tenantId?: string, afterId?: string): Promise<number> {
    if (this.dead) throw new Error("banco fora do ar");
    return this.ids.filter((id) => afterId === undefined || id > afterId).length;
  }

  override async checkpointRun(input: CheckpointRunInput): Promise<boolean> {
    if (this.dead) throw new Error("banco fora do ar");
    this.checkpoints.push(input);
    const forced = this.onCheckpoint?.(input);
    return forced ?? super.checkpointRun(input);
  }

  expireLeases(): void {
    const runs = (this as unknown as { runs: Array<Record<string, unknown>> }).runs;
    for (let index = 0; index < runs.length; index += 1) runs[index] = { ...runs[index], leaseUntil: 0 };
  }
}

class VisitingService extends ChargeService {
  readonly visits: Array<{ processId: string; at: number }> = [];
  constructor(
    repository: PagedRepository,
    private readonly visit: (processId: string, order: number) => AccrueProcessResult | void = () => undefined,
  ) {
    super(repository, async () => undefined);
  }

  override async accrueProcess(_tenantId: string, processId: string, now: Date): Promise<AccrueProcessResult> {
    this.visits.push({ processId, at: now.getTime() });
    return this.visit(processId, this.visits.length) ?? { examined: true, accrued: 1, errors: 0 };
  }
}

function sortedIds(count: number): string[] {
  return Array.from({ length: count }, () => randomUUID()).sort();
}

function sliceOptions(clock: () => number, overrides: Partial<TenantAccrualSliceOptions> = {}): TenantAccrualSliceOptions {
  return { clock, maxProcesses: Number.POSITIVE_INFINITY, maxMs: Number.POSITIVE_INFINITY, minIntervalMs: 0, ...overrides };
}

async function scheduledDelay(scan: () => Promise<{ accrued: number; unfinished: number }>): Promise<number | undefined> {
  const delays: Array<number | undefined> = [];
  const queue = { enqueue: async (_name: string, _payload: unknown, options?: { delayMs?: number }) => void delays.push(options?.delayMs) };
  await createChargingAccrueDailyJobHandler(scan, () => queue as never)({}, {} as never).catch(() => undefined);
  assert.equal(delays.length, 1, "a tarefa se reagenda uma vez");
  return delays[0];
}

test("varredura: tempo esgotado grava parcial e o que falta", async () => {
  // 60 processos cabem numa página só: parar no 20º, no meio da ÚLTIMA página, não pode virar volta completa.
  const tenantId = randomUUID();
  const ids = sortedIds(60);
  const repository = new PagedRepository(ids);
  let time = 1_000_000;
  const service = new VisitingService(repository, () => void (time += 1_000));
  const clock = () => time;

  const first = await service.accrueTenantSlice(tenantId, sliceOptions(clock, { maxMs: 20_000 }));
  assert.equal(first.outcome, "partial");
  assert.equal(first.remaining, 40);
  assert.equal(service.visits.length, 20);
  const [stopped] = repository.getRunsForTests();
  assert.equal(stopped.status, "partial");
  assert.equal(stopped.remainingCount, 40);
  assert.equal(stopped.processedCount, 20);
  assert.equal(stopped.finishedAt, undefined);

  // A fatia seguinte da MESMA organização, logo em seguida, não encontra a própria reserva: continua do 21º.
  const second = await service.accrueTenantSlice(tenantId, sliceOptions(clock));
  assert.equal(second.outcome, "completed");
  assert.equal(second.runId, first.runId, "é a mesma volta");
  assert.deepEqual(service.visits.map((visit) => visit.processId), ids, "todos, uma vez cada, na ordem do id");
  const [done] = repository.getRunsForTests();
  assert.equal(done.status, "completed");
  assert.equal(done.processedCount, 60);
  assert.equal(done.remainingCount, 0);
  assert.equal(done.sliceCount, 2);

  // A hora é lida a cada processo, não uma vez por passada.
  assert.equal(new Set(service.visits.map((visit) => visit.at)).size, 60);

  // Tempo da PASSADA: a organização precisa de 10 fatias de 10 min e só cabem 5 em 45 min.
  let slices = 0;
  let now = 0;
  const pass = await runAccrualRounds({
    tenantIds: [tenantId],
    clock: () => now,
    budgetMs: 45 * MINUTE_MS,
    slice: async () => {
      slices += 1;
      now += 10 * MINUTE_MS;
      return { outcome: slices === 10 ? "completed" : "partial", accrued: 1 };
    },
  });
  assert.deepEqual(pass, { accrued: 5, unfinished: 1 });

  assert.equal(CHARGING_ACCRUAL_RESUME_MS, MINUTE_MS);
  assert.equal(CHARGING_ACCRUAL_SCAN_INTERVAL_MS, 60 * MINUTE_MS);
  assert.equal(await scheduledDelay(async () => pass), MINUTE_MS, "sobrou processo: 1 minuto");
  assert.equal(await scheduledDelay(async () => ({ accrued: 9, unfinished: 0 })), 60 * MINUTE_MS, "tudo pronto: 1 hora");
  assert.equal(await scheduledDelay(async () => Promise.reject(new Error("passada falhou"))), 60 * MINUTE_MS, "passada que lança: 1 hora");
});

test("varredura: rodizio atende a organizacao pequena primeiro", async () => {
  const order: string[] = [];
  const pending: Record<string, number> = { A: 3, C: 1 };
  const pass = await runAccrualRounds({
    tenantIds: ["A", "B", "C"],
    clock: () => 0,
    budgetMs: 1,
    slice: async (tenantId) => {
      order.push(tenantId);
      if (tenantId === "B") throw new Error("falha injetada");
      pending[tenantId] -= 1;
      return { outcome: pending[tenantId] > 0 ? "partial" : "completed", accrued: 1 };
    },
  });
  assert.deepEqual(order, ["A", "B", "C", "A", "A"]);
  assert.deepEqual(pass, { accrued: 4, unfinished: 0 });
});

test("varredura: ocupada, recente e perdida não fazem a passada voltar em 1 minuto", async () => {
  for (const outcome of ["busy", "not_due", "lost"] as const) {
    assert.deepEqual(await runAccrualRounds({ tenantIds: ["A"], clock: () => 0, budgetMs: 1, slice: async () => ({ outcome, accrued: 0 }) }), { accrued: 0, unfinished: 0 }, outcome);
  }
});

test("varredura: a organização que não chegou a ser atendida conta como inacabada", async () => {
  let now = 0;
  const slice = async () => {
    now += 2;
    return { outcome: "completed" as const, accrued: 1 };
  };
  assert.deepEqual(await runAccrualRounds({ tenantIds: ["A", "B"], clock: () => now, budgetMs: 1, slice }), { accrued: 1, unfinished: 1 });
});

test("varredura: começa por quem está há mais tempo sem avançar; leitura que falha não tira ninguém da fila", async () => {
  const progress: Record<string, Date | undefined> = { recente: new Date(3_000), nunca: undefined, antiga: new Date(1_000) };
  const order = await orderByOldestProgress(["recente", "ilegivel", "antiga", "nunca"], async (tenantId) => {
    if (tenantId === "ilegivel") throw new Error("falha injetada");
    return progress[tenantId];
  });
  assert.deepEqual(order, ["ilegivel", "nunca", "antiga", "recente"]);
});

test("varredura: múltiplo exato da página visita todos e termina", async () => {
  for (const [count, maxProcesses] of [[400, Number.POSITIVE_INFINITY], [200, 200]] as const) {
    const repository = new PagedRepository(sortedIds(count));
    const service = new VisitingService(repository);
    const slice = await service.accrueTenantSlice(randomUUID(), sliceOptions(() => 0, { maxProcesses }));
    assert.equal(slice.outcome, "completed", `${count} processos`);
    assert.equal(service.visits.length, count);
  }
});

test("varredura: queda no meio retoma do último ponto gravado", async () => {
  const tenantId = randomUUID();
  const ids = sortedIds(300);
  const repository = new PagedRepository(ids);
  const falling = new VisitingService(repository, (_processId, order) => {
    if (order === 130) repository.dead = true;
  });
  await assert.rejects(falling.accrueTenantSlice(tenantId, sliceOptions(() => 0)), /banco fora do ar/);
  const [crashed] = repository.getRunsForTests();
  assert.equal(crashed.status, "running", "sem banco, a volta não se declara completa");
  assert.equal(crashed.processedCount, 125);

  repository.dead = false;
  const next = new VisitingService(repository);
  assert.equal((await next.accrueTenantSlice(tenantId, sliceOptions(() => 0))).outcome, "busy", "a reserva da passada caída ainda vale");
  repository.expireLeases();
  const resumed = await next.accrueTenantSlice(tenantId, sliceOptions(() => 0));
  assert.equal(resumed.outcome, "completed");
  assert.deepEqual(next.visits.map((visit) => visit.processId), ids.slice(125), "começa no 126º e vai até o fim");
  assert.equal(repository.getRunsForTests()[0].processedCount, 300);
});

test("varredura: falha fora de um processo solta a reserva no último ponto gravado", async () => {
  const tenantId = randomUUID();
  const ids = sortedIds(60);
  const repository = new PagedRepository(ids);
  // O 2º ponto (50º processo) falha uma vez; o banco volta em seguida.
  let failures = 0;
  repository.onCheckpoint = (input) => {
    if (input.processedCount === 50 && failures === 0) {
      failures += 1;
      throw new Error("falha passageira");
    }
    return undefined;
  };
  const service = new VisitingService(repository);
  await assert.rejects(service.accrueTenantSlice(tenantId, sliceOptions(() => 0)), /falha passageira/);
  const [run] = repository.getRunsForTests();
  assert.equal(run.status, "partial");
  assert.equal(run.processedCount, 25, "o trecho incerto é revisitado");
  const next = new VisitingService(repository);
  assert.equal((await next.accrueTenantSlice(tenantId, sliceOptions(() => 0))).outcome, "completed", "a reserva foi solta");
  assert.deepEqual(next.visits.map((visit) => visit.processId), ids.slice(25));
});

test("varredura: quem perdeu a reserva para na hora", async () => {
  const repository = new PagedRepository(sortedIds(120));
  repository.onCheckpoint = (input) => (input.processedCount >= 50 ? false : undefined);
  const service = new VisitingService(repository);
  const slice = await service.accrueTenantSlice(randomUUID(), sliceOptions(() => 0));
  assert.equal(slice.outcome, "lost");
  assert.equal(service.visits.length, 50);
  assert.equal(repository.checkpoints.length, 2, "depois de perder, não tenta gravar de novo");
});

test("varredura: tomada que não atinge linha não assume a volta (ponto atrasado gravou antes)", async () => {
  // Executor falso: toda leitura mostra a volta aberta com reserva vencida, mas a escrita condicional não atinge linha,
  // porque o ponto atrasado renovou a reserva entre uma e outra. A corrida real está em b-grv-varredura-diaria-db.test.ts.
  const writes: string[] = [];
  const client = {
    $executeRaw: async (sql: TemplateStringsArray) => {
      writes.push(sql.join("?"));
      return 0;
    },
    $queryRaw: async (sql: TemplateStringsArray) => {
      const text = sql.join("?");
      if (/^\s*(UPDATE|INSERT)/.test(text)) {
        writes.push(text);
        return [];
      }
      return [{ id: randomUUID(), cursor_process_id: null, processed_count: 25, accrued_count: 25, error_count: 0, lease_live: false }];
    },
  };
  const claim = await new PrismaChargeRepository(client as never).claimRun({ tenantId: randomUUID(), runDate: "2026-12-22", token: randomUUID(), leaseMs: 1, minIntervalMs: 0 });
  assert.deepEqual(claim, { kind: "busy" });
  assert.ok(!writes.some((text) => /INSERT/.test(text)), "e não abre outra volta por cima");
});

test("varredura: processo que falha nao para a volta", async () => {
  const tenantId = randomUUID();
  const ids = sortedIds(5);
  const repository = new PagedRepository(ids);
  let failing = true;
  const service = new VisitingService(repository, (processId) => {
    if (failing && processId === ids[2]) throw new Error("falha injetada");
  });
  const first = await service.accrueTenantSlice(tenantId, sliceOptions(() => 0));
  assert.deepEqual({ outcome: first.outcome, accrued: first.accrued, errors: first.errors }, { outcome: "completed", accrued: 4, errors: 1 });
  assert.equal(repository.getRunsForTests()[0].errorCount, 1);

  failing = false;
  const second = await service.accrueTenantSlice(tenantId, sliceOptions(() => 0));
  assert.notEqual(second.runId, first.runId, "volta nova");
  assert.deepEqual({ accrued: second.accrued, errors: second.errors }, { accrued: 5, errors: 0 }, "o que falhou é tentado de novo");

  // O log sai pelo pino direto no stdout: medido num processo à parte. 100 falhas ⇒ 20 linhas e um resumo por motivo.
  const failingIds = sortedIds(100);
  const child = `
    const { InMemoryChargeRepository } = await import("./src/modules/charging/charge.repository.ts");
    const { ChargeService } = await import("./src/modules/charging/charge.service.ts");
    const ids = ${JSON.stringify(failingIds)};
    const repository = new InMemoryChargeRepository({});
    repository.listAccrualCandidates = async (_tenant, limit, after) => ids.filter((id) => !after || id > after).slice(0, limit);
    const service = new ChargeService(repository, async () => undefined);
    service.accrueProcess = async () => { throw new RangeError("mensagem com dado que não pode ir ao log"); };
    const result = await service.accrueTenantSlice("${tenantId}", { clock: Date.now, maxProcesses: Infinity, maxMs: Infinity, minIntervalMs: 0 });
    if (result.errors !== 100 || result.outcome !== "completed") process.exit(9);
  `;
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", child], {
    cwd: ROOT,
    env: { ...process.env, LOG_LEVEL: "warn", CORE_SAAS_PERSISTENCE: "memory" },
    encoding: "utf8",
  });
  const lines = output.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Record<string, unknown>);
  const failures = lines.filter((line) => String(line.msg).includes("processo falhou; a volta segue"));
  assert.equal(failures.length, 20, "limite de linhas por volta");
  assert.deepEqual(failures.map((line) => line.processId), failingIds.slice(0, 20));
  assert.ok(failures.every((line) => line.err === "RangeError" && line.tenantId === tenantId), "motivo sem a mensagem do erro");
  const [summary] = lines.filter((line) => String(line.msg).includes("resumo por motivo"));
  assert.deepEqual(summary?.reasons, { RangeError: 100 });
  assert.ok(!output.includes("dado que não pode ir ao log"));
});
