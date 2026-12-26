import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  PERMISSION_CATALOG,
} from "../src/modules/core-saas/permissions/catalog.js";
import {
  LEGACY_ACCESS_PERMISSION_KEYS,
} from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

// B-LEG-M11-07 — paridade dos portões de permissão deixados pelos módulos vizinhos (âncoras M1–M4 e
// M7–M10 da EMENDA R1-M1107). Cada chave ativa é provada nas DUAS direções, por HTTP real no app de
// memória, com o ator montado só por headers legados (sem Authorization ⇒ nenhum module-gate/actor):
//   • SEM a chave no `x-permissions` → 403 `permission_required` com a chave nomeada na mensagem;
//   • COM a chave (e as demais chaves encadeadas da rota) → portão aberto (200 nas coleções GET;
//     `!== 403` nas rotas de escrita/ação, cujo 400/404 seguinte é do domínio, não do portão).
// O ator negado usa `x-role: tenant_admin` + um conjunto estreito de `x-permissions`: tenant_admin
// herda o catálogo não-`platform:` (catalog.ts:616-617), então a INTERSECÇÃO (tenant-context.middleware.ts:66-82)
// reduz o efetivo ao que o header pediu; sem a chave o `requirePermission` (rbac.middleware.ts:31-41)
// devolve o 403 medido. Nunca super_admin/platform_admin: o 403 vem do portão, não de ator onipotente.

type Probe = {
  readonly mutation: string;
  readonly key: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly chain?: readonly string[]; // chaves adicionais da MESMA rota (requirePermission encadeado = AND)
  readonly grantedStatus: 200 | "not-403";
  readonly body?: Record<string, unknown>;
};

// 19 chaves com portão HTTP ativo. A `chain` guarda as demais chaves da rota: o probe negado entrega
// SÓ a `chain` (a chave sob prova fica de fora) e o probe autorizado entrega `[key, ...chain]`.
const PROBES: readonly Probe[] = [
  // M1 portaoLerPatioM1107 — leitura de pátio/filiais/painel.
  { mutation: "portaoLerPatioM1107", key: "yard:read", method: "GET", path: "/yards", grantedStatus: 200 },
  { mutation: "portaoLerPatioM1107", key: "branches:read", method: "GET", path: "/branches", grantedStatus: 200 },
  { mutation: "portaoLerPatioM1107", key: "dashboard:read", method: "GET", path: "/dashboard/summary", grantedStatus: 200 },
  // M2 portaoNotificarM1107 — notificações (ler/marcar lida/emitir por processo).
  { mutation: "portaoNotificarM1107", key: "notifications:read", method: "GET", path: "/notifications", grantedStatus: 200 },
  { mutation: "portaoNotificarM1107", key: "notifications:update", method: "POST", path: `/notifications/${randomUUID()}/read`, grantedStatus: "not-403" },
  { mutation: "portaoNotificarM1107", key: "impound:notify", method: "POST", path: `/impound-processes/${randomUUID()}/notifications/register-performed`, grantedStatus: "not-403" },
  // M3 portaoLiberarM1107 — liberação (checks/exits/entrada tardia/leitura de dossiê).
  { mutation: "portaoLiberarM1107", key: "release:process", method: "POST", path: `/impound-processes/${randomUUID()}/release/checks`, grantedStatus: "not-403" },
  { mutation: "portaoLiberarM1107", key: "impound:read", method: "GET", path: "/impound-processes", grantedStatus: 200 },
  { mutation: "portaoLiberarM1107", key: "late_entry:grant", method: "POST", path: "/impound-late-entry-grants", grantedStatus: "not-403" },
  { mutation: "portaoLiberarM1107", key: "impound:transition", method: "POST", path: `/impound-processes/${randomUUID()}/exits`, grantedStatus: "not-403" },
  // M4 portaoLiquidarM1107 — liquidação (settle encadeado com a tela de settlement; relatório de dinheiro).
  { mutation: "portaoLiquidarM1107", key: "charging:settle", method: "POST", path: `/impound-processes/${randomUUID()}/charges/settle`, chain: ["screen:impound_settlement", "financial_entries:create"], grantedStatus: "not-403" },
  // MEDIDO: com as duas chaves o portão ABRE e a rota chega à validação do relatório, que devolve 400
  // view_required (filtros ausentes) — 400 ≠ 403 prova que o portão abriu; a validação é domínio, não RBAC.
  { mutation: "portaoLiquidarM1107", key: "reports:money:read", method: "GET", path: "/reports/financial-titles", chain: ["reports:read"], grantedStatus: "not-403" },
  // M7 portaoEstoqueM1107 — estoque/ciclos/relatórios de leitura.
  { mutation: "portaoEstoqueM1107", key: "inventory_items:read", method: "GET", path: "/inventory-items", grantedStatus: 200 },
  { mutation: "portaoEstoqueM1107", key: "cycle_counts:read", method: "GET", path: "/cycle-counts", grantedStatus: 200 },
  { mutation: "portaoEstoqueM1107", key: "cycle_counts:create", method: "POST", path: "/cycle-counts", grantedStatus: "not-403" },
  { mutation: "portaoEstoqueM1107", key: "reports:read", method: "GET", path: "/reports/scopes", grantedStatus: 200 },
  // M9 portaoParteExternaM1107 — consulta externa e transportadores autorizados.
  // MEDIDO: em memória a consulta externa devolve 503 persistence_unavailable (exige armazenamento
  // persistente) — 503 ≠ 403 prova que o portão abriu; a disponibilidade de armazenamento é infra, não RBAC.
  { mutation: "portaoParteExternaM1107", key: "parties:external_lookup", method: "GET", path: "/parties/external-lookups/me", grantedStatus: "not-403" },
  { mutation: "portaoParteExternaM1107", key: "parties:screen_authorized_transporters", method: "GET", path: "/parties/authorized-transporters", grantedStatus: 200 },
  // M10 portaoTelaM1107 — a tela de settlement encadeada na MESMA rota de liquidação (AND com charging:settle).
  { mutation: "portaoTelaM1107", key: "screen:impound_settlement", method: "POST", path: `/impound-processes/${randomUUID()}/charges/settle`, chain: ["charging:settle", "financial_entries:create"], grantedStatus: "not-403" },
];

