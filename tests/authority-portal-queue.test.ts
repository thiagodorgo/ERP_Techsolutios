import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { EncryptJWT } from "jose";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createPortalApp } from "../src/portal-app.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import {
  AuthorityPortalQueueService,
  PORTAL_QUEUE_METADATA,
  getMemoryAuthorityPortalQueueRepositoryForTests,
  resetAuthorityPortalQueueRuntimeForTests,
} from "../src/modules/authority/authority-portal-queue.service.js";
import { createCepService } from "../src/modules/registry/geo/cep.service.js";
import { getMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { resetAuthorityCredentialRuntimeForTests } from "../src/modules/authority/authority-credential.service.js";
import { hashPassword, type ScryptParams } from "../src/modules/authority/authority-password.js";
import { AuthorityPortalService } from "../src/modules/authority/authority-portal.service.js";
import {
  getMemoryAuthorityUnitRepository,
  type InMemoryAuthorityUnitRepository,
} from "../src/modules/authority/authority-unit.repository.js";
import { resetAuthorityUnitRuntimeForTests } from "../src/modules/authority/authority-unit.service.js";
import type { AuthorityUnitKind } from "../src/modules/authority/authority-unit.types.js";
import {
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import {
  getMemoryPresentationRepositoryForTests,
  resetPresentationRuntimeForTests,
} from "../src/modules/impound/impound.presentation.service.js";
import type { ImpoundStatus } from "../src/modules/impound/impound.types.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  signAuthoritySession,
  signOwnerSession,
  solveChallenge,
  type AntiAbuseConfig,
} from "../src/modules/portal-shared/index.js";

// B-LEG-M09-02 — filas só-leitura do portal da autoridade (T-003..T-015, T-003a). O escopo é a unidade da
// credencial + descendentes (P-M09-05=C); SEM unidade ⇒ VAZIO (fail-closed); credencial não-ACTIVE para de
// ler na próxima requisição (A-13); respostas/logs seguem a allowlist §2.8.

const LOG_SECRET = "test-queue-log-secret";
const SESSION_SECRET = "test-queue-authority-session-secret";
const OWNER_SECRET = "test-queue-owner-session-secret";
const FAST_PARAMS: ScryptParams = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };

const BASE_ANTI_ABUSE: AntiAbuseConfig = {
  ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
  plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
  readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
  baseDifficulty: 2,
  maxDifficulty: 5,
  failuresPerStep: 1,
  failureWindowMs: 60_000,
};

type Ctx = {
  readonly tenantId: string;
  readonly otherTenantId: string;
  readonly units: InMemoryAuthorityUnitRepository;
  readonly accessLog: InMemoryPortalAccessLogRepository;
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
};

async function seedUnit(ctx: Pick<Ctx, "tenantId" | "units">, kind: AuthorityUnitKind, name: string, parentUnitId: string | null = null, tenantId?: string): Promise<string> {
  const unit = await ctx.units.create({
    tenantId: tenantId ?? ctx.tenantId,
    kind,
    name,
    parentUnitId,
    defaultYardId: null,
    createdBy: null,
  });
  return unit.id;
}

async function seedCredential(ctx: Pick<Ctx, "tenantId">, opts: { authorityUnitId?: string | null; status?: "ACTIVE" | "SUSPENDED" | "REVOKED"; password?: string; tenantId?: string } = {}): Promise<{ id: string; username: string; password: string; session: string }> {
  const credentials = getMemoryAuthorityCredentialRepository();
  const tenantId = opts.tenantId ?? ctx.tenantId;
  const username = `cred-${randomUUID().slice(0, 8)}`;
  const password = opts.password ?? `senha-${randomUUID().slice(0, 8)}`;
  const created = await credentials.create({
    tenantId,
    authorityName: "Órgão de Teste",
    username,
    passwordHash: await hashPassword(password, FAST_PARAMS),
    createdBy: null,
    authorityUnitId: opts.authorityUnitId ?? null,
  });
  if (opts.status && opts.status !== "ACTIVE") await credentials.updateStatus(tenantId, created.id, opts.status);
  const session = await signAuthoritySession({ credentialId: created.id }, { secret: SESSION_SECRET });
  return { id: created.id, username, password, session };
}

