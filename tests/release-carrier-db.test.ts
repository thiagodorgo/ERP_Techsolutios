import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, afterEach, before, mock } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M01-06a — a trava do transportador no PostgreSQL REAL, sob papel efêmero NOSUPERUSER NOBYPASSRLS, com o app
// inteiro (createApp) no modo prisma. T-04, T-05, T-06, T-08, T-17, T-18, T-19 e T-23. A rota em memória está em
// tests/release-carrier.test.ts. Relógio injetado (parâmetro ou mock só de Date); nenhuma espera por tempo.

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

type Json = Record<string, any>;
type Org = { tenantId: string; userId: string; profileId: string };
type Seed = Org & { processId: string; releaseId: string; enteredAt: Date; frozenAt: Date };
type SeedOptions = {
  org: Org;
  kind?: "STANDARD" | "FOR_REPAIR";
  timezone?: string | null;
  mode?: "CONVENIADO" | "THIRD_PARTY" | null;
  plate?: string | null;
  phone?: string | null;
  street?: string | null;
};

const PLACA = "ABC1D23";
// O dia 28/12 nas duas formas em que está gravado: data pura (meia-noite UTC) e fim do dia de negócio.
const FORMAS_28 = ["2026-12-28T00:00:00.000Z", "2026-12-29T02:59:59.999Z"] as const;