// 3 chaves SEM portão de rota ativo (dormentes), registradas como fato, não inventadas como 200/403:
//   • `impound:read_notifications` — impound.routes.ts:473 declara que a chave própria é do M11 e
//     "até lá vale impound:read" (as filas /impound-notifications portam impound:read);
//   • `reports:statistics` e `reports:yard_in_out` — só constam do catálogo legado (legacy-access.catalog.ts:129-130),
//     sem rota backend que as exija.
const DORMANT_KEYS: readonly { readonly mutation: string; readonly key: string }[] = [
  { mutation: "portaoNotificarM1107", key: "impound:read_notifications" },
  { mutation: "portaoRelatorioM1107", key: "reports:statistics" },
  { mutation: "portaoRelatorioM1107", key: "reports:yard_in_out" },
];

const ACTIVE_KEYS = new Set(PROBES.map((probe) => probe.key));

const catalog = () => PERMISSION_CATALOG as readonly string[];
const legacyCatalog = () => LEGACY_ACCESS_PERMISSION_KEYS as readonly string[];

function headersFor(permissions: readonly string[]): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": randomUUID(),
    "x-user-id": randomUUID(),
    "x-role": "tenant_admin",
    "x-permissions": permissions.join(","),
  };
}

let server: Server | undefined;
let listening: Promise<void> = Promise.resolve();

async function baseUrl(): Promise<string> {
  await listening;
  const { app } = await import("../src/app.js");
  if (!server) {
    server = app.listen(0, "127.0.0.1");
    listening = new Promise<void>((resolve) => server!.once("listening", () => resolve()));
    await listening;
  }
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
}