function seedProcess(ctx: Pick<Ctx, "tenantId">, opts: { status: ImpoundStatus; unitId?: string | null; plate?: string; tenantId?: string; sensitive?: boolean }): string {
  const impound = getMemoryImpoundRepositoryForTests();
  const tenantId = opts.tenantId ?? ctx.tenantId;
  const now = new Date();
  const processId = randomUUID();
  const serviceOrderId = randomUUID();
  impound.seedProcessForTests({
    id: processId,
    tenantId,
    serviceOrderId,
    vehiclePlate: opts.plate ?? `TST${Math.floor(1000 + Math.random() * 9000)}`,
    vehicleUnidentified: false,
    ...(opts.sensitive
      ? { vehicleChassis: "CHASSI-SENSIVEL-9X7", vehicleRenavam: "98765432101", ownerName: "MARIA PROPRIETARIA SENSIVEL", ownerStreet: "Rua Secreta", vehicleBrand: "Fiat", vehicleModel: "Uno", yardId: randomUUID() }
      : { vehicleBrand: "Fiat", vehicleModel: "Uno" }),
    profileId: randomUUID(),
    status: opts.status,
    originAuthority: "Autoridade de teste",
    enteredAt: now,
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
  });
  if (opts.unitId) getMemoryAuthorityPortalQueueRepositoryForTests().linkServiceOrderToUnit(serviceOrderId, opts.unitId);
  return processId;
}

async function seedPresentation(ctx: Pick<Ctx, "tenantId">, processId: string, dueAt: Date): Promise<string> {
  const presentations = getMemoryPresentationRepositoryForTests();
  const releaseId = randomUUID();
  presentations.registerForRepairReleaseForTests({
    id: releaseId,
    tenantId: ctx.tenantId,
    processId,
    kind: "FOR_REPAIR",
    status: "AUTHORIZED",
    repairDeadline: dueAt,
  });
  const created = await presentations.createFromForRepairRelease({ tenantId: ctx.tenantId, processId });
  return created.id;
}

// Provedor de CEP dublado: nada sai para a internet.
const cepService = createCepService({
  lookup: async (cep) =>
    cep === "01001000"
      ? { status: "found", address: { cep: "01001-000", logradouro: "Praça da Sé", complemento: "", bairro: "Sé", cidade: "São Paulo", uf: "SP", ibge: "3550308" } }
      : { status: cep === "99999999" ? "not_found" : "unavailable" },
});

