// B-TRC-01 · o smoke vertical do Traccar em DEV (plano v2.1 §8.1). ZERO dependência nova. Um comando finito:
//
//   node scripts/traccar-dev-demo.mjs              # roda, confere e derruba tudo
//   node scripts/traccar-dev-demo.mjs --keep       # deixa o projeto de pé no fim (derrube com o comando impresso)
//   TRC_DEMO_PASSWORD=… node scripts/traccar-dev-demo.mjs --keep --with-web
//                                                  # opcional: sobe o `web` em 127.0.0.1:18080 e cria o login do
//                                                  # operador de despacho com a senha que o DONO passa (nunca impressa)
//
// Passos, nesta ordem (saída: só nome de passo e estado — nunca segredo, token, id de organização ou coordenada):
//   1. terreno: Docker responde; a sub-rede da `traccar_private` não colide; ≥ 10 GB livres (senão pede DEEP_CLEAN);
//   2. segredo de forward da rodada (`randomBytes(32)`), só no ambiente do processo filho do `docker compose`;
//   3. sobe, sob o projeto FIXO `erp-trc01-demo`, `docker-compose.prod.yml` + `docker-compose.traccar.yml`, só
//      `postgres redis migrate api traccar`, com `--build --wait`;
//   4. semeia: RBAC pelo provisionamento oficial (`scripts/provision-rbac.ts`, no contêiner de build, como o migrador);
//      organização com `field_operations`, `vehicles` e `telemetry`, técnico e operador de despacho pelo agregado
//      core-saas DENTRO da `api`, mais a assinatura com o adicional de rastreamento (o carro só aparece contratado);
//      viatura, OS, despacho (inserido numa transação e ACEITO noutra) e o vínculo `trcdemo01 → viatura` na instância
//      `erp-dev`, por SQL como `postgres`;
//   5. abre o SSE `/api/v1/operations/field-events/stream` com um token `field_dispatcher` de SESSÃO VIVA, vindo de
//      login REAL na API (E2.2 — o portão exige `sid`);
//   6. manda uma posição OsmAnd pelo `traccar-sim` (rede `traccar_devices`; retenta só erro de conexão);
//   7. espera, até 60 s, a camada de CARROS (`/api/v1/operations/vehicle-positions`) devolver a viatura do `trcdemo01`
//      na coordenada (1e-6) e na hora enviadas, com o técnico do atendimento no nome; e confere que a camada de TÉCNICOS
//      (`/field-locations/latest` e `/history`), que é só do celular, não devolve o ponto do rastreador;
//   8. confere que o SSE recebeu `field_location.updated` sem nenhuma chave de coordenada (o aviso de origem `traccar` só
//      sai com a camada de carros liberada, `ERP_VEHICLE_TRACKING_ENABLED`, ligada SÓ no overlay de validação local);
//   9. confere por SQL: 1 recibo, 1 localização `traccar`, 0 quarentena;
//  10. reenvia o MESMO ponto, espera 10 s, e confere: ainda 1 recibo e 1 localização;
//  11. derruba tudo com `down -v --remove-orphans` (com os perfis), SEMPRE, inclusive em falha — salvo `--keep`;
//  12. mede, dentro dos contêineres, onde a web/REST do Traccar e a ingestão escutam (só endereço:porta).
// Nenhuma porta 3200, 5055 ou 8082 aparece no host; nunca os servidores públicos de demonstração do Traccar.
//
// B-TRC-02 (plano v2 §5.1, §5.5; emenda v2.1) — passos 13-19, com o event.forward ligado no overlay (status de dev):
//  13. o 1º fix gerou 1 device_online;  14. ignição off → on: 1 ignition_on e 2 amostras novas;  15. alarm=sos: 1 alarm/sos;
//  16. o MESMO corpo de evento entregue 2× direto no listener (de dentro da api): 1 linha;  17. tipo forjado → 204 e 0 linha;
//      dispositivo sem vínculo → 202 e 1 episódio de quarentena, 0 linha;  18. fix com power=-1 → a localização entra e
//      a amostra nova vem SEM tensão (o domínio fechado descarta o atributo no parser; motion/totalDistance seguem);  19. rajada de 120 posições + 1 evento: o evento
//      entra (204) enquanto posições levam 429 — o bucket é por rota; depois: SELECT sem coordenada/JSON/nome na tabela,
//      log da api sem segredo, coordenada nem tipo forjado, e o md5 da OS igual.
//  --with-web [Q2 = SIM, D-TRC02-RESPOSTAS]: o passo nomeado do EXECUTE em auth_login_candidates ao papel de runtime, SÓ na
//  demonstração (produção = passo 5 do runbook de docs/deployment.md, ato do dono), e a leitura de /health/ready.
// Projeto: `erp-trc01-demo` por padrão; `TRC_DEMO_PROJECT` troca o nome (o terreno de cada dev).

