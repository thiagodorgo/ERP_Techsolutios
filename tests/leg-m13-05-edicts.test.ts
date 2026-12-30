import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createApp } from "../src/app.js";
import { attachAuthenticatedActor } from "../src/modules/auth/index.js";
import { installFinalErrorHandler } from "../src/infra/http/final-error-handler.js";
import { createReportRouter } from "../src/modules/reports/report.routes.js";
import { createPortalApp } from "../src/portal-app.js";
import { BUSINESS_TIMEZONE } from "../src/config/business-time.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityReportService } from "../src/modules/authority/authority-report.service.js";
import { getMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { resetAuthorityCredentialRuntimeForTests } from "../src/modules/authority/authority-credential.service.js";
import { hashPassword, type ScryptParams } from "../src/modules/authority/authority-password.js";
import { getMemoryAuthorityUnitRepository, type InMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { resetAuthorityUnitRuntimeForTests } from "../src/modules/authority/authority-unit.service.js";
import type { AuthorityUnitKind } from "../src/modules/authority/authority-unit.types.js";
import { AntiAbuse, InMemoryPortalAccessLogRepository, signAuthoritySession, type AntiAbuseConfig } from "../src/modules/portal-shared/index.js";
import {
  createMemoryNotificationEdictService,
  getMemoryNotificationEdictRepositoryForTests,
  NotificationEdictService,
  resetNotificationEdictRuntimeForTests,
} from "../src/modules/reports/notification-edict.service.js";
import type { NotificationEdictHistoricoSeed, NotificationEdictVivoSeed } from "../src/modules/reports/notification-edict.repository.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { civilMonthRangeUtc } from "../src/modules/reports/report.validators.js";
import { resetTenantSettingRuntimeForTests } from "../src/modules/tenant-settings/tenant-setting.service.js";

// B-LEG-M13-05a — edital mensal e documento (fatia 05a, memória). Cobre o contrato de leitura PURA nos dois
// braços (ERP com reports:read/export e impound:notice_edict + portal com JWE+ACTIVE+unidade): permissões (T-ED-01), janela do mês
// civil semiaberta (T-ED-02), tipo fixo COMPLEMENTARY_EDICT + quatro estados (T-ED-03), lista≡documento com
// default DUE e credor (T-ED-04), documento inerte/escapado (T-ED-05), allowlist sem campos proibidos
// (T-ED-06), autorização do portal (T-ED-07) e escopo unidade+descendentes (T-ED-08).

const ERP_TENANT = "11111111-1111-4111-8111-111111111111";
const ERP_USER = "33333333-3333-4333-8333-333333333333";
const MONTH = "2026-11";

const LOG_SECRET = "test-edict-log-secret";
const SESSION_SECRET = "test-edict-authority-session-secret";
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

let vivoSeq = 0;
let historicoSeq = 0;

function vivo(overrides: Partial<NotificationEdictVivoSeed> = {}): NotificationEdictVivoSeed {
  vivoSeq += 1;
  return {
    processId: randomUUID(),
    drv: `DRV-${vivoSeq}`,
    ownerName: `Proprietário ${vivoSeq}`,
    creditorName: `Credor ${vivoSeq}`,
    plate: `AAA${vivoSeq}A${vivoSeq}`,
    chassis: `CHASSI-${vivoSeq}`,
    brand: "Fiat",
    model: "Uno",
    color: "Prata",
    dueAt: new Date("2026-11-15T12:00:00.000Z"),
    status: "DUE",
    channel: "EDICT",
    ...overrides,
  };
}

function historico(overrides: Partial<NotificationEdictHistoricoSeed> = {}): NotificationEdictHistoricoSeed {
  historicoSeq += 1;
  return {
    drv: `HDRV-${historicoSeq}`,
    ownerName: `HProp ${historicoSeq}`,
    plate: `HPL${historicoSeq}`,
    chassis: `HCH-${historicoSeq}`,
    brand: "Ford",
    model: "Ka",
    color: "Branco",
    dueAt: new Date("2026-11-10T12:00:00.000Z"),
    deletionMark: "N",
    ...overrides,
  };
}

function actor(): ReportActor {
  return { tenantId: ERP_TENANT, userId: ERP_USER, roles: ["manager"], permissions: ["reports:read"], explicitPermissions: true };
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

async function erpApp(t: { after: (fn: () => void) => void }): Promise<{ base: string; headers: Record<string, string> }> {
  resetNotificationEdictRuntimeForTests();
  resetTenantSettingRuntimeForTests();
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  t.after(() => void close(server));
  const base = await listen(server);
  return { base, headers: { "x-tenant-id": ERP_TENANT, "x-user-id": ERP_USER, "x-role": "manager" } };
}

type PortalCtx = {
  readonly tenantId: string;
  readonly otherTenantId: string;
  readonly units: InMemoryAuthorityUnitRepository;
  readonly baseUrl: string;
};

async function portalHarness(t: { after: (fn: () => void) => void }): Promise<PortalCtx> {
  resetNotificationEdictRuntimeForTests();
  resetAuthorityCredentialRuntimeForTests();
  resetAuthorityUnitRuntimeForTests();
  resetTenantSettingRuntimeForTests();
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const units = getMemoryAuthorityUnitRepository();
  const service = new AuthorityReportService({
    tenantId,
    credentials: getMemoryAuthorityCredentialRepository(),
    units,
    accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(BASE_ANTI_ABUSE),
    logSecret: LOG_SECRET,
    sessionSecret: SESSION_SECRET,
    minLatencyMs: 0,
    edicts: createMemoryNotificationEdictService(),
  });
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, undefined, async () => service);
  const server: Server = createPortalApp({ authorityRouter: router }).listen(0);
  t.after(() => void close(server));
  const baseUrl = await listen(server);
  return { tenantId, otherTenantId, units, baseUrl };
}

async function seedUnit(ctx: Pick<PortalCtx, "tenantId" | "units">, kind: AuthorityUnitKind, name: string, parentUnitId: string | null = null, tenantId?: string): Promise<string> {
  const unit = await ctx.units.create({ tenantId: tenantId ?? ctx.tenantId, kind, name, parentUnitId, defaultYardId: null, createdBy: null });
  return unit.id;
}

async function seedCredential(ctx: Pick<PortalCtx, "tenantId">, opts: { authorityUnitId?: string | null; status?: "ACTIVE" | "SUSPENDED" | "REVOKED" } = {}): Promise<{ session: string }> {
  const credentials = getMemoryAuthorityCredentialRepository();
  const username = `cred-${randomUUID().slice(0, 8)}`;
  const password = `senha-${randomUUID().slice(0, 8)}`;
  const created = await credentials.create({
    tenantId: ctx.tenantId,
    authorityName: "Órgão de Teste",
    username,
    passwordHash: await hashPassword(password, FAST_PARAMS),
    createdBy: null,
    authorityUnitId: opts.authorityUnitId ?? null,
  });
  if (opts.status && opts.status !== "ACTIVE") await credentials.updateStatus(ctx.tenantId, created.id, opts.status);
  return { session: await signAuthoritySession({ credentialId: created.id }, { secret: SESSION_SECRET }) };
}

async function portalGet(ctx: PortalCtx, path: string, session?: string): Promise<{ status: number; headers: Headers; text: string; json: () => any }> {
  const response = await fetch(`${ctx.baseUrl}/portal/v1/authority${path}`, {
    headers: session ? { authorization: `Bearer ${session}` } : {},
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) as unknown };
}

type EdictListPayload = { data: { items: Array<{ plate: string | null; creditorName: string | null; status: string; statusLabel: string; [key: string]: unknown }>; total: number } };

const ALLOWLIST_KEYS = ["drv", "ownerName", "creditorName", "plate", "chassis", "brand", "model", "color", "dueAt", "status", "statusLabel", "channel", "channelLabel"];

test("T-ED-HY-01 documentFromQuery não conserva parâmetro status sem uso", () => {
  const source = readFileSync(new URL("../src/modules/reports/notification-edict.service.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /documentFromQuery\(query:\s*NotificationEdictQuery,\s*status:/);
  assert.doesNotMatch(source, /documentFromQuery\(query,\s*status\)/);
});

test("T-ED-HY-02 runtime descreve dependências equivalentes, não singletons compartilhados", () => {
  const source = readFileSync(new URL("../src/modules/authority/authority-report.runtime.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /MESMOS\s+singletons/);
  assert.match(source, /dependências de runtime equivalentes às filas/);
});

test("T-ED-HY-03 documento reusa o escaping comum de relatórios", () => {
  const source = readFileSync(new URL("../src/modules/reports/notification-edict.document.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ escapeReportMarkup \} from "\.\/report\.export\.js"/);
  assert.doesNotMatch(source, /function html\(/);
});

// B-GRV-TESTES-914 (T-914-04): a frase do portal acompanha D-DONO-1812-EDITAL-HISTORICO-2 — a unidade manda e o
// vínculo ativo exclusivo do pátio pode resolver a unidade quando a UOP estiver vazia.
test("T-ED-DOC-01 contrato do portal diz que o histórico entra só pela unidade (T-914-04)", () => {
  const source = readFileSync(new URL("../API_CONTRACTS.md", import.meta.url), "utf8");
  const line = source.split(/\r?\n/).find((candidate) => candidate.includes("/portal/v1/authority/reports/notification-edicts`"));
  assert.ok(line, "rota do edital da autoridade deve estar documentada");
  assert.match(line, /UOP do recolhimento \(`ve_uop`\) entra quando o de-para único aponta para uma unidade da subárvore autorizada/);
  assert.match(line, /registro sem UOP, o de-para do pátio \(`ve_patio`\) deve identificar um único pátio e seus vínculos ativos \(`authority_unit_yards`\) devem apontar para uma única unidade, dentro da subárvore autorizada/);
  assert.match(line, /promovido a processo vivo, vale a unidade da OS desse processo/);
  assert.match(line, /Pátio compartilhado ou sem vínculo deixa o registro fora, assim como UOP preenchida com de-para ausente ou ambíguo/);
  assert.doesNotMatch(line, /braço histórico é vazio/);
});

test("T-ED-01 console exige a permissão do edital, reports:read para lista e reports:export para documento", async (t) => {
  const { base, headers } = await erpApp(t);
  getMemoryNotificationEdictRepositoryForTests().setVivo(ERP_TENANT, [vivo()]);

  const noRead = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:export,impound:notice_edict" } });
  assert.equal(noRead.status, 403);

  const list = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(list.status, 200);

  const printNoExport = await fetch(`${base}/api/v1/reports/notification-edicts/print?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(printNoExport.status, 403);

  const print = await fetch(`${base}/api/v1/reports/notification-edicts/print?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:read,reports:export,impound:notice_edict" } });
  assert.equal(print.status, 200);
});

test("T-ED-02 mês civil usa intervalo semiaberto [from, toExclusive)", async () => {
  const { from, toExclusive } = civilMonthRangeUtc("2026-11", BUSINESS_TIMEZONE);
  // America/Sao_Paulo é UTC-3 fixo (sem DST desde 2019).
  assert.equal(from.toISOString(), "2026-11-01T03:00:00.000Z");
  assert.equal(toExclusive.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(toExclusive.getTime() - from.getTime(), 30 * 86_400_000); // novembro
  assert.equal(
    civilMonthRangeUtc("2026-02", BUSINESS_TIMEZONE).toExclusive.getTime() - civilMonthRangeUtc("2026-02", BUSINESS_TIMEZONE).from.getTime(),
    28 * 86_400_000,
  );

  resetNotificationEdictRuntimeForTests();
  getMemoryNotificationEdictRepositoryForTests().setVivo(ERP_TENANT, [
    vivo({ plate: "EDGE-OUT", dueAt: new Date("2026-12-01T03:00:00.000Z") }),
    vivo({ plate: "EDGE-IN", dueAt: new Date("2026-12-01T02:59:59.999Z") }),
    vivo({ plate: "EARLY-IN", dueAt: new Date("2026-11-01T03:00:00.000Z") }),
    vivo({ plate: "MANAUS-START-OUT", timeZone: "America/Manaus", dueAt: new Date("2026-11-01T03:59:59.999Z") }),
    vivo({ plate: "MANAUS-START-IN", timeZone: "America/Manaus", dueAt: new Date("2026-11-01T04:00:00.000Z") }),
    vivo({ plate: "MANAUS-END-IN", timeZone: "America/Manaus", dueAt: new Date("2026-12-01T03:59:59.999Z") }),
    vivo({ plate: "MANAUS-END-OUT", timeZone: "America/Manaus", dueAt: new Date("2026-12-01T04:00:00.000Z") }),
  ]);
  const result = await createMemoryNotificationEdictService().list(actor(), { month: "2026-11" }, { limit: 50, offset: 0 });
  assert.deepEqual(new Set(result.items.map((item) => item.plate)), new Set(["EDGE-IN", "EARLY-IN", "MANAUS-START-IN", "MANAUS-END-IN"]));
  assert.equal(result.total, 4);
});

test("T-ED-03 somente edital complementar compõe relatório (tipo fixo) e quatro estados filtram", async (t) => {
  const { base, headers } = await erpApp(t);
  const repo = getMemoryNotificationEdictRepositoryForTests();
  repo.setVivo(ERP_TENANT, [
    vivo({ plate: "ST-DUE", status: "DUE" }),
    vivo({ plate: "ST-ISS", status: "ISSUED" }),
    vivo({ plate: "ST-WAI", status: "WAIVED" }),
    vivo({ plate: "ST-FAI", status: "FAILED" }),
  ]);

  const cases = [
    ["DUE", "ST-DUE"],
    ["ISSUED", "ST-ISS"],
    ["WAIVED", "ST-WAI"],
    ["FAILED", "ST-FAI"],
  ] as const;
  for (const [status, plate] of cases) {
    const res = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}&status=${status}`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
    assert.equal(res.status, 200);
    const payload = (await res.json()) as { data: { items: Array<{ plate: string | null }> } };
    assert.deepEqual(payload.data.items.map((item) => item.plate), [plate]);
  }

  assert.equal(repo.lastQuery?.kind, "COMPLEMENTARY_EDICT");

  const bad = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}&status=BOGUS`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(bad.status, 400);
});

test("T-ED-04 documento e lista têm mesmas linhas (default DUE) e credor presente", async (t) => {
  const { base, headers } = await erpApp(t);
  const repo = getMemoryNotificationEdictRepositoryForTests();
  repo.setVivo(ERP_TENANT, [
    vivo({ plate: "P-DUE-1", status: "DUE", creditorName: "Credor Alpha" }),
    vivo({ plate: "P-DUE-2", status: "DUE", creditorName: "Credor Beta" }),
    vivo({ plate: "P-ISS", status: "ISSUED", creditorName: "Credor Gamma" }),
  ]);
  repo.setHistorico(ERP_TENANT, [historico({ plate: "H-OLD-1" })]);

  const listRes = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}&status=DUE`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(listRes.status, 200);
  const listPayload = (await listRes.json()) as EdictListPayload;
  assert.equal(listPayload.data.total, 3); // 2 vivo DUE + 1 histórico (substituto DUE); ISSUED fora
  assert.deepEqual(new Set(listPayload.data.items.map((item) => item.plate)), new Set(["P-DUE-1", "P-DUE-2", "H-OLD-1"]));
  for (const item of listPayload.data.items) assert.equal(item.status, "DUE");
  assert.equal(listPayload.data.items.find((item) => item.plate === "P-DUE-1")?.creditorName, "Credor Alpha");

  const printRes = await fetch(`${base}/api/v1/reports/notification-edicts/print?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:read,reports:export,impound:notice_edict" } });
  assert.equal(printRes.status, 200);
  const html = await printRes.text();
  for (const item of listPayload.data.items) assert.ok(html.includes(item.plate!), `documento deve conter placa ${item.plate}`);
  assert.ok(html.includes("Credor Alpha"));

  const pageRes = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}&status=DUE&limit=1&offset=2`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(pageRes.status, 200);
  const page = (await pageRes.json()) as EdictListPayload;
  assert.equal(page.data.total, listPayload.data.total);
  assert.deepEqual(page.data.items.map((item) => item.plate), ["H-OLD-1"]);
  assert.ok(!html.includes("P-ISS"));
  assert.match(html, /\(3 registros\)/);
});

test("T-ED-05 documento é inerte e escapado (CSP sandbox + no-store + nosniff)", async (t) => {
  const { base, headers } = await erpApp(t);
  getMemoryNotificationEdictRepositoryForTests().setVivo(ERP_TENANT, [
    vivo({ plate: "XSS-1", ownerName: `<script>alert("owned")</script>`, drv: `A&B "quoted"`, status: "DUE" }),
  ]);

  const res = await fetch(`${base}/api/v1/reports/notification-edicts/print?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:read,reports:export,impound:notice_edict" } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-security-policy"), "sandbox");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="edital-mensal-2026-11\.html"$/);

  const html = await res.text();
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;owned&quot;)&lt;/script&gt;"));
  assert.ok(html.includes("A&amp;B &quot;quoted&quot;"));

  const list = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "private, no-store");
  assert.equal(list.headers.get("x-content-type-options"), "nosniff");
});

test("T-ED-06 allowlist omite tenant documento endereço conta storage", async (t) => {
  const processId = randomUUID();
  const { base, headers } = await erpApp(t);
  getMemoryNotificationEdictRepositoryForTests().setVivo(ERP_TENANT, [vivo({ processId, status: "DUE" })]);

  const listRes = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}&status=DUE`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(listRes.status, 200);
  const listText = await listRes.text();
  const listPayload = JSON.parse(listText) as { data: { items: Array<Record<string, unknown>> } };
  for (const item of listPayload.data.items) {
    for (const key of Object.keys(item)) {
      assert.ok(ALLOWLIST_KEYS.includes(key), `chave proibida na superfície JSON: ${key}`);
    }
  }
  assert.ok(!listText.includes(ERP_TENANT));
  assert.ok(!listText.includes(processId));

  const printRes = await fetch(`${base}/api/v1/reports/notification-edicts/print?month=${MONTH}`, { headers: { ...headers, "x-permissions": "reports:read,reports:export,impound:notice_edict" } });
  assert.equal(printRes.status, 200);
  const html = await printRes.text();
  assert.ok(!html.includes(ERP_TENANT));
  assert.ok(!html.includes(processId));
  assert.ok(!/[Ss]torage|[Bb]ucket|account_/.test(html));
});

test("T-ED-02 portal usa o mês do pátio de entrada na lista e no impresso", async (t) => {
  const ctx = await portalHarness(t);
  const unitId = await seedUnit(ctx, "ORGAO", "Órgão do edital");
  const { session } = await seedCredential(ctx, { authorityUnitId: unitId });
  const repo = getMemoryNotificationEdictRepositoryForTests();
  repo.setVivo(ctx.tenantId, [
    vivo({ drv: "DRV-ANTES", unitId, timeZone: "America/Manaus", dueAt: new Date("2026-11-01T03:59:59.999Z") }),
    vivo({ drv: "DRV-INICIO", unitId, timeZone: "America/Manaus", dueAt: new Date("2026-11-01T04:00:00.000Z") }),
    vivo({ drv: "DRV-ULTIMO", unitId, timeZone: "America/Manaus", dueAt: new Date("2026-12-01T03:59:59.999Z") }),
    vivo({ drv: "DRV-DEPOIS", unitId, timeZone: "America/Manaus", dueAt: new Date("2026-12-01T04:00:00.000Z") }),
    vivo({ drv: "DRV-FALLBACK", unitId, dueAt: new Date("2026-11-01T03:00:00.000Z") }),
  ]);
  repo.setHistorico(ctx.tenantId, [
    historico({ drv: "DRV-HISTORICO", unitId, dueAt: new Date("2026-11-01T03:00:00.000Z") }),
  ]);

  const expected = ["DRV-ULTIMO", "DRV-INICIO", "DRV-FALLBACK", "DRV-HISTORICO"];
  const list = await portalGet(ctx, `/reports/notification-edicts?month=${MONTH}&status=DUE`, session);
  assert.equal(list.status, 200);
  const { data } = list.json() as EdictListPayload;
  assert.equal(data.total, expected.length);
  assert.deepEqual(data.items.map((item) => item.drv), expected);

  const print = await portalGet(ctx, `/reports/notification-edicts/print?month=${MONTH}`, session);
  assert.equal(print.status, 200);
  assert.deepEqual(Array.from(print.text.matchAll(/<tr><td>(DRV-[A-Z-]+)<\/td>/g), (row) => row[1]), expected);
  assert.match(print.text, /\(4 registros\)/);
});

test("T-ED-07 portal valida JWE ACTIVE e unidade (401 uniforme; sem unidade vazio)", async (t) => {
  const ctx = await portalHarness(t);
  const unitX = await seedUnit(ctx, "ORGAO", "Órgão X");
  getMemoryNotificationEdictRepositoryForTests().setVivo(ctx.tenantId, [vivo({ plate: "PORTAL-1", unitId: unitX, status: "DUE" })]);

  const noSession = await portalGet(ctx, "/reports/notification-edicts?month=2026-11");
  assert.equal(noSession.status, 401);

  const forged = await fetch(`${ctx.baseUrl}/portal/v1/authority/reports/notification-edicts?month=2026-11`, { headers: { authorization: "Bearer not-a-jwe" } });
  assert.equal(forged.status, 401);
  const forgedText = await forged.text();
  assert.equal(forgedText, noSession.text);

  const suspended = await seedCredential(ctx, { authorityUnitId: unitX, status: "SUSPENDED" });
  const denied = await portalGet(ctx, "/reports/notification-edicts?month=2026-11", suspended.session);
  assert.equal(denied.status, 401);
  assert.equal(denied.text, noSession.text);
  for (const session of [undefined, "not-a-jwe", suspended.session]) {
    const deniedPrint = await portalGet(ctx, "/reports/notification-edicts/print?month=2026-11", session);
    assert.equal(deniedPrint.status, 401);
    assert.equal(deniedPrint.text, noSession.text);
  }

  const noUnit = await seedCredential(ctx, { authorityUnitId: null });
  const empty = await portalGet(ctx, "/reports/notification-edicts?month=2026-11", noUnit.session);
  assert.equal(empty.status, 200);
  const emptyPayload = empty.json() as { data: { items: unknown[]; total: number } };
  assert.equal(emptyPayload.data.total, 0);
  assert.deepEqual(emptyPayload.data.items, []);
  const emptyPrint = await portalGet(ctx, "/reports/notification-edicts/print?month=2026-11", noUnit.session);
  assert.equal(emptyPrint.status, 200);
  assert.match(emptyPrint.text, /\(0 registros\)/);
  assert.match(emptyPrint.text, /<tbody><\/tbody>/);

  const cred = await seedCredential(ctx, { authorityUnitId: unitX });
  const ok = await portalGet(ctx, "/reports/notification-edicts?month=2026-11", cred.session);
  assert.equal(ok.status, 200);
  const okPayload = ok.json() as { data: { items: Array<{ plate: string | null }>; total: number } };
  assert.deepEqual(okPayload.data.items.map((item) => item.plate), ["PORTAL-1"]);
});

test("T-ED-08 descendente entra e irmã fica fora; filtro cliente não amplia", async (t) => {
  const ctx = await portalHarness(t);
  const unitX = await seedUnit(ctx, "ORGAO", "Órgão X");
  const unitY = await seedUnit(ctx, "DELEGACIA", "Filha Y", unitX);
  const unitZ = await seedUnit(ctx, "ORGAO", "Irmã Z");
  getMemoryNotificationEdictRepositoryForTests().setVivo(ctx.tenantId, [
    vivo({ plate: "PX-1", unitId: unitX }),
    vivo({ plate: "PY-1", unitId: unitY }),
    vivo({ plate: "PZ-1", unitId: unitZ }),
  ]);

  const cred = await seedCredential(ctx, { authorityUnitId: unitX });
  const res = await portalGet(ctx, "/reports/notification-edicts?month=2026-11", cred.session);
  assert.equal(res.status, 200);
  const payload = res.json() as { data: { items: Array<{ plate: string | null }> } };
  assert.deepEqual(new Set(payload.data.items.map((item) => item.plate)), new Set(["PX-1", "PY-1"]));

  const lastQuery = getMemoryNotificationEdictRepositoryForTests().lastQuery;
  assert.ok(lastQuery);
  assert.deepEqual(new Set(lastQuery.unitIds ?? []), new Set([unitX, unitY]));

  // branch_id vindo do cliente NÃO amplia o escopo (o portal nem lê o filtro) — mesma subárvore.
  const widened = await portalGet(ctx, "/reports/notification-edicts?month=2026-11&branch_id=zzzz", cred.session);
  assert.equal(widened.status, 200);
  const widenedPayload = widened.json() as { data: { items: Array<{ plate: string | null }> } };
  assert.deepEqual(new Set(widenedPayload.data.items.map((item) => item.plate)), new Set(["PX-1", "PY-1"]));
});

test("T-ED-04/05/06 portal imprime as linhas autorizadas na ordem da lista e protege o documento e o JSON", async (t) => {
  const ctx = await portalHarness(t);
  const root = await seedUnit(ctx, "ORGAO", "Raiz");
  const child = await seedUnit(ctx, "DELEGACIA", "Filha", root);
  const sibling = await seedUnit(ctx, "ORGAO", "Irmã");
  const { session } = await seedCredential(ctx, { authorityUnitId: root });
  const repo = getMemoryNotificationEdictRepositoryForTests();
  const live = vivo({ drv: "DRV-ROOT", ownerName: "<Proprietário & Filho>", unitId: root });
  repo.setVivo(ctx.tenantId, [
    live,
    vivo({ drv: "DRV-ISSUED", status: "ISSUED", unitId: child }),
    vivo({ drv: "DRV-SIBLING", unitId: sibling }),
  ]);
  repo.setHistorico(ctx.tenantId, [historico({ drv: "DRV-HISTORY", unitId: child })]);
  repo.setVivo(ctx.otherTenantId, [vivo({ drv: "DRV-OTHER-TENANT", unitId: root })]);

  for (const status of ["DUE", "ISSUED"] as const) {
    const list = await portalGet(ctx, `/reports/notification-edicts?month=${MONTH}&status=${status}`, session);
    const printStatus = status === "DUE" ? "" : `&status=${status}`;
    const print = await portalGet(ctx, `/reports/notification-edicts/print?month=${MONTH}${printStatus}`, session);
    assert.equal(list.status, 200);
    assert.equal(print.status, 200);

    const { data } = list.json() as EdictListPayload;
    const expectedDrvs = status === "DUE" ? ["DRV-ROOT", "DRV-HISTORY"] : ["DRV-ISSUED"];
    assert.deepEqual(data.items.map((item) => item.drv), expectedDrvs);
    assert.deepEqual(Array.from(print.text.matchAll(/<tr><td>(DRV-[A-Z-]+)<\/td>/g), (row) => row[1]), expectedDrvs);
    assert.equal(data.total, expectedDrvs.length);
    assert.ok(print.text.includes(data.total === 1 ? "(1 registro)" : `(${data.total} registros)`));
    if (status === "DUE") {
      assert.ok(print.text.includes("&lt;Proprietário &amp; Filho&gt;"));
      assert.ok(!print.text.includes(live.ownerName!));
    }

    for (const item of data.items) assert.deepEqual(Object.keys(item).sort(), [...ALLOWLIST_KEYS].sort());
    for (const privateId of [ctx.tenantId, live.processId]) {
      assert.ok(!list.text.includes(privateId));
      assert.ok(!print.text.includes(privateId));
    }
    assert.match(print.text, /@page\s*\{\s*size:\s*A4 landscape/);
    assert.doesNotMatch(print.text, /<(?:script|iframe|img|link|form|a)\b|\b(?:src|href)\s*=/i);
    assert.equal(print.headers.get("content-security-policy"), "sandbox");
    for (const response of [print, list]) {
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    }
  }
});

// ── B-GRV-TESTES-914 — o filtro de pátio e de filial do console vale para os dois braços ─────────────────────
const T914_YARD_1 = "a1a1a1a1-0000-4000-8000-000000000001";
const T914_YARD_2 = "a2a2a2a2-0000-4000-8000-000000000002";
const T914_BRANCH_1 = "b1b1b1b1-0000-4000-8000-000000000001";
const T914_BRANCH_2 = "b2b2b2b2-0000-4000-8000-000000000002";
const T914_UNIT = "c1c1c1c1-0000-4000-8000-000000000001";

function seedT914World(): { promotedProcessId: string } {
  const repo = getMemoryNotificationEdictRepositoryForTests();
  const promotedProcessId = randomUUID();
  repo.setVivo(ERP_TENANT, [
    vivo({ plate: "V-Y1", branchId: T914_BRANCH_1, yardId: T914_YARD_1, unitId: T914_UNIT }),
    vivo({ plate: "V-Y2", branchId: T914_BRANCH_1, yardId: T914_YARD_2 }),
    vivo({ plate: "V-B2", branchId: T914_BRANCH_2 }),
  ]);
  repo.setHistorico(ERP_TENANT, [
    historico({ plate: "H-Y1", branchId: T914_BRANCH_1, yardId: T914_YARD_1, unitId: T914_UNIT }),
    historico({ plate: "H-Y2", branchId: T914_BRANCH_1, yardId: T914_YARD_2 }),
    historico({ plate: "H-B2", branchId: T914_BRANCH_2 }),
    historico({ plate: "H-SEM" }),
    // O velho diz pátio 2; o processo vivo (sem edital no mês) está no pátio 1: vale o do processo.
    historico({ plate: "H-PROMO", yardId: T914_YARD_2, promotedToProcessId: promotedProcessId, promotedScope: { branchId: T914_BRANCH_1, yardId: T914_YARD_1 } }),
  ]);
  return { promotedProcessId };
}

async function edictPlates(base: string, headers: Record<string, string>, filter: string): Promise<string[]> {
  const res = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}${filter}`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(res.status, 200, `filtro ${filter} deveria responder 200`);
  const payload = (await res.json()) as EdictListPayload;
  return payload.data.items.map((item) => item.plate ?? "").sort();
}

test("T-914-01 filtro de pátio e de filial vale para os dois braços", async (t) => {
  const { base, headers } = await erpApp(t);
  seedT914World();

  assert.deepEqual(await edictPlates(base, headers, `&yard_id=${T914_YARD_1}`), ["H-PROMO", "H-Y1", "V-Y1"], "pátio 1: vivo e antigo do pátio 1, e o promovido pelo pátio do processo");
  assert.deepEqual(await edictPlates(base, headers, `&yard_id=${T914_YARD_2}`), ["H-Y2", "V-Y2"], "pátio 2 não vê o promovido que o velho punha no pátio 2");
  assert.deepEqual(await edictPlates(base, headers, `&branch_id=${T914_BRANCH_2}`), ["H-B2", "V-B2"], "filial 2: só a filial 2");
  assert.deepEqual(await edictPlates(base, headers, `&branch_id=${T914_BRANCH_1}`), ["H-PROMO", "H-Y1", "H-Y2", "V-Y1", "V-Y2"], "filial 1: a filial 1 inteira");
  assert.deepEqual(
    await edictPlates(base, headers, ""),
    ["H-B2", "H-PROMO", "H-SEM", "H-Y1", "H-Y2", "V-B2", "V-Y1", "V-Y2"],
    "sem filtro, a organização inteira, como antes",
  );
  const both = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}&yard_id=${T914_YARD_1}&branch_id=${T914_BRANCH_1}`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(both.status, 400, "os dois filtros juntos seguem recusados pelo contrato");
});

test("T-914-01b filtro fora do escopo do ator segue 403 e o filtro dentro do escopo estreita", async () => {
  resetNotificationEdictRuntimeForTests();
  seedT914World();
  const scopes = {
    async listByUserForTenant() {
      return [{ scope_type: "YARD", yard_id: T914_YARD_1 }, { scope_type: "YARD", yard_id: T914_YARD_2 }];
    },
  };
  const service = new NotificationEdictService(getMemoryNotificationEdictRepositoryForTests(), scopes, async () => BUSINESS_TIMEZONE);
  const scopedActor = { ...actor(), roles: ["operator"] };
  const narrowed = await service.list(scopedActor, { month: MONTH, yardId: T914_YARD_2 }, { limit: 50, offset: 0 });
  assert.deepEqual(narrowed.items.map((item) => item.plate).sort(), ["H-Y2", "V-Y2"]);
  await assert.rejects(
    () => service.list(scopedActor, { month: MONTH, yardId: randomUUID() }, { limit: 50, offset: 0 }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
  );
});

test("T-914-02 lista e documento iguais no escopo de pátio sem campo do vínculo", async (t) => {
  const { base, headers } = await erpApp(t);
  const { promotedProcessId } = seedT914World();

  const listRes = await fetch(`${base}/api/v1/reports/notification-edicts?month=${MONTH}&yard_id=${T914_YARD_1}&status=DUE`, { headers: { ...headers, "x-permissions": "reports:read,impound:notice_edict" } });
  assert.equal(listRes.status, 200);
  const listText = await listRes.text();
  const listPayload = JSON.parse(listText) as EdictListPayload;
  assert.equal(listPayload.data.total, 3);
  for (const item of listPayload.data.items) {
    for (const key of Object.keys(item)) assert.ok(ALLOWLIST_KEYS.includes(key), `chave proibida na superfície JSON: ${key}`);
  }

  const printRes = await fetch(`${base}/api/v1/reports/notification-edicts/print?month=${MONTH}&yard_id=${T914_YARD_1}`, { headers: { ...headers, "x-permissions": "reports:read,reports:export,impound:notice_edict" } });
  assert.equal(printRes.status, 200);
  const html = await printRes.text();
  for (const item of listPayload.data.items) assert.ok(html.includes(item.plate!), `documento deve conter placa ${item.plate}`);
  for (const outside of ["V-Y2", "H-Y2", "V-B2", "H-B2", "H-SEM"]) assert.ok(!html.includes(outside), `documento não pode conter ${outside}`);
  assert.match(html, /\(3 registros\)/);

  for (const secret of [T914_YARD_1, T914_YARD_2, T914_BRANCH_1, T914_BRANCH_2, T914_UNIT, promotedProcessId, ERP_TENANT, "ve_patio", "ve_uop", "yardId", "unitId", "branchId"]) {
    assert.ok(!listText.includes(secret), `lista não pode expor ${secret}`);
    assert.ok(!html.includes(secret), `documento não pode expor ${secret}`);
  }
});

const EDICT_PATHS = ["/reports/notification-edicts", "/reports/notification-edicts/print"] as const;

test("T-ED-09 nome de proprietário só com a permissão do edital: Financeiro 403; gestor e administrador 200 sem outra organização", async (t) => {
  const { base, headers } = await erpApp(t);
  const repo = getMemoryNotificationEdictRepositoryForTests();
  const otherTenant = randomUUID();
  repo.setVivo(ERP_TENANT, [vivo({ plate: "MINHA-V", ownerName: "Pessoa da Casa" })]);
  repo.setHistorico(ERP_TENANT, [historico({ plate: "MINHA-H" })]);
  repo.setVivo(otherTenant, [vivo({ plate: "OUTRA-V", ownerName: "Pessoa de Fora" })]);
  repo.setHistorico(otherTenant, [historico({ plate: "OUTRA-H", ownerName: "Antigo de Fora" })]);
  const get = (path: string, extra: Record<string, string>) => fetch(`${base}/api/v1${path}?month=${MONTH}`, { headers: { ...headers, ...extra } });

  for (const path of EDICT_PATHS) {
    // Perfil do catálogo, sem lista de permissões no pedido: vale o que o papel tem de verdade.
    const finance = await get(path, { "x-role": "finance" });
    assert.equal(finance.status, 403, `finance em ${path}`);
    const refusal = await finance.text();
    assert.equal((JSON.parse(refusal) as { error: { reason: string } }).error.reason, "permission_required");
    assert.ok(!refusal.includes("Pessoa da Casa"), "a recusa não traz nome");
    const reportsOnly = await get(path, { "x-permissions": "reports:read,reports:export" });
    assert.equal(reportsOnly.status, 403, `as permissões de relatório sozinhas não abrem ${path}`);

    for (const role of ["manager", "tenant_admin"]) {
      const allowed = await get(path, { "x-role": role });
      assert.equal(allowed.status, 200, `${role} em ${path}`);
      const text = await allowed.text();
      for (const mine of ["MINHA-V", "MINHA-H", "Pessoa da Casa"]) assert.ok(text.includes(mine), `${role} vê ${mine} em ${path}`);
      for (const foreign of ["OUTRA-V", "OUTRA-H", "Pessoa de Fora", "Antigo de Fora"]) assert.ok(!text.includes(foreign), `${role} não pode ver ${foreign} em ${path}`);
    }
  }
});

test("T-ED-10 gestor de um pátio só recebe, pelas rotas, as linhas do pátio dele", async (t) => {
  resetNotificationEdictRuntimeForTests();
  seedT914World();
  const scopes = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: T914_YARD_1 }]; } };
  const service = new NotificationEdictService(getMemoryNotificationEdictRepositoryForTests(), scopes, async () => BUSINESS_TIMEZONE);
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createReportRouter(undefined, undefined, async () => service));
  installFinalErrorHandler(app);
  const server = app.listen(0);
  t.after(() => void close(server));
  const base = await listen(server);
  const headers = { "x-tenant-id": ERP_TENANT, "x-user-id": ERP_USER, "x-role": "manager" };

  for (const path of EDICT_PATHS) {
    const mine = await fetch(`${base}/api/v1${path}?month=${MONTH}`, { headers });
    assert.equal(mine.status, 200, path);
    const text = await mine.text();
    for (const plate of ["V-Y1", "H-Y1", "H-PROMO"]) assert.ok(text.includes(plate), `${path} deve conter ${plate}`);
    for (const plate of ["V-Y2", "H-Y2", "V-B2", "H-B2", "H-SEM"]) assert.ok(!text.includes(plate), `${path} não pode conter ${plate}`);
    const outside = await fetch(`${base}/api/v1${path}?month=${MONTH}&yard_id=${T914_YARD_2}`, { headers });
    assert.equal(outside.status, 403, `outro pátio em ${path}`);
  }
});

test("T-ED-G1 ficha promovida não volta no mês seguinte ao edital vivo", async () => {
  const repo = getMemoryNotificationEdictRepositoryForTests();
  const yardId = randomUUID();
  const notice = vivo({ yardId, timeZone: "America/Manaus", dueAt: new Date("2026-11-01T03:30:00Z") });
  repo.setVivo(ERP_TENANT, [notice]);
  repo.setHistorico(ERP_TENANT, [historico({
    dueAt: notice.dueAt,
    promotedToProcessId: notice.processId,
    promotedScope: { yardId },
  })]);

  const readMonth = (month: string) => repo.list({
    tenantId: ERP_TENANT,
    kind: "COMPLEMENTARY_EDICT",
    month,
    ...civilMonthRangeUtc(month, "America/Sao_Paulo"),
    useProcessTimezone: true,
    allowedYardIds: [yardId],
    limit: 10,
    offset: 0,
  });
  assert.deepEqual((await readMonth("2026-10")).rows.map((row) => row.arm), ["vivo"]);
  assert.deepEqual((await readMonth("2026-11")).rows.map((row) => row.arm), []);
});