async function setup(): Promise<Ctx> {
  resetImpoundRuntimeForTests();
  resetPresentationRuntimeForTests();
  resetAuthorityCredentialRuntimeForTests();
  resetAuthorityUnitRuntimeForTests();
  resetAuthorityPortalQueueRuntimeForTests();
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const units = getMemoryAuthorityUnitRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const service = new AuthorityPortalQueueService({
    tenantId,
    credentials: getMemoryAuthorityCredentialRepository(),
    units,
    queue: getMemoryAuthorityPortalQueueRepositoryForTests(),
    accessLog,
    antiAbuse: new AntiAbuse(BASE_ANTI_ABUSE),
    logSecret: LOG_SECRET,
    sessionSecret: SESSION_SECRET,
    minLatencyMs: 0,
  });
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, async () => service, undefined, undefined, undefined, async () => cepService);
  const server: Server = createPortalApp({ authorityRouter: router }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    tenantId,
    otherTenantId,
    units,
    accessLog,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function get(ctx: Ctx, path: string, session?: string): Promise<{ status: number; text: string; json: () => unknown }> {
  const response = await fetch(`${ctx.baseUrl}/portal/v1/authority${path}`, {
    headers: session ? { authorization: `Bearer ${session}` } : {},
  });
  const text = await response.text();
  return { status: response.status, text, json: () => JSON.parse(text) as unknown };
}


type QueueBody = { data: { items: Array<Record<string, unknown>>; total: number; limit: number; offset: number } };
type QueuesBody = { data: { queues: Array<{ id: string; label: string; endpoint: string }> } };
type DashboardBody = { data: { queues: Array<{ id: string; label: string; endpoint: string; count: number }> } };

test("T-003 fila Em Pátio escopada: vê a unidade + filhas; NÃO vê outra unidade nem outro tenant", async () => {
  const ctx = await setup();
  try {
    const unitX = await seedUnit(ctx, "ORGAO", "Órgão X");
    const unitY = await seedUnit(ctx, "DELEGACIA", "Delegacia Y (filha de X)", unitX);
    const unitZ = await seedUnit(ctx, "ORGAO", "Órgão Z");
    const p1 = seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unitX, plate: "AAA1A11", sensitive: true });
    const p2 = seedProcess(ctx, { status: "RECEPTION", unitId: unitY, plate: "BBB2B22" });
    const p3 = seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unitZ, plate: "CCC3C33" });
    const p4 = seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unitX, plate: "DDD4D44", tenantId: ctx.otherTenantId });

    const cred = await seedCredential(ctx, { authorityUnitId: unitX });
    const res = await get(ctx, "/impound-queue", cred.session);
    assert.equal(res.status, 200);
    const body = res.json() as QueueBody;
    const ids = body.data.items.map((item) => item.processId);
    assert.deepEqual(ids.sort(), [p1, p2].sort(), "X vê os próprios + os das FILHAS (Y)");
    assert.equal(ids.includes(p3), false, "unidade alheia Z fora do escopo");
    assert.equal(ids.includes(p4), false, "processo de OUTRO tenant invisível");
    assert.equal(body.data.total, 2);
    assert.equal(body.data.limit, 20, "paginação default limit=20");
    assert.equal(body.data.offset, 0);
    const primeira = body.data.items.find((item) => item.processId === p1)!;
    assert.equal(primeira.vehiclePlate, "AAA1A11", "placa é o objeto da fila (permitida)");
    assert.equal(primeira.status, "ACTIVE_CUSTODY");

    // T-015 — allowlist da RESPOSTA e do LOG (medidos junto: mesmo corpo de prova).
    assert.equal(res.text.includes("tenant_id"), false, "resposta nunca carrega tenant_id");
    assert.equal(res.text.includes("tenantId"), false);
    assert.equal(res.text.includes(ctx.tenantId), false, "nem o valor do tenant vaza");
    assert.equal(res.text.includes("MARIA PROPRIETARIA SENSIVEL"), false, "PII do proprietário NUNCA sai");
    assert.equal(res.text.includes("CHASSI-SENSIVEL-9X7"), false, "chassi fora da allowlist");
    assert.equal(res.text.includes("98765432101"), false, "Renavam fora da allowlist");
    assert.equal(res.text.includes("Rua Secreta"), false);
    assert.equal(res.text.toLowerCase().includes("base64"), false);
    assert.equal(res.text.includes("storageKey"), false);
    assert.equal(res.text.includes("bucket"), false);
    const logged = ctx.accessLog.readForTests().filter((row) => row.action === "QUEUE_LISTED");
    assert.ok(logged.length >= 1, "leitura registrada no PortalAccessLog");
    const logBlob = JSON.stringify(logged);
    assert.equal(logBlob.includes("AAA1A11"), false, "log NUNCA carrega placa");
    assert.equal(logBlob.includes(unitX), false, "log NUNCA carrega unitId");
    assert.equal(logBlob.includes(cred.id), false, "log só credKey (HMAC), nunca credentialId cru");
    for (const row of logged) {
      assert.equal(row.outcome, "AUTHORIZED");
      assert.ok(row.queryFingerprint && row.queryFingerprint.length > 0, "credKey presente");
      assert.ok(row.ipHash && row.ipHash.length > 0, "ipHash presente");
      assert.equal(row.processId, undefined, "process_id NULL nas filas (nunca a OS/processo)");
    }
  } finally {
    await ctx.close();
  }
});

