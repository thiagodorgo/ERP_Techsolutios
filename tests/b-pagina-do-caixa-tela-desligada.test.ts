import assert from "node:assert/strict";
import test from "node:test";

import type { Router } from "express";

import { resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { LEGACY_FIXED_ACCESS_PROFILES } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { createCashOutRouter } from "../src/modules/financial-cash-sessions/cash-out.routes.js";
import { createYardCashSessionRouter } from "../src/modules/financial-cash-sessions/yard-cash-session.routes.js";
import { deriveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";

// B-PAGINA-DO-CAIXA (J2-2) — Caixa e Liberações dividem o caixa do balcão: basta uma das duas telas ligada.
// As rotas saem dos roteadores de verdade e cada resposta vem do PRÓPRIO portão da rota; sem banco e sem serviço.

type Portao = (request: never, response: never, next: never) => Promise<void>;
type Rota = { readonly operacao: string; readonly metodo: string; readonly caminho: string; readonly portoes: readonly Portao[] };
type Quem = { readonly papeis: readonly string[]; readonly permissoes: readonly string[]; readonly negadas: readonly string[] };
type Camada = { readonly route?: { readonly path: string; readonly stack: readonly { readonly method: string; readonly handle: unknown }[] } };

const naoUsado = async (): Promise<never> => {
  throw new Error("o serviço não deve ser chamado");
};

function rotasDe(router: Router): Rota[] {
  return (router.stack as unknown as Camada[]).flatMap(({ route }) => {
    if (!route) return [];
    const metodo = route.stack[0]!.method.toUpperCase();
    const portoes = route.stack.map((camada) => camada.handle).filter((handle) => String(handle).includes('"permission_required"')) as Portao[];
    return [{ operacao: `${metodo} ${route.path}`, metodo, caminho: route.path, portoes }];
  });
}

// Correção do Financeiro em saída de gaveta fechada: não é do balcão, abre pela chave do estorno financeiro e pelo perfil.
const DO_FINANCEIRO = ["POST /yard-cash-sessions/cash-outs/:cashOutId/finance-reverse"];
const TODAS = [...rotasDe(createYardCashSessionRouter(naoUsado)), ...rotasDe(createCashOutRouter(naoUsado))];
const ROTAS = TODAS.filter((rota) => !DO_FINANCEIRO.includes(rota.operacao));
const CONFERENCIA = "POST /yard-cash-sessions/:cashSessionId/review";
const SO_DO_CAIXA = ["GET /yard-cash-sessions/movements", "GET /yard-cash-sessions/history", CONFERENCIA];
const DIVIDIDAS = [
  "GET /yard-cash-sessions",
  "GET /yard-cash-sessions/:cashSessionId",
  "POST /yard-cash-sessions/open",
  "POST /yard-cash-sessions/:cashSessionId/close",
  "POST /yard-cash-sessions/:cashSessionId/cash-outs",
  "POST /yard-cash-sessions/cash-outs/:cashOutId/reverse",
  "GET /yard-cash-sessions/cash-outs/pending",
  "POST /yard-cash-sessions/cash-outs/:cashOutId/approve",
  "POST /yard-cash-sessions/cash-outs/:cashOutId/reject",
  "GET /yard-cash-sessions/cash-out-limit",
  "PATCH /yard-cash-sessions/cash-out-limit",
];
const CAIXA = "screen:patios.cash";
const LIBERACOES = "screen:patios.releases";
// O conjunto efetivo do perfil (as telas do catálogo entram por fora da lista fixa).
const PERFIS = LEGACY_FIXED_ACCESS_PROFILES.map((perfil) => ({
  key: perfil.key as string,
  permissions: resolvePermissionsForRoles([perfil.key as Role]) as readonly string[],
})).filter((perfil) => perfil.permissions.includes("charging:settle"));

/** `null` = a rota deixa passar; senão, o motivo do 403. */
async function resposta(rota: Rota, quem: Quem): Promise<string | null> {
  for (const portao of rota.portoes) {
    let motivo: string | null = null;
    let passou = false;
    const saida = {
      status(codigo: number) {
        assert.equal(codigo, 403);
        return this;
      },
      json(corpo: { error: { reason: string } }) {
        motivo = corpo.error.reason;
        return this;
      },
    };
    const pedido = {
      method: rota.metodo,
      baseUrl: "/api/v1",
      path: rota.caminho,
      route: { path: rota.caminho },
      header: () => undefined,
      tenantContext: { tenantId: "org", userId: "pessoa", roles: quem.papeis, permissions: quem.permissoes, explicitPermissions: false, deniedPermissions: quem.negadas },
    };
    await portao(pedido as never, saida as never, (() => { passou = true; }) as never);
    if (passou) continue;
    assert.ok(motivo, `portão sem resposta: ${rota.operacao}`);
    return motivo;
  }
  return null;
}

/** As duas formas de desligar uma chave: negada para a pessoa, ou fora do perfil. */
function sem(perfil: (typeof PERFIS)[number], chaves: readonly string[]): readonly Quem[] {
  const permissoes = perfil.permissions.filter((chave) => !chaves.includes(chave));
  return [
    { papeis: [perfil.key], permissoes, negadas: chaves },
    { papeis: [perfil.key], permissoes, negadas: [] },
  ];
}

const abertas = async (quem: Quem) => {
  const lista: string[] = [];
  for (const rota of ROTAS) if ((await resposta(rota, quem)) === null) lista.push(rota.operacao);
  return lista.sort();
};

test("tela desligada no caixa: a lista cobre toda rota do caixa e os quatro perfis antigos que quitam", async () => {
  assert.deepEqual(ROTAS.map((rota) => rota.operacao).sort(), [...SO_DO_CAIXA, ...DIVIDIDAS].sort());
  assert.deepEqual(TODAS.filter((rota) => !ROTAS.includes(rota)).map((rota) => rota.operacao), DO_FINANCEIRO, "a do Financeiro existe e fica fora do balcão");
  assert.ok(ROTAS.every((rota) => rota.portoes.length >= 2), "toda rota tem os portões");
  assert.deepEqual(PERFIS.map((perfil) => perfil.key).sort(), ["legacy_finance", "legacy_release_operator", "legacy_unit_manager", "legacy_yard_supervisor"]);
  const exercidas = new Set<string>();
  for (const perfil of PERFIS) for (const operacao of await abertas(sem(perfil, [])[0]!)) exercidas.add(operacao);
  assert.deepEqual([...exercidas].sort(), [...SO_DO_CAIXA, ...DIVIDIDAS].sort(), "toda rota abre para algum perfil real");
});

test("(a) só Liberações desligada: a página do Caixa inteira segue funcionando", async () => {
  for (const perfil of PERFIS) {
    const antes = await abertas(sem(perfil, [])[0]!);
    for (const operacao of [...SO_DO_CAIXA, ...DIVIDIDAS.slice(0, 4)]) {
      assert.equal(antes.includes(operacao), operacao !== CONFERENCIA || perfil.permissions.includes("charging:reverse_settlement"), `${perfil.key} ${operacao}`);
    }
    for (const quem of sem(perfil, [LIBERACOES])) {
      assert.deepEqual(await abertas(quem), antes, `${perfil.key} negadas=${quem.negadas.join()}`);
    }
  }
});

test("(b) só Caixa desligada: o caixa da quitação segue igual; movimento e histórico recusam", async () => {
  for (const perfil of PERFIS) {
    const antes = await abertas(sem(perfil, [])[0]!);
    for (const quem of sem(perfil, [CAIXA])) {
      assert.deepEqual(await abertas(quem), antes.filter((operacao) => !SO_DO_CAIXA.includes(operacao)), `${perfil.key} negadas=${quem.negadas.join()}`);
    }
  }
});

test("(b) perfil somado: complemento e Gestor, sem a tela Caixa, seguem no caixa da quitação", async () => {
  // O Gestor não tem a chave de Liberações gravada: ela nasce de impound:read. Desligar a Caixa não pode apagar isso.
  const papeis = ["legacy_complement_revert_release", "manager"];
  const permissoes = (resolvePermissionsForRoles(papeis as Role[]) as readonly string[]).filter((chave) => chave !== CAIXA);
  assert.equal(permissoes.includes(LIBERACOES), false);
  assert.deepEqual(await abertas({ papeis, permissoes, negadas: [CAIXA] }), [...DIVIDIDAS].sort());
  assert.deepEqual(await abertas({ papeis, permissoes, negadas: [CAIXA, LIBERACOES] }), []);
});

test("(c) as duas desligadas: 403 em tudo", async () => {
  for (const perfil of PERFIS) {
    for (const quem of sem(perfil, [CAIXA, LIBERACOES])) {
      assert.deepEqual(await abertas(quem), [], `${perfil.key} negadas=${quem.negadas.join()}`);
      assert.equal(await resposta(ROTAS[0]!, quem), "screen_permission_required", perfil.key);
    }
  }
});

test("(d) sem charging:settle: 403 em tudo, com as duas telas ligadas", async () => {
  for (const perfil of PERFIS) {
    for (const quem of sem(perfil, ["charging:settle"])) {
      assert.ok(quem.permissoes.includes(CAIXA) && quem.permissoes.includes(LIBERACOES), perfil.key);
      for (const rota of ROTAS) assert.equal(await resposta(rota, quem), "permission_required", `${perfil.key} ${rota.operacao}`);
    }
  }
});

test("dividir a operação não faz nenhuma das duas telas nascer de permissão do caixa", () => {
  const doCaixa = ["charging:settle", "screen:impound_settlement", "charging:cash_out", "charging:cash_out_approve"];
  const telas = (permissoes: readonly string[]) => deriveScreenPermissions(permissoes, ["patios"]).filter((chave) => chave === CAIXA || chave === LIBERACOES);
  assert.deepEqual(telas(doCaixa), []);
  assert.deepEqual(telas(["impound:read"]), [LIBERACOES]);
});
