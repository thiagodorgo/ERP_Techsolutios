#!/usr/bin/env node
// CI — service containers de banco (Postgres + Redis) SEM `services:` do GitHub, para a RECUSA
// do servidor de imagens não derrubar a rodada.
//
// POR QUÊ: o job `services:` do GitHub puxa a imagem ANTES de qualquer passo e não oferece retry
// nem segunda origem. Em 08/12 medimos jobs caindo antes de qualquer teste com
// "toomanyrequests: Data limit exceeded" ao baixar postgres/redis (jobs 159567004075/#1165 e
// 159579381650/#1171). A divisão do banco em 4 fatias multiplicou os downloads de 6 para 20 por
// rodada, então a imagem passou a ser ponto único de falha.
//
// ESTRATÉGIA (mandato devci4-2412):
//   1. retry com espera CRESCENTE sobre a origem primária;
//   2. segunda origem OFICIAL da MESMA imagem, com a MESMA versão — como o digest é o próprio
//      endereço (`<ref>@sha256:<digest>`), a imagem é a mesma nos dois registros, garantido por
//      construção (digest conferido em 24/12: ECR Public == Docker Hub, ver diário);
//   3. se as duas origens falharem, o passo FALHA com `CI-IMAGE-RECUSA` — nunca passa verde sem
//      ter testado (o passo roda ANTES das migrações/testes);
//   4. o healthcheck (pg_isready / redis-cli ping) garante banco real antes de os testes rodarem.
//
// SEM segredo novo, sem serviço pago, sem conta nova: dois registros públicos oficiais.
//
// Modos:
//   node scripts/ci-db-containers.mjs start   (pull + subir + esperar healthy; default)
//   node scripts/ci-db-containers.mjs stop    (docker rm -f dos dois; passo de limpeza `if: always()`)
//   node scripts/ci-db-containers.mjs pull     (só pull, sem subir — usado no caso-forçado de prova)
//
// Overrides de origem (para o caso forçado de recusa da 1ª origem, removido no fim):
//   CI_IMG_POSTGRES_PRIMARY / CI_IMG_POSTGRES_FALLBACK
//   CI_IMG_REDIS_PRIMARY    / CI_IMG_REDIS_FALLBACK

import { spawnSync } from "node:child_process";
import path from "node:path";

// `CI_DOCKER_BIN` existe SÓ para a prova local/forçada com um docker falso; no CI usa o `docker` real.
const DK = process.env.CI_DOCKER_BIN || "docker";

const IMAGES = {
  postgres: {
    localTag: "ci-erp/postgres:16",
    digest: "sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084",
    primaryDefault: "public.ecr.aws/docker/library/postgres:16",
    fallbackDefault: "docker.io/library/postgres:16",
    container: "ci-erp-postgres",
    env: [
      "--env", "POSTGRES_DB=erp_techsolutions",
      "--env", "POSTGRES_USER=postgres",
      "--env", "POSTGRES_PASSWORD=postgres",
    ],
    port: "127.0.0.1:5432:5432",
    health: {
      label: "pg_isready",
      cmd: ["exec", "ci-erp-postgres", "pg_isready", "-U", "postgres", "-d", "erp_techsolutions"],
    },
  },
  redis: {
    localTag: "ci-erp/redis:7",
    digest: "sha256:19f8c410eb398a34e767a57c9fd37cb9fb6e8c7b34439db8e8b856d861c10669",
    primaryDefault: "public.ecr.aws/docker/library/redis:7",
    fallbackDefault: "docker.io/library/redis:7",
    container: "ci-erp-redis",
    env: [],
    port: "127.0.0.1:6379:6379",
    health: {
      label: "redis-cli ping",
      cmd: ["exec", "ci-erp-redis", "redis-cli", "ping"],
    },
  },
};

const envOverride = (base, key) => (process.env[key] && process.env[key].trim()) || base;

function imageSpec(name) {
  const img = IMAGES[name];
  const prefix = name.toUpperCase();
  return {
    ...img,
    primary: envOverride(img.primaryDefault, `CI_IMG_${prefix}_PRIMARY`),
    fallback: envOverride(img.fallbackDefault, `CI_IMG_${prefix}_FALLBACK`),
  };
}