test("T-003a GET /queues: metadados das 5 filas + dashboard; sem unidade → vazio; suspensa → 401", async () => {
  const ctx = await setup();
  try {
    const unitX = await seedUnit(ctx, "ORGAO", "Órgão X");
    const ativa = await seedCredential(ctx, { authorityUnitId: unitX });
    const res = await get(ctx, "/queues", ativa.session);
    assert.equal(res.status, 200);
    const body = res.json() as QueuesBody;
    assert.equal(body.data.queues.length, 6, "5 filas + dashboard (E1)");
    for (const queue of body.data.queues) {
      assert.ok(queue.id && queue.label && queue.endpoint, "cada entrada tem id, label e endpoint");
      assert.match(queue.endpoint, /^\/portal\/v1\/authority\//, "endpoint relativo à base do portal");
    }
    assert.deepEqual(
      body.data.queues.map((queue) => queue.id),
      PORTAL_QUEUE_METADATA.map((queue) => queue.id),
    );

    // Sem unidade vinculada → array VAZIO (fail-closed; MU-04a endurece aqui).
    const semUnidade = await seedCredential(ctx, { authorityUnitId: null });
    const vazia = await get(ctx, "/queues", semUnidade.session);
    assert.equal(vazia.status, 200);
    assert.deepEqual((vazia.json() as QueuesBody).data.queues, []);

    // Credencial suspensa → 401 uniforme.
    const suspensa = await seedCredential(ctx, { authorityUnitId: unitX, status: "SUSPENDED" });
    assert.equal((await get(ctx, "/queues", suspensa.session)).status, 401);
  } finally {
    await ctx.close();
  }
});

test("T-004 recursão pai→filhos: duas credenciais da mesma unidade veem o mesmo conjunto; pai vê filhas; filha NÃO vê o pai", async () => {
  const ctx = await setup();
  try {
    const unitPai = await seedUnit(ctx, "ORGAO", "Órgão Pai");
    const unitFilha = await seedUnit(ctx, "DELEGACIA", "Delegacia Filha", unitPai);
    const pDoPai = seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unitPai, plate: "PPP1P01" });
    const pDaFilha = seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unitFilha, plate: "FFF1F01" });

    const credPai1 = await seedCredential(ctx, { authorityUnitId: unitPai });
    const credPai2 = await seedCredential(ctx, { authorityUnitId: unitPai });
    const credFilha = await seedCredential(ctx, { authorityUnitId: unitFilha });

    const doPai1 = ((await get(ctx, "/impound-queue", credPai1.session)).json() as QueueBody).data.items.map((i) => i.processId).sort();
    const doPai2 = ((await get(ctx, "/impound-queue", credPai2.session)).json() as QueueBody).data.items.map((i) => i.processId).sort();
    assert.deepEqual(doPai1, doPai2, "mesma unidade ⇒ mesmo conjunto");
    assert.deepEqual(doPai1, [pDoPai, pDaFilha].sort(), "credencial do PAI vê os das FILHAS");

    const daFilha = ((await get(ctx, "/impound-queue", credFilha.session)).json() as QueueBody).data.items.map((i) => i.processId);
    assert.deepEqual(daFilha, [pDaFilha], "credencial da FILHA NÃO vê os do PAI (recursão só desce)");
  } finally {
    await ctx.close();
  }
});

test("T-005/T-006/T-007 partição exclusiva: Liberados, Outros Destinos e Oficial de Justiça só trazem os seus estados", async () => {
  const ctx = await setup();
  try {
    const unit = await seedUnit(ctx, "ORGAO", "Órgão Único");
    const liberado = seedProcess(ctx, { status: "RELEASED", unitId: unit });
    const reparo = seedProcess(ctx, { status: "RELEASED_FOR_REPAIR", unitId: unit });
    const fechado = seedProcess(ctx, { status: "CLOSED", unitId: unit });
    const reciclado = seedProcess(ctx, { status: "DIRECT_RECYCLING", unitId: unit });
    const leilaoFechado = seedProcess(ctx, { status: "AUCTION_CLOSED", unitId: unit });
    const judicial = seedProcess(ctx, { status: "JUDICIAL_HOLD", unitId: unit });
    const custodia = seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unit });
    const lotado = seedProcess(ctx, { status: "LOTTED", unitId: unit });
    const cred = await seedCredential(ctx, { authorityUnitId: unit });

    const ids = async (path: string): Promise<string[]> =>
      ((await get(ctx, path, cred.session)).json() as QueueBody).data.items.map((i) => i.processId).sort();

    // T-005 — Liberados.
    assert.deepEqual(await ids("/released"), [liberado, reparo].sort(), "só RELEASED/RELEASED_FOR_REPAIR");
    // T-006 — Outros Destinos.
    assert.deepEqual(await ids("/other-destinations"), [fechado, reciclado, leilaoFechado].sort(), "só CLOSED/DIRECT_RECYCLING/AUCTION_CLOSED");
    // T-007 — Oficial de Justiça.
    assert.deepEqual(await ids("/official-justice"), [judicial], "só JUDICIAL_HOLD");
    // Em Pátio: permanência física sem fila própria.
    assert.deepEqual(await ids("/impound-queue"), [custodia, lotado].sort(), "Em Pátio exclui as filas próprias");
  } finally {
    await ctx.close();
  }
});