import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { statfsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PROJECT = process.env.TRC_DEMO_PROJECT?.trim() || "erp-trc01-demo";
const BASE_FILE = path.join(REPO_ROOT, "docker-compose.prod.yml");
const OVERLAY_FILE = path.join(REPO_ROOT, "docker-compose.traccar.yml");
const PRIVATE_SUBNET = process.env.TRC_PRIVATE_SUBNET?.trim() || "172.31.250.0/24";
const API_PORT = Number(process.env.TRC_API_PORT?.trim() || "3102");
const WEB_PORT = Number(process.env.TRC_WEB_PORT?.trim() || "18080");
const HOST = "127.0.0.1"; // loopback CRAVADO: não há variável que aponte este script para outro host
const BASE_URL = `http://${HOST}:${API_PORT}`;
const KEEP = process.argv.includes("--keep") || process.argv.includes("--with-web");
const WITH_WEB = process.argv.includes("--with-web");
const MIN_FREE_BYTES = 10 * 1024 ** 3;
const PLACEHOLDER_SECRET = /^local-prod-validation-[a-z0-9-]*not-a-secret$/;
const DEVICE_ID = "trcdemo01";
const INSTANCE_KEY = "erp-dev";
const TECH_NAME = "Tecnico Demo Traccar";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Coordenada SINTÉTICA (centro de São Paulo), nunca impressa.
const SIM_LAT = -23.55052;
const SIM_LON = -46.633308;
const SIM_SPEED_KNOTS = 10;

const forwardSecret = randomBytes(32).toString("base64url");
// Senha do operador de despacho: a que o dono passou (web), ou uma gerada na rodada — usada no login
// REAL que emite o token de sessão viva do SSE (E2.2). Nunca impressa.
const dispatcherPassword = process.env.TRC_DEMO_PASSWORD?.trim() || randomBytes(18).toString("base64url");

function composeEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("TRC_SIM_") || key === "COMPOSE_PROJECT_NAME" || key === "COMPOSE_PROFILES") delete env[key];
  }
  delete env.TRC_DEMO_PASSWORD;
  return {
    ...env,
    COMPOSE_PROGRESS: "plain",
    // Tag PRÓPRIA da imagem da api do demo: nunca sobrescreve a `erp-techsolutions-api:local` de quem usa o compose.
    API_IMAGE: process.env.TRC_DEMO_API_IMAGE?.trim() || "erp-trc01-demo-api:local",
    TRC_PRIVATE_SUBNET: PRIVATE_SUBNET,
    TRC_API_PORT: String(API_PORT),
    TRC_WEB_PORT: String(WEB_PORT),
    TRC_FORWARD_SECRET: forwardSecret,
    TRC_FORWARD_HEADER: `X-Traccar-Forward-Token: ${forwardSecret}`,
    ...extra,
  };
}

