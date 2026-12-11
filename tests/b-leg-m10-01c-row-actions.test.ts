import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Fixa a persistência em memória ANTES de qualquer import de módulo do app (config/env.ts congela o
// snapshot no 1º import — mesmo padrão de tests/b-leg-m10-01a-mobile-access.test.ts).
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

// O registro de caminhos tem de ser instalado ANTES de qualquer app nascer (tests/helpers/route-walk.ts).
import { instalarRegistroDeCaminhos, percorrerApp, preencherParametros } from "./helpers/route-walk.js";

instalarRegistroDeCaminhos();

import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { IMPOUND_STATUSES } from "../src/modules/impound/impound.types.js";
import {
  ROW_ACTIONS_VERSION,
  YARD_VEHICLE_ROW_ACTIONS,
  resolveRowActions,
} from "../src/modules/navigation/row-actions.registry.js";
import { abrirArnesDoGate } from "./helpers/san3-18-gate.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01c (§9.3 do plano) — a tabela única "ação do menu ⋮ × perfil × estado do veículo":
//   T-C1  forma do registro e `states` por referência (cópia literal é proibida);
//   T-C2  `resolveRowActions` filtra por permissão × estado em todo perfil × todo estado;
//   T-C3  o app REAL recusa na rota web quem não tem a permissão da tabela (403 permission_required);
//   T-C4  toda rota de ação do portal existe em `createPortalApp()`; sem rota, tem dono do bloco.
// -----------------------------------------------------------------------------------------------

const WEB_ACTIONS = YARD_VEHICLE_ROW_ACTIONS.filter((entry) => entry.channel === "web");
const PORTAL_ACTIONS = YARD_VEHICLE_ROW_ACTIONS.filter((entry) => entry.channel === "portal");
const WEB_METHOD: Readonly<Record<string, "GET" | "POST">> = {
  "impound.details": "GET",
  "impound.qr-label": "GET",
  "impound.inspection": "GET",
  "impound.received-documents": "GET",
  "impound.issue-notification": "POST",
  "party.owner-personal-data": "GET",
};

test("T-C1 — forma do registro: ids únicos, permissão no catálogo, estados válidos, owner iff rota ausente", () => {
  assert.match(ROW_ACTIONS_VERSION, /^\d{4}-\d{2}-\d{2}\.m10-01c$/);
  assert.ok(YARD_VEHICLE_ROW_ACTIONS.length > 0, "registro vazio");

  const ids = YARD_VEHICLE_ROW_ACTIONS.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, `ids duplicados: ${ids.join(", ")}`);
  assert.ok(ids.every((id) => id.length > 0 && !/\s/.test(id)), "id vazio ou com espaço");

  for (const entry of YARD_VEHICLE_ROW_ACTIONS) {
    assert.ok(["web", "portal"].includes(entry.channel), `${entry.id}: canal inválido "${entry.channel}"`);

    if (entry.permission !== null) {
      assert.ok(
        PERMISSION_CATALOG.includes(entry.permission),
        `${entry.id}: permissão fora do catálogo "${entry.permission}"`,
      );
    }

    if (entry.states !== "any") {
      // §9.3 T-C1: estados de escrita apontam, por identidade, para a constante exportada pelo
      // serviço — nunca uma cópia literal (M-C5). Hoje toda entrada é "any" (pendência
      // P-M10-01-ESTADO-SEM-CONSTANTE); enquanto isso, o array, quando existir, é subconjunto de
      // IMPOUND_STATUSES e vem por identidade do serviço.
      assert.ok(entry.states.length > 0, `${entry.id}: estados de escrita vazio`);
      for (const state of entry.states) {
        assert.ok(
          (IMPOUND_STATUSES as readonly string[]).includes(state),
          `${entry.id}: estado fora de IMPOUND_STATUSES: ${state}`,
        );
      }
    }

    assert.equal(
      entry.route === null,
      entry.owner !== null,
      `${entry.id}: owner preenchido se e só se route é nulo`,
    );
    if (entry.route !== null && entry.channel === "web") {
      assert.ok(entry.route.startsWith("/"), `${entry.id}: rota web precisa começar com "/"`);
    }
  }

  assert.ok(WEB_ACTIONS.length > 0, "sem ação web (anti-vacuidade)");
  assert.ok(PORTAL_ACTIONS.length > 0, "sem ação do portal (anti-vacuidade)");
  assert.ok(YARD_VEHICLE_ROW_ACTIONS.some((entry) => entry.states === "any"), "sem entrada states 'any' (anti-vacuidade)");
  assert.ok(WEB_ACTIONS.every((entry) => entry.permission !== null), "ação web com permissão nula");
});