test("T-008 Veículos a Apresentar: pendências (OPEN/OVERDUE por due_at) dos processos do escopo", async () => {
  const ctx = await setup();
  try {
    const unit = await seedUnit(ctx, "ORGAO", "Órgão X");
    const unitAlheia = await seedUnit(ctx, "ORGAO", "Órgão Z");
    const futuro = new Date(Date.now() + 48 * 3_600_000);
    const passado = new Date(Date.now() - 48 * 3_600_000);
    const pAberto = seedProcess(ctx, { status: "RELEASED_FOR_REPAIR", unitId: unit, plate: "ABE1R01" });
    const pVencido = seedProcess(ctx, { status: "RELEASED_FOR_REPAIR", unitId: unit, plate: "VCE1D01" });
    const pFora = seedProcess(ctx, { status: "RELEASED_FOR_REPAIR", unitId: unitAlheia, plate: "FOR1A01" });
    const aberto = await seedPresentation(ctx, pAberto, futuro);
    const vencido = await seedPresentation(ctx, pVencido, passado);
    await seedPresentation(ctx, pFora, futuro);

    const cred = await seedCredential(ctx, { authorityUnitId: unit });
    const res = await get(ctx, "/presentations", cred.session);
    assert.equal(res.status, 200);
    const body = res.json() as { data: { items: Array<{ presentationId: string; processId: string; vehiclePlate: string; dueAt: string; state: string }>; total: number } };
    assert.equal(body.data.total, 2, "pendência de fora do escopo não aparece");
    const porId = new Map(body.data.items.map((item) => [item.presentationId, item]));
    assert.equal(porId.get(aberto)?.state, "OPEN", "due_at futuro → OPEN");
    assert.equal(porId.get(vencido)?.state, "OVERDUE", "due_at passado → OVERDUE");
    assert.equal(porId.get(aberto)?.vehiclePlate, "ABE1R01");
    assert.equal(porId.get(aberto)?.processId, pAberto);
    assert.equal(res.text.includes("tenant_id"), false);
    assert.equal(res.text.includes(ctx.tenantId), false);
  } finally {
    await ctx.close();
  }
});

test("T-009 dashboard: contadores batem byte-a-byte com o total das 5 filas escopadas", async () => {
  const ctx = await setup();
  try {
    const unit = await seedUnit(ctx, "ORGAO", "Órgão X");
    const unitFilha = await seedUnit(ctx, "UOP", "UOP Filha", unit);
    const unitAlheia = await seedUnit(ctx, "ORGAO", "Órgão Z");
    // Mistura dentro e fora do escopo.
    seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unit });
    seedProcess(ctx, { status: "RECEPTION", unitId: unitFilha });
    seedProcess(ctx, { status: "AUCTIONED", unitId: unit });
    seedProcess(ctx, { status: "RELEASED", unitId: unit });
    seedProcess(ctx, { status: "RELEASED_FOR_REPAIR", unitId: unitFilha });
    seedProcess(ctx, { status: "CLOSED", unitId: unit });
    seedProcess(ctx, { status: "JUDICIAL_HOLD", unitId: unit });
    seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unitAlheia });
    const comApresentacao = seedProcess(ctx, { status: "RELEASED_FOR_REPAIR", unitId: unit });
    await seedPresentation(ctx, comApresentacao, new Date(Date.now() + 3_600_000));

    const cred = await seedCredential(ctx, { authorityUnitId: unit });
    const filas: Record<string, number> = {};
    for (const path of ["impound-queue", "released", "other-destinations", "official-justice", "presentations"]) {
      const body = (await get(ctx, `/${path}`, cred.session)).json() as QueueBody;
      filas[path] = body.data.total;
    }
    const dash = (await get(ctx, "/dashboard", cred.session)).json() as DashboardBody;
    assert.equal(dash.data.queues.length, 5, "4 filas de estados + apresentações");
    const porId = new Map(dash.data.queues.map((entry) => [entry.id, entry.count]));
    assert.equal(porId.get("impound-queue"), filas["impound-queue"]);
    assert.equal(porId.get("released"), filas["released"]);
    assert.equal(porId.get("other-destinations"), filas["other-destinations"]);
    assert.equal(porId.get("official-justice"), filas["official-justice"]);
    assert.equal(porId.get("presentations"), filas["presentations"]);
    assert.equal(porId.get("impound-queue"), 3, "escopo inclui a filha; a unidade alheia não");
    assert.equal(porId.get("released"), 3, "RELEASED + os 2 RELEASED_FOR_REPAIR do escopo");
    assert.equal(porId.get("other-destinations"), 1);
    assert.equal(porId.get("official-justice"), 1);
    assert.equal(porId.get("presentations"), 1);
    const logged = ctx.accessLog.readForTests().filter((row) => row.action === "DASHBOARD_VIEWED");
    assert.equal(logged.length, 1, "dashboard registrado como DASHBOARD_VIEWED");
    assert.equal(logged[0].outcome, "AUTHORIZED");
  } finally {
    await ctx.close();
  }
});