function redact(text) {
  return String(text ?? "")
    .split(forwardSecret)
    .join("<segredo-redigido>")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`]+/gi, "<uri-redigida>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/-?\d{1,3}\.\d{4,}/g, "<numero>");
}

function docker(args, { allowFailure = false, extraEnv = {}, timeout = 900_000 } = {}) {
  const result = spawnSync("docker", args, {
    cwd: REPO_ROOT,
    env: composeEnv(extraEnv),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout,
  });
  if (result.error) throw new Error(`docker ${args.slice(0, 3).join(" ")}: ${result.error.message}`);
  if (result.status !== 0 && !allowFailure) {
    const detail = redact(`${result.stderr ?? ""}${result.stdout ?? ""}`.trim().split("\n").slice(-6).join(" | "));
    throw new Error(`docker ${args.slice(0, 8).join(" ")} saiu com ${result.status}: ${detail}`);
  }
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function compose(...args) {
  return ["compose", "-p", PROJECT, "-f", BASE_FILE, "-f", OVERLAY_FILE, ...args];
}

function psql(sql) {
  const { stdout } = docker(
    compose("exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "erp_techsolutions", "-v", "ON_ERROR_STOP=1", "-At", "-c", sql),
    { timeout: 60_000 },
  );
  return stdout.trim();
}

let stepIndex = 0;
async function step(name, fn) {
  stepIndex += 1;
  const startedAt = Date.now();
  try {
    const value = await fn();
    console.log(`[traccar-demo] OK   ${stepIndex}. ${name} (${Date.now() - startedAt} ms)`);
    return value;
  } catch (error) {
    console.error(`[traccar-demo] FAIL ${stepIndex}. ${name}: ${redact(error.message)}`);
    throw error;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithTimeout(url, options = {}, timeoutMs = 10_000) {
  // `docker()` é síncrono e segura o laço de eventos: a api pode ter fechado a conexão ociosa (5 s) sem o cliente ver, e a
  // chamada seguinte cairia com ECONNRESET. Uma volta do laço deixa o fechamento ser lido antes de reaproveitar o socket.
  await sleep(50);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function pollUntil(description, probe, timeoutMs, intervalMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "sem tentativa";
  while (Date.now() < deadline) {
    try {
      return await probe();
    } catch (error) {
      last = error.message;
    }
    await sleep(intervalMs);
  }
  throw new Error(`${description}: expirou em ${Math.round(timeoutMs / 1000)} s (último motivo: ${redact(last)})`);
}

function ipv4ToInt(ip) {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}
function cidrRange(cidr) {
  const [ip, bitsText] = cidr.split("/");
  const bits = Number(bitsText);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const start = (ipv4ToInt(ip) & mask) >>> 0;
  return [start, (start | (~mask >>> 0)) >>> 0];
}

/** Endereços em LISTEN de um contêiner, lidos de /proc/net/tcp{,6} (sem ferramenta extra na imagem). */
function listeningAddresses(service) {
  const { stdout } = docker(compose("exec", "-T", service, "cat", "/proc/net/tcp", "/proc/net/tcp6"), { timeout: 60_000, allowFailure: true });
  const out = new Set();
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[3] !== "0A") continue;
    const [hexIp, hexPort] = cols[1].split(":");
    const port = parseInt(hexPort, 16);
    // /proc/net/tcp{,6} grava cada palavra de 32 bits na ordem do host (little-endian).
    const ipv4 = (hex) => [3, 2, 1, 0].map((index) => parseInt(hex.slice(index * 2, index * 2 + 2), 16)).join(".");
    let ip;
    if (hexIp.length === 8) {
      ip = ipv4(hexIp);
    } else if (/^0{16}FFFF0000[0-9A-F]{8}$/i.test(hexIp)) {
      ip = `::ffff:${ipv4(hexIp.slice(24))}`; // IPv4 mapeado em IPv6 (a JVM liga assim)
    } else {
      ip = /^0+$/.test(hexIp) ? "::" : hexIp === "00000000000000000000000001000000" ? "::1" : `v6:${hexIp}`;
    }
    out.add(`${ip}:${port}`);
  }
  return [...out].sort();
}

// --------------------------------------------------------------------------------------------- execução
let broughtUp = false;
let tornDown = false;
function teardown() {
  if (!broughtUp || tornDown) return;
  tornDown = true;
  if (KEEP) {
    console.log(
      `[traccar-demo] --keep: projeto ${PROJECT} de pé. Derrube com: docker compose -p ${PROJECT} -f docker-compose.prod.yml -f docker-compose.traccar.yml --profile tools --profile capture down -v --remove-orphans`,
    );
    return;
  }
  const result = docker(compose("--profile", "tools", "--profile", "capture", "down", "-v", "--remove-orphans"), {
    allowFailure: true,
    timeout: 300_000,
  });
  if (result.status !== 0) {
    console.error(`[traccar-demo] AVISO: down -v falhou (${result.status})`);
    process.exitCode = 1;
  } else {
    console.log("[traccar-demo] projeto derrubado (down -v --remove-orphans, com os perfis)");
  }
}
process.on("exit", teardown);

let sseAbort;
try {
  await step("terreno: Docker responde, sub-rede livre e ≥ 10 GB livres", async () => {
    docker(["version", "--format", "{{.Server.Version}}"], { timeout: 30_000 });
    const stats = statfsSync(REPO_ROOT);
    const free = stats.bavail * stats.bsize;
    if (free < MIN_FREE_BYTES) {
      throw new Error(`${(free / 1024 ** 3).toFixed(1)} GB livres (< 10 GB): rode DEEP_CLEAN=1 bash scripts/post-merge-cleanup.sh antes`);
    }
    docker(compose("--profile", "tools", "--profile", "capture", "down", "-v", "--remove-orphans"), { allowFailure: true, timeout: 300_000 });
    const [ownStart, ownEnd] = cidrRange(PRIVATE_SUBNET);
    const ids = docker(["network", "ls", "-q"]).stdout.split(/\s+/).filter(Boolean);
    const networks = ids.length > 0 ? JSON.parse(docker(["network", "inspect", ...ids]).stdout) : [];
    for (const network of networks) {
      for (const config of network?.IPAM?.Config ?? []) {
        if (!config?.Subnet || config.Subnet.includes(":")) continue;
        const [start, end] = cidrRange(config.Subnet);
        if (start <= ownEnd && ownStart <= end) throw new Error(`a sub-rede ${PRIVATE_SUBNET} colide com a rede Docker "${network.Name}"`);
      }
    }
  });

  await step("trava: o alvo é o compose de VALIDAÇÃO LOCAL (placeholder rotulado, NODE_ENV=production)", async () => {
    const config = JSON.parse(docker(compose("config", "--format", "json"), { timeout: 60_000 }).stdout);
    const environment = config?.services?.api?.environment ?? {};
    if (!PLACEHOLDER_SECRET.test(String(environment.JWT_SECRET ?? ""))) throw new Error("JWT_SECRET do alvo não é o placeholder rotulado de validação local");
    if (String(environment.NODE_ENV ?? "") !== "production") throw new Error("o serviço api não declara NODE_ENV=production");
    if (String(environment.TRACCAR_INGEST_ENABLED ?? "") !== "true") throw new Error("o overlay não ligou a ingestão na api");
    if (String(environment.ERP_VEHICLE_TRACKING_ENABLED ?? "") !== "true") throw new Error("o overlay não liberou a camada de carros na api");
    return String(environment.JWT_SECRET);
  });

  await step(`sobe ${PROJECT} (postgres redis migrate api traccar; --wait)`, async () => {
    broughtUp = true;
    // Na CI o job `docker` já buildou a api (TRC_DEMO_API_IMAGE) e pré-carrega o builder do `migrate`;
    // nestes casos não rebuildar nada — o demo roda CONTRA o artefato deste commit. Local, sem imagem
    // pré-buildada, continua buildando. TRC_DEMO_NO_BUILD força a escolha (mesmo contrato do smoke).
    const shouldBuild = (process.env.TRC_DEMO_NO_BUILD ?? (process.env.TRC_DEMO_API_IMAGE ? "0" : "1")) === "1";
    docker(compose("up", "-d", ...(shouldBuild ? ["--build"] : []), "--wait", "--wait-timeout", "600", "postgres", "redis", "migrate", "api", "traccar"), { timeout: 1_500_000 });
  });

  await step("API pública pronta em 127.0.0.1", async () =>
    pollUntil(
      "readiness",
      async () => {
        const response = await fetchWithTimeout(`${BASE_URL}/api/v1/health/ready`);
        if (response.status !== 200) throw new Error(`readiness ${response.status}`);
        await response.arrayBuffer();
      },
      240_000,
      3_000,
    ),
  );

  await step("RBAC provisionado pelo script oficial (contêiner de build, como o migrador)", async () => {
    docker(
      compose("run", "--rm", "-T", "--no-deps", "-v", `${path.join(REPO_ROOT, "scripts")}:/app/scripts:ro`, "migrate", "npx", "tsx", "scripts/provision-rbac.ts"),
      { timeout: 600_000 },
    );
  });

  const seed = await step("organização, técnico e operador de despacho pelo agregado core-saas (dentro da api)", async () => {
    const script = [
      "const { pathToFileURL } = await import('node:url');",
      "const runtime = await import(pathToFileURL(process.cwd() + '/dist/modules/core-saas/core-saas-runtime.js').href);",
      "try {",
      "  const service = await runtime.createCoreSaasService();",
      "  const suffix = Math.random().toString(16).slice(2, 10);",
      "  const tenant = await service.createTenant({ name: 'Demo Traccar ' + suffix, modules: ['field_operations', 'vehicles', 'telemetry'] });",
      `  const tech = await service.createUser({ tenantId: tenant.id, name: '${TECH_NAME}', email: 'tecnico.trc.' + suffix + '@demo.invalid', roles: ['field_technician'], scopes: [{ scopeType: 'ORGANIZATION', resourceId: null }] });`,
      "  const dispatcher = await service.createUser({ tenantId: tenant.id, name: 'Despacho Demo Traccar', email: 'despacho.trc.' + suffix + '@demo.invalid', roles: ['field_dispatcher'], scopes: [{ scopeType: 'ORGANIZATION', resourceId: null }] });",
      "  const pw = process.env.TRC_DEMO_PASSWORD;",
      "  if (pw) {",
      "    const { hashPassword } = await import(pathToFileURL(process.cwd() + '/dist/modules/auth/services/password.service.js').href);",
      "    const { prisma } = await import(pathToFileURL(process.cwd() + '/dist/database/prisma.js').href);",
      "    const { withTenantRls } = await import(pathToFileURL(process.cwd() + '/dist/database/rls.js').href);",
      "    const hashed = await hashPassword(pw);",
      "    await withTenantRls(prisma, tenant.id, (tx) => tx.localAuthCredential.update({ where: { tenant_id_user_id: { tenant_id: tenant.id, user_id: dispatcher.id } }, data: { password_hash: hashed.password_hash, password_algorithm: hashed.password_algorithm, must_change_password: false, failed_attempts: 0, locked_until: null } }));",
      "  }",
      "  const out = ['DEMO_TENANT=' + tenant.id, 'DEMO_TECH=' + tech.id, 'DEMO_DISPATCHER=' + dispatcher.id, 'DEMO_DISPATCHER_EMAIL=' + dispatcher.email].join('\\n') + '\\n';",
      "  await new Promise((resolve) => process.stdout.write(out, resolve));",
      "  process.exit(0);",
      "} catch (error) {",
      "  await new Promise((resolve) => process.stdout.write('DEMO_SEED_FAILED=' + ((error && error.name) || 'Error') + '\\n', resolve));",
      "  process.exit(1);",
      "}",
    ].join("\n");
    const execArgs = ["exec", "-T", "-e", "TRC_DEMO_PASSWORD"];
    const { stdout } = docker(compose(...execArgs, "api", "node", "--input-type=module", "-e", script), {
      timeout: 120_000,
      extraEnv: { TRC_DEMO_PASSWORD: dispatcherPassword },
    });
    const read = (key) => new RegExp(`${key}=([^\\s]+)`).exec(stdout)?.[1];
    const values = { tenantId: read("DEMO_TENANT"), techId: read("DEMO_TECH"), dispatcherId: read("DEMO_DISPATCHER"), dispatcherEmail: read("DEMO_DISPATCHER_EMAIL") };
    if (!UUID.test(values.tenantId ?? "") || !UUID.test(values.techId ?? "") || !UUID.test(values.dispatcherId ?? "")) {
      throw new Error(`semeadura falhou (${/DEMO_SEED_FAILED=(\w+)/.exec(stdout)?.[1] ?? "sem saída"})`);
    }
    return values;
  });

  const vehicleId = await step("viatura, OS, despacho e vínculo trcdemo01 (SQL como postgres; o aceite numa SEGUNDA transação)", async () => {
    const vehicleId = randomUUID();
    const workOrderId = randomUUID();
    const branchId = randomUUID();
    const yardId = randomUUID();
    const yardGroupId = randomUUID();
    const dispatchId = randomUUID();
    const subscriptionId = randomUUID();
    psql(
      [
        `INSERT INTO branches (id, tenant_id, name, code, updated_at) VALUES ('${branchId}', '${seed.tenantId}', 'Filial demo Traccar', 'TRC-DEMO', now());`,
        `INSERT INTO yard_groups (id, tenant_id, name) VALUES ('${yardGroupId}', '${seed.tenantId}', 'Grupo demo Traccar');`,
        `INSERT INTO yards (id, tenant_id, branch_id, yard_group_id, name, address) VALUES ('${yardId}', '${seed.tenantId}', '${branchId}', '${yardGroupId}', 'Patio demo Traccar', 'Endereco de demonstracao');`,
        `INSERT INTO vehicles (id, tenant_id, plate, model, base_yard_id) VALUES ('${vehicleId}', '${seed.tenantId}', 'TRC0D01', 'Viatura demo Traccar', '${yardId}');`,
        `INSERT INTO work_orders (id, tenant_id, code, title, vehicle_id, yard_id) VALUES ('${workOrderId}', '${seed.tenantId}', 'TRC-DEMO-01', 'OS demo Traccar', '${vehicleId}', '${yardId}');`,
        `INSERT INTO field_dispatches (id, tenant_id, work_order_id, operator_user_id, tow_vehicle_id, status) VALUES ('${dispatchId}', '${seed.tenantId}', '${workOrderId}', '${seed.techId}', '${vehicleId}', 'assigned');`,
        `INSERT INTO vehicle_tracking_bindings (tenant_id, vehicle_id, instance_key, external_device_key) VALUES ('${seed.tenantId}', '${vehicleId}', '${INSTANCE_KEY}', '${DEVICE_ID}');`,
        // B-J5 (D-DONO-2212-CARRO-NO-MAPA-SO-COM-RASTREAMENTO): a viatura só aparece no mapa com Frota ligada E
        // rastreamento contratado. A organização do demo nasce com os módulos acima e com este contrato vigente.
        `INSERT INTO tenant_subscriptions (id, tenant_id, plan_id, valid_from) SELECT '${subscriptionId}', '${seed.tenantId}', id, now() - interval '1 hour' FROM subscription_plans WHERE code = 'starter';`,
        `INSERT INTO tenant_subscription_addons (tenant_id, subscription_id, plan_id, valid_from) SELECT '${seed.tenantId}', '${subscriptionId}', id, now() - interval '1 hour' FROM subscription_plans WHERE code = 'tracking_basic';`,
      ].join(" "),
    );
    await sleep(1_100);
    psql(`UPDATE field_dispatches SET status = 'accepted', accepted_at = now() WHERE id = '${dispatchId}';`);
    if (psql(`SELECT count(*)::text FROM tenant_subscription_addons WHERE tenant_id = '${seed.tenantId}';`) !== "1")
      throw new Error("a organização do demo ficou sem o contrato de rastreamento");
    const check = psql(
      `SELECT (operator_assigned_at IS NOT NULL AND operator_assigned_at <= accepted_at)::text FROM field_dispatches WHERE id = '${dispatchId}';`,
    );
    if (check !== "true") throw new Error("o despacho não ficou com operator_assigned_at <= accepted_at");
    if (psql(`SELECT (vehicle_assigned_at IS NOT NULL)::text FROM work_orders WHERE id = '${workOrderId}';`) !== "true")
      throw new Error("a OS não ficou com vehicle_assigned_at preenchido pelo gatilho");
    return vehicleId;
  });

  const dispatcherToken = await step("login REAL do operador de despacho (token de sessão viva)", async () => {
    const response = await fetchWithTimeout(`${BASE_URL}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: seed.dispatcherEmail, password: dispatcherPassword, tenantId: seed.tenantId }),
    });
    if (response.status !== 200) throw new Error(`login do despacho respondeu ${response.status}`);
    const body = await response.json();
    const token = body?.data?.access_token;
    if (!token) throw new Error("login do despacho sem access_token");
    return token;
  });
  const authHeaders = { authorization: `Bearer ${dispatcherToken}` };

  const sse = await step("SSE do mapa aberto com o token field_dispatcher", async () => {
    sseAbort = new AbortController();
    const response = await fetch(`${BASE_URL}/api/v1/operations/field-events/stream`, { headers: authHeaders, signal: sseAbort.signal });
    if (response.status !== 200) throw new Error(`SSE respondeu ${response.status}`);
    const events = [];
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let readyResolve;
    const ready = new Promise((resolve) => (readyResolve = resolve));
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const name = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (name === "ready") readyResolve();
            if (name === "field_ops_event" && data) events.push(JSON.parse(data));
          }
        }
      } catch {
        // fim da leitura (abort no fim do demo)
      }
    })();
    await Promise.race([ready, sleep(15_000).then(() => { throw new Error("SSE sem evento ready em 15 s"); })]);
    return { events };
  });

  const simTimestamp = String(Math.ceil(Date.now() / 1000) + 1); // estritamente depois do aceite (OsmAnd tem resolução de 1 s)
  const sendPosition = () => {
    const { stdout } = docker(compose("--profile", "tools", "run", "--rm", "-T", "traccar-sim"), {
      extraEnv: {
        TRC_SIM_ID: DEVICE_ID,
        TRC_SIM_LAT: String(SIM_LAT),
        TRC_SIM_LON: String(SIM_LON),
        TRC_SIM_TIMESTAMP: simTimestamp,
        TRC_SIM_SPEED: String(SIM_SPEED_KNOTS),
      },
      timeout: 180_000,
    });
    if (!/osmand_status=2\d\d/.test(stdout)) throw new Error(`o Traccar não aceitou o ponto OsmAnd (${stdout.trim().split("\n").pop() ?? "sem saída"})`);
  };

  await step("posição OsmAnd trcdemo01 enviada pelo traccar-sim à 5055 do Traccar", async () => sendPosition());

  await step("a camada de carros devolve a viatura na coordenada enviada, com o técnico do atendimento (até 60 s)", async () =>
    pollUntil(
      "camada de carros",
      async () => {
        const response = await fetchWithTimeout(`${BASE_URL}/api/v1/operations/vehicle-positions`, { headers: authHeaders });
        if (response.status !== 200) throw new Error(`vehicle-positions ${response.status}`);
        const body = await response.json();
        if (body?.enabled !== true) throw new Error("a camada de carros está desligada para a organização do demo");
        const mine = (body.items ?? []).find((item) => item.vehicleId === vehicleId);
        if (!mine) throw new Error("viatura ainda sem posição");
        if (body.items.length !== 1) throw new Error(`a camada devolveu ${body.items.length} carros; esperado 1`);
        if (Math.abs(mine.latitude - SIM_LAT) > 1e-6 || Math.abs(mine.longitude - SIM_LON) > 1e-6) throw new Error("coordenada diferente da enviada");
        if (Date.parse(mine.recordedAt) !== Number(simTimestamp) * 1000) throw new Error("hora do ponto diferente da enviada");
        if (mine.technician?.userId !== seed.techId || mine.technician?.name !== TECH_NAME) throw new Error("a viatura não traz o técnico do atendimento");
      },
      60_000,
    ),
  );

  // A posição acima e a linha `traccar` do técnico nascem na MESMA transação: aqui o ponto do rastreador já está gravado.
  // O `latest` também exige consentimento; o `history` só filtra a origem, então é ele que isola a separação.
  await step("a camada de técnicos (latest e history) NÃO devolve o ponto do rastreador", async () => {
    const stored = psql(`SELECT count(*) FROM field_operator_locations WHERE tenant_id = '${seed.tenantId}' AND operator_user_id = '${seed.techId}' AND source = 'traccar';`);
    if (stored !== "1") throw new Error(`pontos traccar gravados para o técnico = ${stored}; sem ele a ausência não prova nada`);
    for (const route of ["latest", `history?operatorUserId=${seed.techId}`]) {
      const name = route.split("?")[0];
      const response = await fetchWithTimeout(`${BASE_URL}/api/v1/field-locations/${route}`, { headers: authHeaders });
      if (response.status !== 200) throw new Error(`${name} ${response.status}`);
      const { data } = await response.json();
      if (!Array.isArray(data)) throw new Error(`${name} sem lista em data`);
      if (data.some((item) => item.source === "traccar" || item.operatorUserId === seed.techId)) throw new Error(`${name} devolveu ponto de rastreador como técnico`);
    }
  });

  await step("o SSE recebeu field_location.updated SEM chave de coordenada", async () =>
    pollUntil(
      "evento SSE",
      async () => {
        const event = sse.events.find((item) => item.name === "field_location.updated" && item.payload?.source === "traccar");
        if (!event) throw new Error("evento ainda não chegou");
        const keys = JSON.stringify(event).match(/"(lat|lon|lng|latitude|longitude)"\s*:/gi);
        if (keys) throw new Error("o evento carrega chave de coordenada");
      },
      15_000,
      500,
    ),
  );

  // B-TRC-02: com o event.forward ligado, a organização também ganha recibos 'event' — este passo conta só os de POSIÇÃO.
  const countsSql = `SELECT (SELECT count(*) FROM traccar_ingress_receipts WHERE tenant_id = '${seed.tenantId}' AND message_kind = 'position') || ',' ||
       (SELECT count(*) FROM field_operator_locations WHERE tenant_id = '${seed.tenantId}' AND source = 'traccar') || ',' ||
       (SELECT count(*) FROM traccar_quarantine_items WHERE instance_key = '${INSTANCE_KEY}');`;
  await step("SQL: 1 recibo, 1 localização traccar, 0 quarentena", async () => {
    const counts = psql(countsSql);
    if (counts !== "1,1,0") throw new Error(`contagens (recibo, localização, quarentena) = ${counts}`);
  });

  await step("reenvio do MESMO ponto: depois de 10 s, ainda 1 recibo e 1 localização", async () => {
    sendPosition();
    await sleep(10_000);
    const counts = psql(countsSql);
    if (counts !== "1,1,0") throw new Error(`contagens depois do reenvio = ${counts}`);
  });

  // ------------------------------------------------------------------ B-TRC-02: eventos e telemetria veicular
  const kindCount = (kind, extra = "") =>
    Number(psql(`SELECT count(*) FROM vehicle_telemetry_events WHERE tenant_id = '${seed.tenantId}' AND kind = '${kind}' ${extra};`));
  const workOrderMd5 = () => psql(`SELECT md5(w::text) FROM work_orders w WHERE tenant_id = '${seed.tenantId}';`);
  const md5Before = workOrderMd5();
  let simClock = Number(simTimestamp);
  const sendFix = (extra) => {
    simClock += 2;
    const { stdout } = docker(compose("--profile", "tools", "run", "--rm", "-T", "traccar-sim"), {
      extraEnv: {
        TRC_SIM_ID: DEVICE_ID,
        TRC_SIM_LAT: String(SIM_LAT),
        TRC_SIM_LON: String(SIM_LON),
        TRC_SIM_TIMESTAMP: String(simClock),
        TRC_SIM_SPEED: "0",
        TRC_SIM_EXTRA: extra,
      },
      timeout: 180_000,
    });
    if (!/osmand_status=2\d\d/.test(stdout)) throw new Error(`o Traccar não aceitou o ponto OsmAnd (${stdout.trim().split("\n").pop() ?? "sem saída"})`);
  };
  /** POSTs ao listener privado DE DENTRO da api (a 3200 nunca é publicada); imprime só os status. */
  // `repeat`: o MESMO corpo N vezes, repetido DENTRO da api (120 corpos num argumento estouram a linha de comando do Windows).
  const postFromApi = (route, bodies, { parallel = false, repeat = 1 } = {}) => {
    const script = [
      "const unique = JSON.parse(Buffer.from(process.env.TRC_DEMO_BODIES, 'base64').toString('utf8'));",
      "const bodies = unique.flatMap((body) => Array.from({ length: Number(process.env.TRC_DEMO_REPEAT || '1') }, () => body));",
      "const url = 'http://' + process.env.TRACCAR_INGEST_HOST + ':3200' + process.env.TRC_DEMO_ROUTE;",
      "const send = async (body) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-traccar-forward-token': process.env.TRACCAR_FORWARD_SECRET_CURRENT }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) }); await r.arrayBuffer(); return r.status; };",
      "const statuses = process.env.TRC_DEMO_PARALLEL === '1' ? await Promise.all(bodies.map(send)) : await bodies.reduce(async (acc, body) => [...(await acc), await send(body)], Promise.resolve([]));",
      "process.stdout.write('TRC_DEMO_STATUSES=' + JSON.stringify(statuses) + '\\n');",
    ].join("\n");
    const encoded = Buffer.from(JSON.stringify(bodies)).toString("base64");
    const { stdout } = docker(
      compose("exec", "-T", "-e", `TRC_DEMO_BODIES=${encoded}`, "-e", `TRC_DEMO_ROUTE=${route}`, "-e", `TRC_DEMO_PARALLEL=${parallel ? "1" : "0"}`, "-e", `TRC_DEMO_REPEAT=${repeat}`, "api", "node", "--input-type=module", "-e", script),
      { timeout: 120_000 },
    );
    const statuses = /TRC_DEMO_STATUSES=(\[[^\]]*\])/.exec(stdout)?.[1];
    if (!statuses) throw new Error("o POST de dentro da api não devolveu status");
    return JSON.parse(statuses);
  };
  const eventBody = (uniqueId, type, eventTime, attributes = {}) => ({
    event: { id: 0, attributes, deviceId: 1, type, eventTime, positionId: 0, geofenceId: 0, maintenanceId: 0 },
    device: { id: 1, attributes: {}, name: "Viatura Sintetica TRC01", uniqueId, phone: "+550000000000", contact: "Contato Sintetico" },
  });
  const FORGED_TYPE = "tipoForjadoDemoTrc";

  await step("evento: o 1º fix gerou 1 device_online (status de dev ligado no overlay)", async () =>
    pollUntil(
      "device_online",
      async () => {
        const online = kindCount("device_online");
        if (online !== 1) throw new Error(`device_online = ${online}`);
      },
      30_000,
    ),
  );

  const samplesBefore = kindCount("sample");
  await step("evento: ignição off → on → 1 ignition_on e 2 amostras novas", async () => {
    sendFix("ignition=false");
    sendFix("ignition=true");
    await pollUntil(
      "ignition_on",
      async () => {
        const on = kindCount("ignition_on");
        const samples = kindCount("sample") - samplesBefore;
        if (on !== 1 || samples !== 2) throw new Error(`ignition_on = ${on}, amostras novas = ${samples}`);
      },
      30_000,
    );
  });

  await step("evento: alarm=sos → 1 linha alarm/sos", async () => {
    sendFix("ignition=true&alarm=sos");
    await pollUntil(
      "alarm",
      async () => {
        const sos = kindCount("alarm", "AND alarm_code = 'sos'");
        if (sos !== 1) throw new Error(`alarm/sos = ${sos}`);
      },
      30_000,
    );
  });

  await step("evento: o MESMO corpo entregue 2× direto no listener → 204 e 1 linha só", async () => {
    const at = new Date(simClock * 1000 + 500).toISOString();
    const statuses = postFromApi("/ingest/traccar/v1/events", [eventBody(DEVICE_ID, "deviceStopped", at), eventBody(DEVICE_ID, "deviceStopped", at)]);
    if (JSON.stringify(statuses) !== "[204,204]") throw new Error(`status do reenvio = ${JSON.stringify(statuses)}`);
    if (kindCount("device_stopped") !== 1) throw new Error(`device_stopped = ${kindCount("device_stopped")}`);
  });

  await step("evento: tipo forjado → 204 e 0 linha; dispositivo sem vínculo → 202, 1 episódio de quarentena e 0 linha", async () => {
    const rows = () => Number(psql(`SELECT count(*) FROM vehicle_telemetry_events WHERE tenant_id = '${seed.tenantId}';`));
    const before = rows();
    const now = new Date().toISOString();
    const [forged] = postFromApi("/ingest/traccar/v1/events", [eventBody(DEVICE_ID, FORGED_TYPE, now)]);
    if (forged !== 204 || rows() !== before) throw new Error(`tipo forjado: ${forged}, linhas ${before} → ${rows()}`);
    const [unmapped] = postFromApi("/ingest/traccar/v1/events", [eventBody("trcdemo99", "ignitionOn", now)]);
    const episodes = psql(`SELECT count(*) FROM traccar_quarantine_items WHERE instance_key = '${INSTANCE_KEY}' AND external_device_key = 'trcdemo99' AND reason = 'unmapped_device';`);
    if (unmapped !== 202 || episodes !== "1" || rows() !== before) throw new Error(`sem vínculo: ${unmapped}, episódios ${episodes}`);
  });

  await step("amostra: fix com power=-1 → a localização entra e a amostra nova NÃO tem tensão (o parser descarta só o atributo fora do domínio)", async () => {
    const locations = () => Number(psql(`SELECT count(*) FROM field_operator_locations WHERE tenant_id = '${seed.tenantId}' AND source = 'traccar';`));
    const beforeLocations = locations();
    const beforeSamples = kindCount("sample");
    sendFix("power=-1");
    await pollUntil(
      "localização do fix com power=-1",
      async () => {
        if (locations() !== beforeLocations + 1) throw new Error("localização ainda não chegou");
      },
      30_000,
    );
    // O Traccar calcula motion/totalDistance em TODA posição: a amostra existe; o que não pode existir é a tensão inválida.
    if (kindCount("sample") !== beforeSamples + 1) throw new Error(`amostras novas = ${kindCount("sample") - beforeSamples}`);
    const power = psql(
      `SELECT coalesce(power_mv::text, 'NULL') FROM vehicle_telemetry_events WHERE tenant_id = '${seed.tenantId}' AND kind = 'sample' ORDER BY occurred_at DESC LIMIT 1;`,
    );
    if (power !== "NULL") throw new Error(`a amostra do power=-1 gravou power_mv = ${power}`);
  });

  await step("limitador por rota: 120 posições em rajada e 1 evento — o evento entra (204) enquanto posições levam 429", async () => {
    const position = {
      position: { id: 0, attributes: {}, deviceId: 1, protocol: "osmand", fixTime: new Date().toISOString(), valid: true, latitude: SIM_LAT, longitude: SIM_LON, speed: 0, course: 0, accuracy: 0 },
      device: { id: 1, attributes: {}, uniqueId: "trcburst01" },
    };
    const burst = postFromApi("/ingest/traccar/v1/positions", [position], { parallel: true, repeat: 120 });
    const at = new Date(simClock * 1000 + 900).toISOString();
    const [event] = postFromApi("/ingest/traccar/v1/events", [eventBody(DEVICE_ID, "ignitionOff", at)]);
    const limited = burst.filter((status) => status === 429).length;
    console.log(`[traccar-demo]      rajada: ${limited} de 120 posições com 429; evento depois: ${event}`);
    if (limited === 0) throw new Error("nenhuma posição levou 429: a rajada não esgotou o bucket de posições");
    if (event !== 204) throw new Error(`o evento depois da rajada respondeu ${event}`);
  });

  await step("banco e log: a tabela não tem coluna de coordenada/JSON/nome; o log da api não tem segredo, coordenada nem tipo forjado; OS intacta", async () => {
    const columns = psql(
      `SELECT string_agg(column_name || ':' || data_type, ',') FROM information_schema.columns WHERE table_name = 'vehicle_telemetry_events';`,
    );
    if (/lat|lon|json|name|phone|contact|double/i.test(columns)) throw new Error(`coluna suspeita em vehicle_telemetry_events: ${columns}`);
    const { stdout } = docker(compose("logs", "--no-color", "--no-log-prefix", "api"), { timeout: 60_000, allowFailure: true });
    if (stdout.includes(forwardSecret)) throw new Error("o segredo do forward apareceu no log da api");
    if (/23\.5505|46\.6333/.test(stdout)) throw new Error("a coordenada apareceu no log da api");
    if (stdout.includes(FORGED_TYPE)) throw new Error("o tipo forjado apareceu no log da api");
    if (!/"outcome":"ignored"/.test(stdout)) throw new Error("o ignored não foi contado no log");
    if (workOrderMd5() !== md5Before) throw new Error("a OS mudou (nada pode escrever em mileage_*)");
  });

  await step("onde escutam, medido dentro dos contêineres (Traccar e ingestão)", async () => {
    const traccar = listeningAddresses("traccar");
    const api = listeningAddresses("api");
    console.log(`[traccar-demo]      traccar LISTEN: ${traccar.join(" ")}`);
    console.log(`[traccar-demo]      api LISTEN: ${api.join(" ")}`);
    const web = traccar.filter((address) => address.endsWith(":8082"));
    if (web.length === 0 || web.some((address) => !address.startsWith("127.0.0.1:") && !address.startsWith("::ffff:127.0.0.1:"))) {
      throw new Error("a web/REST do Traccar (8082) não está presa ao 127.0.0.1 do contêiner");
    }
    const ingest = api.filter((address) => address.endsWith(":3200"));
    if (ingest.length !== 1 || ingest[0].startsWith("0.0.0.0") || ingest[0].startsWith("::")) {
      throw new Error("a ingestão (3200) não está presa a um único endereço privado");
    }
  });

  if (WITH_WEB) {
    await step("demo: GRANT EXECUTE em auth_login_candidates ao erp_runtime (SÓ nesta demonstração; produção = passo 5 do runbook, ato do dono)", async () => {
      psql("GRANT EXECUTE ON FUNCTION public.auth_login_candidates(text) TO erp_runtime;");
      // O desfecho do login sem organização é instantâneo de boot: a api relê depois de reiniciar.
      docker(compose("restart", "api"), { timeout: 300_000 });
      await pollUntil(
        "login sem organização depois da concessão",
        async () => {
          const response = await fetchWithTimeout(`${BASE_URL}/api/v1/health/ready`);
          const body = await response.json();
          if (response.status !== 200) throw new Error(`readiness ${response.status}`);
          if (body.login_without_org === "inert_no_execute") throw new Error("login_without_org ainda inert_no_execute");
          console.log(`[traccar-demo]      login_without_org: ${body.login_without_org}`);
        },
        240_000,
        3_000,
      );
    });

    await step(`web do ERP em 127.0.0.1:${WEB_PORT} (opcional, --with-web)`, async () => {
      docker(compose("up", "-d", "--build", "web"), { timeout: 1_500_000 });
      console.log(`[traccar-demo]      abra http://127.0.0.1:${WEB_PORT} e entre como o operador de despacho (${process.env.TRC_DEMO_PASSWORD ? "senha: a que você passou em TRC_DEMO_PASSWORD" : "sem TRC_DEMO_PASSWORD: a senha desta rodada não foi fornecida — passe TRC_DEMO_PASSWORD para entrar na web"})`);
    });
  }

  console.log("[traccar-demo] VERDE");
} catch {
  process.exitCode = 1;
} finally {
  sseAbort?.abort();
  teardown();
}