/** Espera `ms` milissegundos de forma síncrona (script de setup do CI, sem trabalho concorrente). */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Roda `docker ...` e devolve stdout. Lança com a saída de stderr no erro. */
function docker(args, { okStatus = [0] } = {}) {
  const res = spawnSync(DK, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`.trim();
  const ok = okStatus.includes(res.status);
  if (ok) return { ok, stdout: (res.stdout ?? "").trim(), status: res.status, captured: out };
  return { ok, stdout: (res.stdout ?? "").trim(), status: res.status, captured: out };
}

/**
 * Puxa uma imagem com retry de espera crescente sobre uma lista de origens, POR DIGEST.
 * Devolve { source, ref, digest } ou lança `CI-IMAGE-RECUSA`. `run` é o executor docker
 * (injetável para a prova local/forçada com um docker falso).
 */
export function pullWithFallback(spec, { attempts = 3, baseSleepMs = 5000, log = console.log, sleepFn = sleep, run = docker } = {}) {
  const refs = [spec.primary, spec.fallback].map((s) => `${s}@${spec.digest}`);
  let lastReason = "";
  for (let r = 0; r < refs.length; r++) {
    const source = r === 0 ? spec.primary : spec.fallback;
    log(`[ci-db-containers] origem ${r + 1} (${source}) — imagem ${spec.localTag} por digest ${spec.digest.slice(0, 19)}…`);
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const res = run(["pull", refs[r]]);
      if (res.ok) {
        log(`[ci-db-containers] origem ${r + 1} OK (tentativa ${attempt}) — ${refs[r]}`);
        return { source, ref: refs[r], digest: spec.digest };
      }
      lastReason = res.captured || `docker pull exit ${res.status}`;
      log(`[ci-db-containers] origem ${r + 1} tentativa ${attempt}/${attempts} falhou: ${lastReason.slice(0, 300)}`);
      if (attempt < attempts) log(`[ci-db-containers]   aguardando ${Math.round((baseSleepMs * attempt) / 1000)}s antes de tentar de novo`);
      if (attempt < attempts) sleepFn(baseSleepMs * attempt);
    }
    log(`[ci-db-containers] origem ${r + 1} esgotada (${attempts} tentativas) — passando para a origem ${r + 2}.`);
  }
  throw new Error(
    `CI-IMAGE-RECUSA: não consegui baixar ${spec.localTag} de NENHUMA origem oficial após ${refs.length * attempts} tentativas. Última falha: ${lastReason.slice(0, 500)}`,
  );
}

/** Marca a imagem recém-puxada com o tag local canônico e confere o digest de fato carregado. */
export function tagAndVerify(spec, pulledRef, run = docker) {
  run(["tag", pulledRef, spec.localTag]);
  // `docker pull @sha256` JÁ garante por construção que o conteúdo bate com o digest pedido
  // (o pull falha se o manifest não corresponder). Conferimos o RepoDigests da referência puxada
  // para deixar a prova explícita no log.
  const inspect = run(["image", "inspect", "--format", "{{index .RepoDigests 0}}", pulledRef]);
  const digestSeen = inspect.stdout;
  if (!digestSeen.includes(spec.digest)) {
    throw new Error(`CI-IMAGE-RECUSA: digest carregado (${digestSeen}) diverge do esperado ${spec.digest}`);
  }
  return digestSeen;
}

function waitHealthy(spec, { deadlineMs = 180000, intervalMs = 3000, log = console.log, sleepFn = sleep } = {}) {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    const res = docker(spec.health.cmd);
    if (res.ok) return log(`[ci-db-containers] ${spec.container} healthy (${spec.health.label}) em ${Math.round((Date.now() - start) / 1000)}s`);
    sleepFn(intervalMs);
  }
  const logs = docker(["logs", "--tail", "40", spec.container]).captured;
  throw new Error(`CI-IMAGE-RECUSA: ${spec.container} não ficou saudável em ${Math.round(deadlineMs / 1000)}s. logs:\n${logs.slice(0, 1200)}`);
}

function startContainers(log = console.log) {
  for (const name of ["postgres", "redis"]) {
    const spec = imageSpec(name);
    const pulled = pullWithFallback(spec, { log });
    const digestSeen = tagAndVerify(spec, pulled.ref);
    log(`[ci-db-containers] ${name}: orig="${pulled.source}" digest="${digestSeen}"`);
    docker(["rm", "-f", spec.container], { okStatus: [0, 1] }); // idempotente
    const run = docker([
      "run", "-d",
      "--name", spec.container,
      ...spec.env,
      "-p", spec.port,
      spec.localTag,
    ]);
    if (!run.ok) throw new Error(`CI-IMAGE-RECUSA: docker run ${spec.container} falhou: ${run.captured.slice(0, 500)}`);
    log(`[ci-db-containers] ${name} container ${spec.container} iniciado`);
  }
  // Só depois dos dois de pé: healthcheck.
  for (const name of ["postgres", "redis"]) waitHealthy(imageSpec(name));
  log("[ci-db-containers] postgres + redis saudáveis");
}

function stopContainers(log = console.log) {
  for (const name of ["postgres", "redis"]) {
    const spec = IMAGES[name];
    const res = docker(["rm", "-f", spec.container], { okStatus: [0, 1] });
    log(`[ci-db-containers] stop ${spec.container} (exit ${res.status})`);
  }
}

function pullOnly(log = console.log) {
  for (const name of ["postgres", "redis"]) {
    const spec = imageSpec(name);
    const pulled = pullWithFallback(spec, { log });
    const digestSeen = tagAndVerify(spec, pulled.ref);
    log(`[ci-db-containers] ${name}: orig="${pulled.source}" digest="${digestSeen}"`);
  }
}

const mainScript = process.argv[1] ? path.basename(process.argv[1]) : "";
const isDirectRun = mainScript === "ci-db-containers.mjs";

if (isDirectRun) {
  const mode = process.argv[2] ?? "start";
  try {
    if (mode === "start") startContainers();
    else if (mode === "stop") stopContainers();
    else if (mode === "pull") pullOnly();
    else throw new Error(`modo desconhecido: ${mode} (use start|stop|pull)`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}