test("T-010 sem unidade = VAZIO (fail-closed): fila vazia, dashboard zerado e /queues vazio — nunca a organização", async () => {
  const ctx = await setup();
  try {
    const unit = await seedUnit(ctx, "ORGAO", "Órgão X");
    // Dados QUE EXISTIRIAM se o escopo vazasse para a organização inteira:
    seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unit, plate: "ORG1W01" });
    seedProcess(ctx, { status: "RELEASED", unitId: unit, plate: "ORG1W02" });

    // (a) credencial SEM unidade vinculada.
    const semUnidade = await seedCredential(ctx, { authorityUnitId: null });
    const fila = await get(ctx, "/impound-queue", semUnidade.session);
    assert.equal(fila.status, 200);
    const filaBody = fila.json() as QueueBody;
    assert.deepEqual(filaBody.data.items, [], "fila VAZIA");
    assert.equal(filaBody.data.total, 0);
    const dash = (await get(ctx, "/dashboard", semUnidade.session)).json() as DashboardBody;
    for (const entry of dash.data.queues) assert.equal(entry.count, 0, "dashboard zerado");
    const queues = (await get(ctx, "/queues", semUnidade.session)).json() as QueuesBody;
    assert.deepEqual(queues.data.queues, [], "/queues vazio (E1, MU-04a)");
    // A leitura AUTORIZADA continua logada (a credencial é válida; o escopo é que é vazio).
    const logged = ctx.accessLog.readForTests().filter((row) => row.action === "QUEUE_LISTED" && row.outcome === "AUTHORIZED");
    assert.ok(logged.length >= 1);

    // (b) credencial com unidade de OUTRO tenant (invisível sob o binding) → mesmo vazio.
    const unitEstrangeira = await seedUnit(ctx, "ORGAO", "Órgão Estrangeiro", null, ctx.otherTenantId);
    const credEstrangeira = await seedCredential(ctx, { authorityUnitId: unitEstrangeira });
    const filaEstrangeira = (await get(ctx, "/impound-queue", credEstrangeira.session)).json() as QueueBody;
    assert.deepEqual(filaEstrangeira.data.items, [], "raiz de outro tenant ⇒ escopo VAZIO");
    assert.equal(filaEstrangeira.data.total, 0);
  } finally {
    await ctx.close();
  }
});

test("T-011 sessão JÁ EMITIDA para de ler na próxima requisição: suspendeu/revogou → 401 uniforme", async () => {
  const ctx = await setup();
  try {
    const unit = await seedUnit(ctx, "ORGAO", "Órgão X");
    seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unit });
    const cred = await seedCredential(ctx, { authorityUnitId: unit });

    const antes = await get(ctx, "/impound-queue", cred.session);
    assert.equal(antes.status, 200, "com credencial ACTIVE a sessão lê");

    const credentials = getMemoryAuthorityCredentialRepository();
    await credentials.updateStatus(ctx.tenantId, cred.id, "SUSPENDED");
    const suspensa = await get(ctx, "/impound-queue", cred.session);
    assert.equal(suspensa.status, 401, "guarda POR-REQUISIÇÃO: suspensa → 401 na hora");
    const corpo = suspensa.json() as { error: { code: string; message: string } };
    assert.equal(corpo.error.code, "SESSION_INVALID");

    await credentials.updateStatus(ctx.tenantId, cred.id, "REVOKED");
    const revogada = await get(ctx, "/dashboard", cred.session);
    assert.equal(revogada.status, 401);
    assert.deepEqual(revogada.json(), suspensa.json(), "401 UNIFORME (sem oráculo de motivo)");

    // Sessão sem token e token lixo → mesmo corpo 401.
    assert.deepEqual((await get(ctx, "/impound-queue")).json(), suspensa.json());
    assert.deepEqual((await get(ctx, "/impound-queue", "token-lixo")).json(), suspensa.json());
    const invalidas = ctx.accessLog.readForTests().filter((row) => row.outcome === "SESSION_INVALID");
    assert.ok(invalidas.length >= 3, "cada recusa vira linha SESSION_INVALID");
  } finally {
    await ctx.close();
  }
});