if (!connectionString) {
  test("B-LEG-M01-06a no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para o PostgreSQL descartável." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let repo: any;
  let server: Server | undefined;
  let baseUrl = "";
  let orgs: Org[] = [];

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    const [posture] = await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { RlsPrismaReleaseRepository }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/release/release-prisma.repository.js"),
    ]);
    repo = new RlsPrismaReleaseRepository(runtime);
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
    orgs = [await criarOrg("a"), await criarOrg("b"), await criarOrg("c")];
  });

  afterEach(() => mock.timers.reset());

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  function relogio(iso: string): void {
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: new Date(iso) });
  }

  async function criarOrg(letra: string): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `Transporte ${letra} ${tag}`, slug: `m0106a-${letra}-${tag}`, modules: ["dashboard", "patios"] } });
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Gestor do pátio", email: `gestor-${tag}@m0106a.test`, status: "active" } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const [profile] = await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, 'Perfil', 'PRIVATE') RETURNING id`;
    return { tenantId: tenant.id, userId: user.id, profileId: profile.id };
  }

  async function cadastrar(org: Org, until: string | null, options: { plate?: string; ativo?: boolean } = {}): Promise<string> {
    // O caso reutiliza a MESMA placa fictícia (PLACA) para modelar autorizações sucessivas do transportador
    // — é uma linha de teste, não um cadastro novo; a marca de isenção a mantém fora da trava única parcial.
    const vehicle = await admin.providerVehicle.create({
      data: { tenant_id: org.tenantId, plate: options.plate ?? PLACA, kind: "RAMPA", is_active: options.ativo ?? true, authorized_until: until ? new Date(until) : null, plate_duplicate_exempt: true },
    });
    return vehicle.id;
  }
  const limparCadastro = () => admin.providerVehicle.updateMany({ where: { tenant_id: { in: orgs.map((o) => o.tenantId) } }, data: { is_active: false } });

  /** Liberação pronta: quitada, aprovada e com quem retira identificado; o teste mexe só no que mede. */
  async function semear(options: SeedOptions): Promise<Seed> {
    const { org } = options;
    const paraReparo = options.kind === "FOR_REPAIR";
    const enteredAt = new Date(Date.now() - 60_000);
    const frozenAt = new Date();
    const yardId = options.timezone === null ? null : (await admin.yard.create({
      data: { tenant_id: org.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, org.tenantId), name: `Pátio ${randomUUID().slice(0, 6)}`, address: "Rua A, 1", timezone: options.timezone ?? "America/Sao_Paulo" },
    })).id;
    const [processo] = await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
      VALUES (${org.tenantId}::uuid, ${org.profileId}::uuid, ${yardId}::uuid, 'Autoridade', true, 'Sem placa', ${paraReparo ? "ACTIVE_CUSTODY" : "RELEASE_IN_PROGRESS"}, ${enteredAt}, ${paraReparo ? null : frozenAt}, 1, ${"a".repeat(64)}) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${org.tenantId}::uuid, ${processo.id}::uuid, 1, 'STATUS_CHANGE', ${'{"from":null,"to":"IN_REMOVAL"}'}::jsonb, now(), ${"b".repeat(64)}, ${"a".repeat(64)})`;
    const release = await admin.impoundRelease.create({
      data: {
        tenant_id: org.tenantId, process_id: processo.id, kind: options.kind ?? "STANDARD", status: "AUTHORIZED",
        recipient_name: "Quem Retira", authority_approved_by: org.userId, authority_approved_at: frozenAt,
        repair_deadline: paraReparo ? new Date(Date.now() + 10 * 86_400_000) : null,
        transport_mode: options.mode ?? null, carrier_plate: options.plate === undefined ? (options.mode === "THIRD_PARTY" ? PLACA : null) : options.plate,
        recipient_phone: options.phone === undefined ? "11987654321" : options.phone,
        recipient_street: options.street === undefined ? "Rua Um" : options.street,
      },
    });
    await admin.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
      VALUES (${org.tenantId}::uuid, ${processo.id}::uuid, 'REMOVAL', 1, 10.00, 10.00, now())`;
    return { ...org, processId: processo.id, releaseId: release.id, enteredAt, frozenAt };
  }

  /** Tudo o que o ato poderia escrever: comparar antes e depois prova que a recusa não gravou nada. */
  async function retrato(ctx: Seed): Promise<Json> {
    const [processo] = await admin.$queryRaw`SELECT status, frozen_at, custody_seq_head, custody_hash_head, updated_at FROM impound_processes WHERE id = ${ctx.processId}::uuid`;
    const liberacao = await admin.impoundRelease.findUnique({ where: { id: ctx.releaseId } });
    const [contagem] = await admin.$queryRaw`
      SELECT (SELECT count(*)::int FROM custody_events WHERE process_id = ${ctx.processId}::uuid) AS eventos,
             (SELECT count(*)::int FROM impound_outbox_events WHERE process_id = ${ctx.processId}::uuid) AS outbox,
             (SELECT count(*)::int FROM process_charges WHERE process_id = ${ctx.processId}::uuid) AS cobrancas`;
    return { processo, liberacao, contagem };
  }

  const consumir = (ctx: Seed, occurredAt: Date) => repo.consumeReleaseAtomic({
    tenantId: ctx.tenantId, processId: ctx.processId, releaseId: ctx.releaseId, expectedFrom: "RELEASE_IN_PROGRESS",
    settledTotal: "10.00", overAccruedDailyIds: [], eventPayload: { event: "RELEASE", releaseId: ctx.releaseId }, occurredAt,
    chargeBasis: { expectedDailyCount: 0, enteredAt: ctx.enteredAt, frozenAt: ctx.frozenAt },
  });
  const sairParaReparo = (ctx: Seed, occurredAt: Date) => repo.exitForRepairAtomic({
    tenantId: ctx.tenantId, processId: ctx.processId, releaseId: ctx.releaseId, expectedFrom: "ACTIVE_CUSTODY", occurredAt,
  });

  async function recusaSemEfeito(ctx: Seed, ato: () => Promise<unknown>, reason: string, rotulo = reason): Promise<void> {
    const antes = await retrato(ctx);
    await assert.rejects(ato, (error: any) => {
      assert.deepEqual([error?.statusCode, error?.code, error?.reason], [409, "RELEASE_GUARD_FAILED", reason], rotulo);
      return true;
    }, rotulo);
    assert.deepEqual(await retrato(ctx), antes, `${rotulo}: nada gravado`);
  }

  const readVersions = new Map<string, string>();
  const rota = async (org: Org, method: string, path: string, body?: Json): ReturnType<typeof requestJson> => {
    const versioned = method === "POST" && /^([^/]+)\/release\/(?:recipient|transport|consume|for-repair\/start)$/.exec(path);
    if (versioned) {
      const key = `${org.tenantId}:${versioned[1]}`;
      const current = await rota(org, "GET", `${versioned[1]}/release`);
      const data = current.body.data as { version?: unknown } | undefined;
      if (current.status === 200 && typeof data?.version === "string") readVersions.set(key, data.version);
      const version = readVersions.get(key);
      if (!version || (current.status !== 200 && current.status !== 404)) throw new Error(`Falha lendo versão: ${current.status}`);
      body = { ...body, expected_version: version };
    }
    return requestJson(baseUrl, `/api/v1/impound-processes/${path}`, {
      method, headers: { "x-tenant-id": org.tenantId, "x-user-id": org.userId, "x-role": "tenant_admin" }, body,
    });
  };

  test("carrier constraints enforce mode, format and required plate predicates", async () => {
    const ctx = await semear({ org: orgs[0]! });
    const gravar = (mode: string | null, plate: string | null) =>
      admin.$executeRaw`UPDATE impound_releases SET transport_mode = ${mode}, carrier_plate = ${plate} WHERE id = ${ctx.releaseId}::uuid`;
    const inserir = (mode: string | null, plate: string | null) => admin.$executeRaw`
      INSERT INTO impound_releases (tenant_id, process_id, kind, status, transport_mode, carrier_plate)
      VALUES (${ctx.tenantId}::uuid, ${ctx.processId}::uuid, 'STANDARD', 'RETURNED', ${mode}, ${plate})`;
    const recusas: Array<[string | null, string | null, string]> = [
      ["REBOQUE", null, "impound_releases_transport_mode_ck"],
      ["THIRD_PARTY", null, "impound_releases_carrier_plate_ck"],
      [null, "ABC12", "impound_releases_carrier_plate_format_ck"],
      ["THIRD_PARTY", "ABC-1D2", "impound_releases_carrier_plate_format_ck"],
      ["THIRD_PARTY", "abc1d23", "impound_releases_carrier_plate_format_ck"],
    ];
    for (const escrever of [gravar, inserir]) {
      for (const [mode, plate, constraint] of recusas) {
        await assert.rejects(() => escrever(mode, plate), (error: unknown) => {
          const texto = `${(error as Error).message} ${JSON.stringify(error)}`;
          assert.ok(texto.includes("23514") && texto.includes(constraint), `${mode}/${plate}: ${texto}`);
          return true;
        });
      }
      for (const [mode, plate] of [[null, null], ["CONVENIADO", null], ["THIRD_PARTY", PLACA]] as const) assert.equal(await escrever(mode, plate), 1);
    }
  });

  test("carrier authorization is valid through the whole last day in the yard timezone", async () => {
    const org = orgs[0]!;
    const resolver = async (until: string | null, agora: string, timezone = "America/Sao_Paulo") => {
      await limparCadastro();
      await cadastrar(org, until);
      return repo.findAuthorizedCarrier(org.tenantId, PLACA, new Date(agora), timezone);
    };
    for (const until of FORMAS_28) {
      assert.equal((await resolver(until, "2026-12-28T03:00:00.000Z")).authorized, true, `${until}: 28/12 00:00`);
      assert.equal((await resolver(until, "2026-12-29T02:59:59.999Z")).authorized, true, `${until}: 28/12 23:59:59.999`);
      const vencida = await resolver(until, "2026-12-29T03:00:00.000Z");
      assert.deepEqual([vencida.registered, vencida.authorized, vencida.authorizedUntil?.toISOString()], [true, false, until], `${until}: 29/12 00:00`);
    }
    assert.equal((await resolver("2026-12-27T00:00:00.000Z", "2026-12-28T03:00:00.000Z")).authorized, false, "véspera recusa");
    assert.deepEqual(await resolver(null, "2099-01-01T12:00:00.000Z").then((r: Json) => [r.registered, r.authorized, r.authorizedUntil]), [true, false, null], "sem data não está autorizado");

    // Duplicata: vale a de dia mais distante, mesmo com instante menor; e a linha com data ganha da sem data.
    await limparCadastro();
    await cadastrar(org, "2026-12-29T02:59:59.999Z");
    const longa = await cadastrar(org, "2026-12-29T00:00:00.000Z");
    const escolhida = await repo.findAuthorizedCarrier(org.tenantId, PLACA, new Date("2026-12-29T15:00:00.000Z"), "America/Sao_Paulo");
    assert.deepEqual([escolhida.vehicleId, escolhida.authorized], [longa, true]);
    await cadastrar(org, null);
    assert.equal((await repo.findAuthorizedCarrier(org.tenantId, PLACA, new Date("2026-12-29T15:00:00.000Z"), "America/Sao_Paulo")).vehicleId, longa);

    // O consume real, pela rota, no último dia de uma validade gravada como data pura.
    relogio("2026-12-28T15:00:00.000Z");
    await limparCadastro();
    const usado = await cadastrar(org, "2026-12-28T00:00:00.000Z");
    const ctx = await semear({ org });
    const declarada = await rota(org, "POST", `${ctx.processId}/release/transport`, { transport_mode: "THIRD_PARTY", carrier_plate: "abc-1d23" });
    assert.equal(declarada.status, 200, JSON.stringify(declarada.body));
    const liberada = await rota(org, "POST", `${ctx.processId}/release/consume`, {});
    assert.equal(liberada.status, 200, JSON.stringify(liberada.body));
    assert.equal((liberada.body.data as Json).carrierAuthorizedUntil, "2026-12-28T23:59:59.999-03:00");
    const { processo, liberacao } = await retrato(ctx);
    assert.deepEqual([processo.status, liberacao.status, liberacao.carrier_vehicle_id, liberacao.carrier_authorized_until.toISOString()],
      ["RELEASED", "COMPLETED", usado, "2026-12-28T00:00:00.000Z"], "o retrato guarda o valor lido, sem ajuste");
  });

  test("consume route rolls back every effect after a post-validation failure", async () => {
    const org = orgs[0]!;
    await limparCadastro();
    await cadastrar(org, "2099-12-31T00:00:00.000Z");
    const ctx = await semear({ org, mode: "THIRD_PARTY" });
    const antes = await retrato(ctx);
    const { PrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
    const prototipo = PrismaReleaseRepository.prototype as any;
    const original = prototipo.vacateProcessSpot;
    let falhas = 0;
    let resposta: Awaited<ReturnType<typeof rota>>;
    try {
      // Último passo da transação: processo, evento, outbox e liberação já foram escritos quando ela falha.
      prototipo.vacateProcessSpot = async () => {
        falhas += 1;
        throw new Error("falha injetada depois da validação");
      };
      resposta = await rota(org, "POST", `${ctx.processId}/release/consume`, {});
    } finally {
      prototipo.vacateProcessSpot = original;
    }
    assert.equal(falhas, 1, "a falha aconteceu depois da validação do transportador");
    assert.ok(resposta.status >= 400, JSON.stringify(resposta.body));
    assert.equal(JSON.stringify(resposta.body).includes(PLACA), false);
    assert.deepEqual(await retrato(ctx), antes, "resposta de erro = banco igual");
    const depois = await rota(org, "POST", `${ctx.processId}/release/consume`, {});
    assert.equal(depois.status, 200, "sem a falha, o mesmo pedido completa");
  });

  test("release event and audit keep carrier and recipient personal data out", async () => {
    const org = orgs[0]!;
    await limparCadastro();
    await cadastrar(org, "2099-12-31T00:00:00.000Z");
    const ctx = await semear({ org, phone: null, street: null });
    const numeroLocal = "91234-5678";
    const telefone = `(81) ${numeroLocal}`;
    const rua = "Rua das Acácias Sentinela";
    for (const [caminho, corpo] of [
      ["recipient", { recipient_phone: telefone, recipient_street: rua, release_date_informed: "2026-01-02" }],
      ["transport", { transport_mode: "THIRD_PARTY", carrier_plate: PLACA }],
      ["consume", {}],
    ] as const) {
      const resposta = await rota(org, "POST", `${ctx.processId}/release/${caminho}`, corpo);
      assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
    }
    const auditoria = await admin.$queryRaw`SELECT action, metadata FROM audit_logs WHERE tenant_id = ${org.tenantId}::uuid AND entity_id = ${ctx.releaseId}` as Json[];
    assert.ok(auditoria.some((linha) => linha.action === "release.transport_set"), "a declaração de transporte é auditada");
    const eventos = await admin.$queryRaw`SELECT payload FROM custody_events WHERE process_id = ${ctx.processId}::uuid`;
    const outbox = await admin.impoundOutboxEvent.findMany({ where: { process_id: ctx.processId } });
    assert.ok(outbox.length > 0);
    const registro = JSON.stringify([auditoria, eventos, outbox])
      .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\b[0-9a-f]{64}\b/gi, "<id>");
    const telefones = [telefone, telefone.replace(/\D/g, ""), numeroLocal, numeroLocal.replace("-", "")];
    for (const sentinela of [PLACA, ...telefones, rua, "2026-01-02", "Quem Retira"]) {
      assert.equal(registro.includes(sentinela), false, sentinela);
    }
  });

  test("carrier authorization is tenant-isolated under application and NOBYPASSRLS roles", async () => {
    const [a, b, c] = orgs as [Org, Org, Org];
    await limparCadastro();
    const deB = await cadastrar(b, null);
    const ctxA = await semear({ org: a, mode: "THIRD_PARTY" });
    const agora = new Date();
    const { PrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
    for (const org of [a, c]) {
      assert.equal((await repo.findAuthorizedCarrier(org.tenantId, PLACA, agora, "America/Sao_Paulo")).registered, false);
      // Sem a rede da RLS (cliente administrador), o predicado de organização da própria consulta tem de bastar.
      assert.equal((await new PrismaReleaseRepository(admin).findAuthorizedCarrier(org.tenantId, PLACA, agora, "America/Sao_Paulo")).registered, false);
    }
    assert.equal((await repo.findAuthorizedCarrier(b.tenantId, PLACA, agora, "America/Sao_Paulo")).vehicleId, deB);

    const consulta = await rota(a, "GET", `${ctxA.processId}/release/carrier-check?plate=${PLACA}`);
    assert.deepEqual(consulta.body.data, { registered: false, authorized: false, authorizedUntil: null, reason: "not_registered" });
    assert.equal((await rota(b, "GET", `${ctxA.processId}/release/carrier-check?plate=${PLACA}`)).status, 404, "processo de A não existe para B");
    const forjado = await rota(a, "POST", `${ctxA.processId}/release/transport`, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA, tenant_id: b.tenantId });
    assert.equal((forjado.body.data as Json).carrierCheck.registered, false);
    await recusaSemEfeito(ctxA, () => consumir(ctxA, agora), "carrier_not_registered");

    const { withTenantRls } = await import("../src/database/rls.js");
    const semContexto = await runtime.$queryRaw`SELECT (SELECT count(*)::int FROM provider_vehicles) AS veiculos, (SELECT count(*)::int FROM impound_releases) AS liberacoes`;
    assert.deepEqual(semContexto, [{ veiculos: 0, liberacoes: 0 }]);
    const vistos = await withTenantRls(runtime, c.tenantId, (tx: any) => tx.$queryRaw`SELECT tenant_id::text AS t FROM provider_vehicles UNION SELECT tenant_id::text FROM impound_releases`) as Json[];
    assert.ok(vistos.every((linha) => linha.t === c.tenantId));
    const flags = await admin.$queryRaw`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.impound_releases'::regclass`;
    assert.deepEqual(flags, [{ relrowsecurity: true, relforcerowsecurity: true }]);
  });

  test("consume re-resolves a revoked carrier inside the locked transaction", async () => {
    const org = orgs[0]!;
    const agora = new Date("2026-12-28T15:00:00.000Z");
    for (const [revogacao, reason] of [
      [{ is_active: false }, "carrier_not_registered"],
      [{ authorized_until: new Date("2026-12-27T00:00:00.000Z") }, "carrier_authorization_expired"],
    ] as const) {
      await limparCadastro();
      const id = await cadastrar(org, "2026-12-28T00:00:00.000Z");
      const ctx = await semear({ org, mode: "THIRD_PARTY" });
      assert.equal((await repo.findAuthorizedCarrier(org.tenantId, PLACA, agora, "America/Sao_Paulo")).authorized, true, "o serviço resolveu como vigente");
      await admin.providerVehicle.update({ where: { id }, data: revogacao });
      await recusaSemEfeito(ctx, () => consumir(ctx, agora), reason);
      const { liberacao } = await retrato(ctx);
      assert.deepEqual([liberacao.status, liberacao.carrier_vehicle_id, liberacao.carrier_authorized_until], ["AUTHORIZED", null, null]);
    }
  });

  test("carrier authorization date cleared before the transaction blocks release and repair", async () => {
    const org = orgs[0]!;
    const agora = new Date("2026-12-28T15:00:00.000Z");
    relogio(agora.toISOString());
    for (const kind of ["STANDARD", "FOR_REPAIR"] as const) {
      await limparCadastro();
      const id = await cadastrar(org, "2026-12-28T00:00:00.000Z");
      const ctx = await semear({ org, kind, mode: "THIRD_PARTY" });
      assert.equal((await repo.findAuthorizedCarrier(org.tenantId, PLACA, agora, "America/Sao_Paulo")).authorized, true, "o serviço resolveu como vigente");
      await admin.providerVehicle.update({ where: { id }, data: { authorized_until: null } });
      await recusaSemEfeito(ctx, () => (kind === "STANDARD" ? consumir : sairParaReparo)(ctx, agora), "carrier_authorization_missing", kind);

      const antes = await retrato(ctx);
      const recusada = await rota(org, "POST", `${ctx.processId}/release/${kind === "STANDARD" ? "consume" : "for-repair/start"}`, {});
      assert.deepEqual([recusada.status, recusada.body.error],
        [409, { code: "IMPOUND_GUARD_FAILED", reason: "carrier_authorization_missing", message: "Reboque sem autorização cadastrada" }]);
      assert.deepEqual(await retrato(ctx), antes, `${kind}: a rota também não grava nada`);
    }
  });

  test("consume rechecks recipient contact inside the locked transaction", async () => {
    const org = orgs[0]!;
    for (const campo of ["recipient_phone", "recipient_street"] as const) {
      const ctx = await semear({ org });
      assert.ok((await repo.getActiveReleaseView(org.tenantId, ctx.processId)).release.recipientPhone, "o serviço leu o contato completo");
      await admin.impoundRelease.update({ where: { id: ctx.releaseId }, data: { [campo]: null } });
      await recusaSemEfeito(ctx, () => consumir(ctx, new Date()), "recipient_contact_missing", campo);
    }
  });

  test("for-repair exit enforces the answered third-party carrier gate atomically", async () => {
    const org = orgs[0]!;
    const agora = new Date("2026-12-28T15:00:00.000Z");
    await limparCadastro();
    const ausente = await semear({ org, kind: "FOR_REPAIR", mode: "THIRD_PARTY" });
    await recusaSemEfeito(ausente, () => sairParaReparo(ausente, agora), "carrier_not_registered", "ausente");
    await cadastrar(org, null, { ativo: false });
    await recusaSemEfeito(ausente, () => sairParaReparo(ausente, agora), "carrier_not_registered", "inativo");
    await cadastrar(org, "2026-12-27T00:00:00.000Z");
    await recusaSemEfeito(ausente, () => sairParaReparo(ausente, agora), "carrier_authorization_expired", "vencido");
    // Pela rota, a recusa sai do gate do serviço com o mesmo motivo, também sem efeito.
    relogio("2026-12-28T15:00:00.000Z");
    const antes = await retrato(ausente);
    const recusada = await rota(org, "POST", `${ausente.processId}/release/for-repair/start`, {});
    assert.deepEqual([recusada.status, recusada.body.error?.reason], [409, "carrier_authorization_expired"]);
    assert.deepEqual(await retrato(ausente), antes);
    // Vigente libera; conveniado e sem declaração não exigem cadastro; o contato de quem retira não é exigido aqui.
    await cadastrar(org, "2026-12-28T00:00:00.000Z");
    assert.equal((await rota(org, "POST", `${ausente.processId}/release/for-repair/start`, {})).status, 200);
    await limparCadastro();
    for (const mode of ["CONVENIADO", null] as const) {
      const ctx = await semear({ org, kind: "FOR_REPAIR", mode, phone: null, street: null });
      await sairParaReparo(ctx, agora);
      assert.equal((await retrato(ctx)).processo.status, "RELEASED_FOR_REPAIR");
    }
  });

  test("carrier validity follows the yard timezone reread inside the consume transaction", async () => {
    const org = orgs[0]!;
    const bordas: Array<[string | null, string, string]> = [
      ["America/Manaus", "2026-12-29T03:59:59.999Z", "2026-12-29T04:00:00.000Z"],
      ["America/Noronha", "2026-12-29T01:59:59.999Z", "2026-12-29T02:00:00.000Z"],
      [null, "2026-12-29T02:59:59.999Z", "2026-12-29T03:00:00.000Z"],
    ];
    for (const until of FORMAS_28) {
      await limparCadastro();
      await cadastrar(org, until);
      for (const [timezone, ultimo, seguinte] of bordas) {
        for (const kind of ["STANDARD", "FOR_REPAIR"] as const) {
          const rotulo = `${kind} ${timezone ?? "sem pátio"} ${until}`;
          const ctx = await semear({ org, kind, timezone, mode: "THIRD_PARTY" });
          const ato = (iso: string) => (kind === "STANDARD" ? consumir : sairParaReparo)(ctx, new Date(iso));
          await recusaSemEfeito(ctx, () => ato(seguinte), "carrier_authorization_expired", rotulo);
          await ato(ultimo);
          assert.equal((await retrato(ctx)).processo.status, kind === "STANDARD" ? "RELEASED" : "RELEASED_FOR_REPAIR", rotulo);
        }
      }
    }
  });
}