after(async () => {
  const current = server;
  server = undefined;
  if (current) {
    await new Promise<void>((resolve, reject) =>
      current.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("B-LEG-M11-07: as 19 chaves ativas fecham 403 sem a chave e abrem com ela (M1–M4, M7–M10)", async () => {
  const base = await baseUrl();

  for (const probe of PROBES) {
    const deniedPermissions = probe.chain ?? ["parties:merge"];
    const grantedPermissions = [probe.key, ...(probe.chain ?? [])];

    const denied = await fetch(`${base}${probe.path}`, {
      method: probe.method,
      headers: headersFor(deniedPermissions),
      ...(probe.method === "POST" ? { body: JSON.stringify(probe.body ?? {}) } : {}),
    });
    const deniedBody = (await denied.json()) as {
      error?: { code?: string; reason?: string; message?: string };
    };
    assert.equal(
      denied.status,
      403,
      `${probe.mutation}/${probe.key} negado deveria fechar: ${probe.method} ${probe.path}`,
    );
    assert.equal(deniedBody.error?.reason, "permission_required", `${probe.key} 403 pelo portão`);
    assert.ok(
      deniedBody.error?.message?.includes(probe.key),
      `${probe.key}: a mensagem do 403 nomeia a chave (${deniedBody.error?.message})`,
    );

    const granted = await fetch(`${base}${probe.path}`, {
      method: probe.method,
      headers: headersFor(grantedPermissions),
      ...(probe.method === "POST" ? { body: JSON.stringify(probe.body ?? {}) } : {}),
    });
    const grantedText = await granted.text();
    if (probe.grantedStatus === 200) {
      assert.equal(
        granted.status,
        200,
        `${probe.key} autorizado deveria devolver 200: ${probe.method} ${probe.path} → ${granted.status} ${grantedText}`,
      );
    } else {
      assert.notEqual(
        granted.status,
        403,
        `${probe.key} autorizado não pode fechar: ${probe.method} ${probe.path} → ${granted.status} ${grantedText}`,
      );
    }
  }
});

test("B-LEG-M11-07: as 3 chaves dormentes permanecem no catálogo sem portão de rota (M2, M8)", () => {
  for (const { mutation, key } of DORMANT_KEYS) {
    assert.ok(catalog().includes(key), `${mutation}/${key} permanece no PERMISSION_CATALOG`);
    assert.ok(
      legacyCatalog().includes(key),
      `${mutation}/${key} consta do catálogo legado (paridade)`,
    );
    assert.equal(
      ACTIVE_KEYS.has(key),
      false,
      `${mutation}/${key} é dormente: nenhuma rota do portão a exige (registro, não 200/403)`,
    );
  }
});

test("B-LEG-M11-07: 22 chaves = 19 ativas + 3 dormentes; as âncoras M7–M10 cobrem as 10 que faltavam", () => {
  assert.equal(PROBES.length, 19);
  assert.equal(DORMANT_KEYS.length, 3);
  assert.equal(PROBES.length + DORMANT_KEYS.length, 22);
  assert.equal(new Set(PROBES.map((probe) => probe.key)).size, PROBES.length, "chaves ativas únicas");

  // R1-E1: M7..M10 somam as 10 chaves sem concessão SQL/no corpo original.
  const of = (mutation: string) => PROBES.filter((probe) => probe.mutation === mutation).map((probe) => probe.key);
  assert.deepEqual(of("portaoEstoqueM1107").sort(), ["cycle_counts:create", "cycle_counts:read", "inventory_items:read", "reports:read"].sort());
  assert.deepEqual(of("portaoParteExternaM1107").sort(), ["parties:external_lookup", "parties:screen_authorized_transporters"].sort());
  assert.deepEqual(of("portaoTelaM1107"), ["screen:impound_settlement"]);
  const M8 = DORMANT_KEYS.filter((entry) => entry.mutation === "portaoRelatorioM1107").map((entry) => entry.key);
  assert.deepEqual(M8.sort(), ["reports:statistics", "reports:yard_in_out"].sort());
});