test("T-012 login de suspensa/revogada → desfecho uniforme (sem oráculo); ativa → {session, authorityName}", async () => {
  const ctx = await setup();
  try {
    const credentials = getMemoryAuthorityCredentialRepository();
    const accessLog = new InMemoryPortalAccessLogRepository();
    const loginService = new AuthorityPortalService({
      tenantId: ctx.tenantId,
      credentials,
      accessLog,
      antiAbuse: new AntiAbuse(BASE_ANTI_ABUSE),
      challengeStore: new InMemoryChallengeStore(),
      logSecret: LOG_SECRET,
      sessionSecret: SESSION_SECRET,
      minLatencyMs: 0,
      challengeTtlMs: 120_000,
      lockThreshold: 5,
      lockDurationMs: 15 * 60 * 1000,
    });
    const attempt = async (username: string, password: string) => {
      const issued = await loginService.challenge({ ip: "203.0.113.9" });
      assert.equal(issued.kind, "issued");
      if (issued.kind !== "issued") throw new Error("unreachable");
      const solution = solveChallenge(issued.challenge.salt, issued.challenge.difficulty);
      return loginService.login({
        username,
        password,
        challengeId: issued.challenge.challengeId,
        solution,
        ip: "203.0.113.9",
      });
    };

    const senha = "senha-correta-da-autoridade";
    const ativa = await seedCredential(ctx, { authorityUnitId: null, password: senha });
    const suspensa = await seedCredential(ctx, { authorityUnitId: null, password: senha, status: "SUSPENDED" });
    const revogada = await seedCredential(ctx, { authorityUnitId: null, password: senha, status: "REVOKED" });

    // SENHA CERTA em credencial suspensa/revogada ≡ senha ERRADA em credencial ativa: o mesmo desfecho.
    assert.equal((await attempt(suspensa.username, senha)).kind, "invalid", "suspensa não loga (MU-08 → vermelho)");
    assert.equal((await attempt(revogada.username, senha)).kind, "invalid", "revogada não loga");
    assert.equal((await attempt(ativa.username, "senha-errada-qualquer")).kind, "invalid", "senha errada");

    // Ativa + senha correta → authenticated; a resposta é SÓ {session, authorityName} (T-016, lado login).
    const ok = await attempt(ativa.username, senha);
    assert.equal(ok.kind, "authenticated");
    if (ok.kind !== "authenticated") throw new Error("unreachable");
    assert.deepEqual(Object.keys(ok.response).sort(), ["authorityName", "locationNoticeRequired", "session"], "allowlist da resposta pública");
    assert.equal(ok.response.authorityName, "Órgão de Teste");

    // A trilha interna distingue (CREDENTIAL_INVALID × LOCKED × ...), mas SÓ no log — nunca na resposta.
    const logins = accessLog.readForTests().filter((row) => row.action === "LOGIN");
    assert.ok(logins.some((row) => row.outcome === "CREDENTIAL_INVALID"), "desfecho interno registrado");
    assert.ok(logins.some((row) => row.outcome === "AUTHENTICATED"));
  } finally {
    await ctx.close();
  }
});

test("T-013 token ERP/owner não passa: JWE owner (audience errada), secret errado e Bearer lixo → 401", async () => {
  const ctx = await setup();
  try {
    const unit = await seedUnit(ctx, "ORGAO", "Órgão X");
    seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unit });
    const cred = await seedCredential(ctx, { authorityUnitId: unit });

    // Sessão OWNER (audience erp-owner-portal) — mesmo shape JWE, audience/secret diferentes → 401 (MU-17).
    const ownerToken = await signOwnerSession({ processId: randomUUID() }, { secret: OWNER_SECRET });
    assert.equal((await get(ctx, "/impound-queue", ownerToken)).status, 401);
    // JWE owner com o MESMO secret da authority (payload owner): recusada por audience + claim shape.
    const ownerMesmoSecret = await signOwnerSession({ processId: randomUUID() }, { secret: SESSION_SECRET });
    assert.equal((await get(ctx, "/impound-queue", ownerMesmoSecret)).status, 401);

    // FORJA HÍBRIDA: audience do portal do OWNER + claim credential_id da authority + secret da authority.
    // Aqui a AUDIENCE é a ÚNICA fronteira que resta — é este caso que mata MU-17 (verifyAuthoritySession
    // aceitar erp-owner-portal) por NOME: sem a checagem de audience, o token vira sessão válida (200).
    const hybridKey = createHash("sha256").update(SESSION_SECRET, "utf8").digest();
    const ownerAudienceComCredencial = await new EncryptJWT({ credential_id: cred.id })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setIssuedAt()
      .setExpirationTime("+5m")
      .setIssuer("erp-portal")
      .setAudience("erp-owner-portal")
      .encrypt(hybridKey);
    assert.equal((await get(ctx, "/impound-queue", ownerAudienceComCredencial)).status, 401);

    // JWE authority assinado com o SECRET DO OWNER (fronteira dupla: audience + secret próprio) → 401.
    const secretErrado = await signAuthoritySession({ credentialId: cred.id }, { secret: OWNER_SECRET });
    assert.equal((await get(ctx, "/impound-queue", secretErrado)).status, 401);

    // Bearer Cognito/ERP fictício → 401.
    assert.equal((await get(ctx, "/impound-queue", "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJlcnAifQ.assinatura-falsa")).status, 401);

    // Só o JWE authority legítimo passa.
    assert.equal((await get(ctx, "/impound-queue", cred.session)).status, 200);
  } finally {
    await ctx.close();
  }
});