test("T-C2 — resolveRowActions filtra por permissão × estado; legacy_consultation sem Emitir notificação", () => {
  assert.ok(WEB_ACTIONS.length > 0, "sem ações web para filtrar");

  for (const [perfil, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    for (const status of IMPOUND_STATUSES) {
      const esperado = WEB_ACTIONS
        .filter((entry) => entry.permission === null || permissions.includes(entry.permission))
        .filter((entry) => entry.states === "any" || entry.states.includes(status))
        .map((entry) => entry.id);
      const recebido = resolveRowActions("web", permissions, status).map((entry) => entry.id);

      assert.deepEqual(recebido, esperado, `perfil ${perfil} × estado ${status}: filtro divergente`);
    }
  }

  const consulta = ROLE_PERMISSIONS.legacy_consultation;
  assert.ok(consulta, "ROLE_PERMISSIONS.legacy_consultation ausente");
  for (const status of IMPOUND_STATUSES) {
    const ids = resolveRowActions("web", consulta, status).map((entry) => entry.id);
    assert.ok(
      !ids.includes("impound.issue-notification"),
      `legacy_consultation recebeu "Emitir notificação" no estado ${status}`,
    );
  }
});

test("T-C3 — o app real reproduz o 403 das rotas web (a permissão da tabela é a da rota)", async () => {
  const arnes = await abrirArnesDoGate();

  try {
    const organizacao = arnes.criarOrganizacao(["patios", "customers", "suppliers", "finance"], "M10-01c T-C3");
    const usuario = arnes.criarUsuario(organizacao.id, ["tenant_admin"]);
    const todas = [...ROLE_PERMISSIONS.tenant_admin];

    assert.ok(WEB_ACTIONS.length > 0, "sem ações web para exercitar");

    for (const entry of WEB_ACTIONS) {
      assert.ok(entry.route, `${entry.id}: ação web sem rota`);
      const metodo = WEB_METHOD[entry.id];
      assert.ok(metodo, `${entry.id}: sem método HTTP conhecido para a ação web`);

      const rota = preencherParametros(`/api/v1${entry.route}`, () => randomUUID());
      const permissoesSem = entry.permission === null
        ? todas
        : todas.filter((permissao) => permissao !== entry.permission);

      const semPermissao = await arnes.chamar(metodo, rota, {
        headers: {
          "x-tenant-id": organizacao.id,
          "x-user-id": usuario.id,
          "x-role": "tenant_admin",
          "x-permissions": permissoesSem.join(","),
        },
      });
      assert.equal(
        semPermissao.status,
        403,
        `${entry.id} ${metodo} ${rota}: esperado 403 sem "${entry.permission}", veio ${semPermissao.status} ${semPermissao.reason}`,
      );
      assert.equal(semPermissao.reason, "permission_required", `${entry.id}: reason inesperado "${semPermissao.reason}"`);

      const comPermissao = await arnes.chamar(metodo, rota, {
        headers: {
          "x-tenant-id": organizacao.id,
          "x-user-id": usuario.id,
          "x-role": "tenant_admin",
        },
      });
      assert.ok(
        !(comPermissao.status === 403 && comPermissao.reason === "permission_required"),
        `${entry.id} ${metodo} ${rota}: 403 de permissão com a permissão presente`,
      );
    }
  } finally {
    await arnes.fechar();
  }
});

test("T-C4 — rotas do portal existem em createPortalApp(); sem rota tem dono do bloco", async () => {
  const { createPortalApp } = await import("../src/portal-app.js");
  const app = createPortalApp();
  const percurso = percorrerApp(app);
  assert.deepEqual(percurso.semCaminho, [], "camada sem caminho textual não seria coberta pela varredura");

  assert.ok(PORTAL_ACTIONS.length > 0, "sem ação do portal (anti-vacuidade)");
  const rotasDoPortal = new Set(percurso.rotas.map((rota) => rota.path));
  const donos = new Set(["B-LEG-M10-05", "B-LEG-M10-06"]);

  for (const entry of PORTAL_ACTIONS) {
    if (entry.route) {
      const caminho = `/portal/v1/authority${entry.route}`;
      assert.ok(rotasDoPortal.has(caminho), `${entry.id}: rota ${caminho} não existe em createPortalApp()`);
    } else {
      assert.ok(entry.owner && donos.has(entry.owner), `${entry.id}: sem rota e sem dono válido (${entry.owner})`);
    }
  }
});