test("T-014 tenant/id do corpo ou query são IGNORADOS: o escopo vem da sessão + binding de deploy", async () => {
  const ctx = await setup();
  try {
    const unit = await seedUnit(ctx, "ORGAO", "Órgão X");
    const unitAlheia = await seedUnit(ctx, "ORGAO", "Órgão Z");
    const doEscopo = seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unit, plate: "MNE1R01" });
    seedProcess(ctx, { status: "ACTIVE_CUSTODY", unitId: unitAlheia, plate: "ALH1E01" });
    const cred = await seedCredential(ctx, { authorityUnitId: unit });

    // Query tentando trocar o tenant, alargar a unidade ou o escopo → tudo ignorado.
    const spoof = `/impound-queue?tenant_id=${ctx.otherTenantId}&authority_unit_id=${unitAlheia}&unitId=${unitAlheia}&credential_id=${randomUUID()}`;
    const res = await get(ctx, spoof, cred.session);
    assert.equal(res.status, 200);
    const body = res.json() as QueueBody;
    assert.deepEqual(body.data.items.map((item) => item.processId), [doEscopo], "só o escopo da SESSÃO");
    assert.equal(res.text.includes(ctx.otherTenantId), false, "tenant alheio não vaza nem ecoa");

    // Corpo em GET: o próprio cliente HTTP (undici) proíbe — a superfície de spoof é só a query, já
    // ignorada acima (o serviço lê tenant do binding e unidade da SESSÃO; anti-spoof estrutural).
    const comLimite = (await get(ctx, "/impound-queue?limit=5", cred.session)).json() as QueueBody;
    assert.deepEqual(comLimite.data.items.map((item) => item.processId), [doEscopo]);
    assert.equal(comLimite.data.limit, 5, "paginação da query respeitada (limit)");

    // Paginação: limit=1 devolve 1 item e o total completo.
    const paginada = (await get(ctx, "/impound-queue?limit=1&offset=0", cred.session)).json() as QueueBody;
    assert.equal(paginada.data.items.length, 1);
    // limit fora do intervalo → 400 genérico.
    assert.equal((await get(ctx, "/impound-queue?limit=0", cred.session)).status, 400);
    assert.equal((await get(ctx, "/impound-queue?limit=101", cred.session)).status, 400);
    assert.equal((await get(ctx, "/impound-queue?offset=-1", cred.session)).status, 400);
  } finally {
    await ctx.close();
  }
});

test("CEP no portal: com sessão preenche o local do pedido; sem sessão ou suspensa é 401", async () => {
  const ctx = await setup();
  try {
    const unitX = await seedUnit(ctx, "ORGAO", "Órgão X");
    const ativa = await seedCredential(ctx, { authorityUnitId: unitX });
    const found = await get(ctx, "/cep/01001-000", ativa.session);
    assert.equal(found.status, 200);
    assert.equal((found.json() as { data: { logradouro: string } }).data.logradouro, "Praça da Sé");
    assert.equal((await get(ctx, "/cep/99999999", ativa.session)).status, 404);
    assert.equal((await get(ctx, "/cep/11111111", ativa.session)).status, 503);
    assert.equal((await get(ctx, "/cep/123", ativa.session)).status, 400);
    const suspensa = await seedCredential(ctx, { authorityUnitId: unitX, status: "SUSPENDED" });
    assert.equal((await get(ctx, "/cep/01001000", suspensa.session)).status, 401);
    assert.equal((await get(ctx, "/cep/01001000")).status, 401);
  } finally {
    await ctx.close();
  }
});
