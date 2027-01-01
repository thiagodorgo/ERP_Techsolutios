import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test, { before } from "node:test";

import { instalarRegistroDeCaminhos, percorrerApp } from "./helpers/route-walk.js";

// B-DEPLOY-ACESSOS-INICIAIS (F6) — T-24: toda rota montada tem uma classe, e só uma, na lista de áreas da trava; rota que
// a lista não conhece fica trancada. A enumeração é a do app real, a mesma do censo de módulos: rota nova sem linha acende
// este teste. A recusa em si, com sessão real, está em tests/b-deploy-trava-area-db.test.ts. Memória, sem banco.
instalarRegistroDeCaminhos();

type Rota = { readonly method: string; readonly path: string; readonly handles?: readonly unknown[] };
const PREFIXO = "/api/v1";
// Só estas linhas podem existir sem rota montada: a rota chega em outro PR. Quando chegar, a exceção sai.
const AINDA_NAO_MONTADAS: Readonly<Record<string, string>> = {
  "GET /work-orders/vehicle-options": "F3 deste bloco",
  "GET /financial-cash-sessions/current": "caixa do pátio (B-J4)",
  "POST /financial-cash-sessions/open": "caixa do pátio (B-J4)",
  "POST /financial-cash-sessions/:cashSessionId/close": "caixa do pátio (B-J4)",
};
const PLATAFORMA = "* /platform/**";

let areas: typeof import("../src/modules/navigation/yard-areas.js");
let rotas: Rota[] = [];

const chaveDaLinha = (linha: { method: string; pattern: string }) => `${linha.method} ${linha.pattern}`;
const chaveDaRota = (rota: Rota) => `${rota.method} ${rota.path.slice(PREFIXO.length)}`;

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  areas = await import("../src/modules/navigation/yard-areas.js");
  rotas = [...percorrerApp(createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())))).rotas];
});

test("T-24 toda rota tem uma classe e a desconhecida fica trancada", async (t) => {
  await t.test("cada rota montada casa com exatamente uma linha, e a linha é a dela", () => {
    const censo = Object.keys(JSON.parse(readFileSync("tests/fixtures/san3-18-route-modules.json", "utf8")) as Record<string, string>);
    assert.deepEqual([...new Set(rotas.map((rota) => `${rota.method} ${rota.path}`))].sort(), censo.sort(), "a mesma enumeração do censo de módulos");
    const repetidas = areas.YARD_AREAS.map(chaveDaLinha).filter((chave, indice, todas) => todas.indexOf(chave) !== indice);
    assert.deepEqual(repetidas, [], "linha repetida");
    const erradas = rotas.filter((rota) => {
      const linha = areas.classifyYardArea(rota.method, rota.path);
      return chaveDaLinha(linha) !== (rota.path.startsWith(`${PREFIXO}/platform/`) ? PLATAFORMA : chaveDaRota(rota));
    });
    assert.deepEqual(erradas.map((rota) => `${rota.method} ${rota.path}`), [], "rota sem linha: escreva a classe dela em yard-areas.ts");
  });

  await t.test("nenhuma linha sobra, fora as que esperam a rota de outro PR", () => {
    const montadas = new Set(rotas.map(chaveDaRota));
    const semRota = areas.YARD_AREAS.map(chaveDaLinha).filter((chave) => chave !== PLATAFORMA && !montadas.has(chave));
    assert.deepEqual(semRota.filter((chave) => !(chave in AINDA_NAO_MONTADAS)), []);
    for (const chave of Object.keys(AINDA_NAO_MONTADAS)) {
      const [method, path] = chave.split(" ") as [string, string];
      assert.equal(chaveDaLinha(areas.classifyYardArea(method, path)), chave);
      assert.notEqual(areas.classifyYardArea(method, path).class, "FECHADA", `${chave} não nasce trancada`);
    }
  });

  await t.test("SEPARA aponta um teste que existe; FECHADA e ABERTA apontam quem vai separar", () => {
    const falhas = areas.YARD_AREAS.flatMap((linha) => {
      const chave = chaveDaLinha(linha);
      if (linha.class === "SEPARA" && !linha.evidence) return [`${chave}: sem teste`];
      if (linha.evidence && !(chave in AINDA_NAO_MONTADAS && !rotas.some((rota) => chaveDaRota(rota) === chave)) && !existsSync(linha.evidence)) return [`${chave}: ${linha.evidence} não existe`];
      if ((linha.class === "FECHADA" || linha.class === "ABERTA") && !linha.owner) return [`${chave}: sem dono`];
      return [];
    });
    assert.deepEqual(falhas, []);
  });

  await t.test("rota liberada a quem é restrito só com decisão escrita: trancada que se abre reprova, uma a uma", () => {
    // Todas as linhas ABERTA, DA_ORGANIZACAO e FORA_DA_TRAVA, congeladas. Abrir uma rota trancada, ou criar uma já
    // liberada, exige mudar também este arquivo, e o diff dele é o que se revisa. SEPARA fica fora: ela traz o próprio teste.
    const congeladas = JSON.parse(readFileSync("tests/fixtures/yard-areas-liberadas.json", "utf8")) as Record<string, string[]>;
    const vivas: Record<string, string[]> = { ABERTA: [], DA_ORGANIZACAO: [], FORA_DA_TRAVA: [] };
    for (const linha of areas.YARD_AREAS) vivas[linha.class]?.push(chaveDaLinha(linha));
    for (const [classe, chaves] of Object.entries(vivas)) assert.deepEqual([...chaves].sort(), congeladas[classe], classe);
    assert.deepEqual(Object.keys(congeladas).sort(), Object.keys(vivas).sort());
  });

  await t.test("cada linha traz as permissões que a rota pede", async () => {
    const faltam: string[] = [];
    for (const rota of rotas) {
      const linha = areas.classifyYardArea(rota.method, rota.path);
      if (linha.class === "FORA_DA_TRAVA" || linha.reach.includes("*")) continue;
      for (const pedida of await permissoesPedidas(rota)) if (!linha.reach.includes(pedida)) faltam.push(`${chaveDaRota(rota)}: ${pedida}`);
      assert.ok(linha.reach.length > 0, chaveDaRota(rota));
    }
    assert.deepEqual(faltam, []);
  });

  await t.test("maiúscula, barra final, barra repetida e HEAD não mudam a classe", () => {
    for (const rota of rotas) {
      const canonica = areas.classifyYardArea(rota.method, rota.path);
      const comIds = rota.path.replace(/:[A-Za-z0-9_]+/g, "7d0a6c1e-0000-4000-8000-000000000001");
      for (const forma of [rota.path.slice(PREFIXO.length), comIds, comIds.toUpperCase(), `${comIds}/`, comIds.replace(PREFIXO, `${PREFIXO}/`)]) {
        assert.equal(areas.classifyYardArea(rota.method, forma), canonica, `${rota.method} ${forma}`);
      }
      if (rota.method === "GET") assert.equal(areas.classifyYardArea("head", comIds), canonica);
    }
  });

  await t.test("rota inventada, método trocado, caminho mais longo e texto codificado ficam trancados", () => {
    for (const [method, path] of [
      ["GET", "/api/v1/zz-area-inventada"],
      ["GET", "/api/v1/financial-title-novo"],
      ["DELETE", "/api/v1/yards"],
      ["GET", "/api/v1/yards/1/areas/2/historico"],
      ["GET", "/api/v1/us%65rs"],
      ["GET", "/api/v1/platformx/tenants"],
      ["GET", "/api/v1"],
    ] as const) {
      const linha = areas.classifyYardArea(method, path);
      assert.equal(linha.class, "FECHADA", `${method} ${path}`);
      assert.equal(linha, areas.UNKNOWN_AREA_CLOSED, `${method} ${path}`);
    }
  });

  await t.test("as decisões que seguram o balcão e o vazamento, uma a uma", () => {
    const esperado: Readonly<Record<string, string>> = {
      "POST /auth/users/x/invite": "SEPARA",
      "POST /auth/users/x/reset-password": "SEPARA",
      "POST /auth/users/x/reset-second-factor": "SEPARA",
      "GET /work-orders/vehicle-options": "DA_ORGANIZACAO",
      "GET /work-orders/x": "SEPARA",
      "GET /financial-cash-sessions/current": "SEPARA",
      "POST /financial-cash-sessions/open": "SEPARA",
      "POST /financial-cash-sessions/x/close": "SEPARA",
      "PATCH /provider-vehicles/x": "ABERTA",
      "POST /provider-vehicles": "FECHADA",
      "GET /financial-institutions": "DA_ORGANIZACAO",
      "GET /financial-titles": "SEPARA",
      "GET /financial-title-settlement-batches": "SEPARA",
      "GET /financial-title-settlement-batches/x": "SEPARA",
      "POST /financial-title-settlement-batches/preview": "SEPARA",
      "GET /impound-processes/x/settlement-receipt/y/reverse/spots": "SEPARA",
      "POST /legacy-import/holds/x/complete": "FECHADA",
      "POST /legacy-import/run": "FECHADA",
      "GET /financial-titles/next-document": "FECHADA",
      "GET /financial-summary": "FECHADA",
      "POST /auction-events/x/cancel": "FECHADA",
      "GET /auction-events/summary": "SEPARA",
      "GET /auction-events/x": "SEPARA", // LEILPATIOUNIAO: o detalhe confere o alcance da filial (n9-leilao-um-patio-db).
      "GET /users": "SEPARA",
      "GET /users/x": "SEPARA",
      "PATCH /users/x": "SEPARA",
      "GET /users/x/permission-grants": "SEPARA",
      "POST /users/x/permission-grants": "SEPARA",
      "DELETE /users/x/permission-grants/y": "SEPARA",
      "POST /users": "SEPARA",
      "POST /users/access-grants": "SEPARA",
      "GET /users/x/access-scope": "SEPARA",
      "GET /commissions/calculations/mine": "DA_ORGANIZACAO",
      "GET /commissions/basis-events": "SEPARA",
      "GET /commissions/calculations": "SEPARA",
      "GET /commissions/overview": "SEPARA",
      "GET /commissions/payees": "SEPARA",
      "GET /commissions/payees/x/overview": "SEPARA",
      "GET /commissions/rates": "SEPARA",
      "PUT /commissions/rates/payees/x": "SEPARA",
      "GET /commissions/rates/payees/x/history": "SEPARA",
      "GET /commissions/statements": "SEPARA",
      "GET /commissions/statements/summary": "SEPARA",
      "POST /commissions/settlements": "SEPARA",
      "POST /commissions/reconcile": "FECHADA",
      "POST /commissions/basis-events": "FECHADA",
      "GET /commissions/policies": "FECHADA",
      "GET /professional-statements": "FECHADA",
      "POST /professional-statements": "FECHADA",
      "GET /professional-statements/x": "FECHADA",
      "PATCH /professional-statements/x": "FECHADA",
      "DELETE /professional-statements/x": "FECHADA",
      "POST /commissions/policies": "SEPARA",
    };
    for (const [chave, classe] of Object.entries(esperado)) {
      const [method, path] = chave.split(" ") as [string, string];
      assert.equal(areas.classifyYardArea(method, `${PREFIXO}${path}`).class, classe, chave);
    }
  });
});

test("R3-C classifica as oito rotas de selos e signatários com o alcance de cada ato", () => {
  const evidence = "tests/b-seg-anexo-posse-db.test.ts";
  for (const method of ["GET", "POST", "PATCH", "DELETE"] as const) {
    for (const resource of ["signatories", "authority-seals"] as const) {
      const id = method === "PATCH" || method === "DELETE" ? "/x" : "";
      const path = `${PREFIXO}/letter-cadastros/${resource}${id}`;
      const reach = resource === "signatories" ? "authority_credentials:manage"
        : method === "GET" ? "impound:read" : "impound:update";
      const route = areas.classifyYardArea(method, path);
      assert.deepEqual([route.class, route.reach, route.evidence], ["SEPARA", [reach], evidence], `${method} ${path}`);
    }
  }
});

test("R3-C classifica os anexos genéricos mantendo as alternativas de permissão por tipo", () => {
  for (const [method, path] of [
    ["GET", "/attachments"], ["POST", "/attachments"],
    ["GET", "/attachments/x/download"], ["DELETE", "/attachments/x"],
  ] as const) {
    const route = areas.classifyYardArea(method, `${PREFIXO}${path}`);
    assert.equal(route.class, "SEPARA", `${method} ${path}`);
    assert.equal(route.evidence, "tests/b-seg-anexo-posse-db.test.ts");
    assert.ok(route.reachAlternatives && route.reachAlternatives.length > 1);
  }
});

test("nota fiscal manual tem classe SEPARA na área de notas fiscais", () => {
  for (const [method, path] of [
    ["GET", "/impound-processes/x/manual-fiscal-documents"],
    ["POST", "/impound-processes/x/manual-fiscal-documents"],
    ["POST", "/impound-processes/x/manual-fiscal-documents/y/void"],
  ] as const) {
    const linha = areas.classifyYardArea(method, `${PREFIXO}${path}`);
    assert.deepEqual([linha.area, linha.class, linha.evidence], [
      "notas-fiscais", "SEPARA", "tests/n9-notamao2-db.test.ts",
    ], `${method} ${path}`);
  }
});

// Decidir sobre outra pessoa (ver, gerir, dar alcance, convidar) usa UMA conta de alcance, para o autor e para o alvo. A
// leitura crua não aplica a regra do administrador sem alcance gravado, e quem decidiu por ela já deixou um administrador de
// filial rebaixar quem vê a empresa inteira. Estas listas só mudam com o porquê ao lado.
test("T-24b ninguém decide sobre pessoa pela leitura crua do alcance", () => {
  const fontes = (readdirSync("src", { recursive: true }) as string[]).filter((nome) => nome.endsWith(".ts")).map((nome) => `src/${nome.replaceAll("\\", "/")}`);
  const semComentario = (arquivo: string) => readFileSync(arquivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const quemUsa = (nomes: RegExp, pastas = /^src\//) => fontes.filter((arquivo) => pastas.test(arquivo) && nomes.test(semComentario(arquivo))).sort();

  const PREDICADOS = /\b(canReadUserTarget|canManageUserTarget|canGrantUserAccessScopes|scopeFitsWithin)\b/;
  const CRUA = /\b(resolveActorAccessScope|resolveUserAccessScope|resolveCanonicalUserAccessScopes|RlsUserAccessScopeRepository|UserAccessScopeRepository|listByUserForTenant)\b/;
  assert.deepEqual(quemUsa(PREDICADOS), [
    "src/modules/attachments/attachment-entity-resolver.ts", // assinatura e carteira da pessoa, alcance efetivo em lote
    "src/modules/auth/routes/auth.routes.ts", // convite
    "src/modules/auth/services/identity-link.service.ts", // resets, alcance efetivo na transação
    "src/modules/auth/services/session-admin.service.ts", // sessões, alcance efetivo na transação
    "src/modules/commissions/commission-rate.service.ts", // ler o historico e gerir a taxa de outra pessoa
    "src/modules/commissions/commission.service.ts", // liquidar comissão de outra pessoa, alcance efetivo em lote
    "src/modules/core-saas/access-scope/effective-reach.ts", // a conta única e a conferência das escritas
    "src/modules/core-saas/access-scope/user-access-scope.ts", // a definição
    "src/modules/core-saas/routes/audit.routes.ts", // auditoria, alcance efetivo em lote
    "src/modules/core-saas/routes/roles.routes.ts", // pessoas de cada perfil, alcance efetivo em lote
    "src/modules/core-saas/routes/users.routes.ts", // ler e gravar alcance
    "src/modules/core-saas/services/personal-data.service.ts", // pendência pessoal com resolveUsersReach no mesmo tx
    "src/modules/core-saas/store/prisma-core-saas.store.ts", // gestor de unidade edita pelo cargo, com a conta única
    "src/modules/expense-management/expense-management.service.ts", // aprovação pelo alcance efetivo sobre o responsável
    "src/modules/field-dispatch/field-dispatch.controller.ts", // nomes dos operadores em lista e detalhe, alcance efetivo em lote
    "src/modules/field-dispatch/field-dispatch.service.ts", // escolher técnico no despacho, alcance efetivo em lote
    "src/modules/field-location/field-location.service.ts", // consultar posição de operadores, alcance efetivo em lote
    "src/modules/field-location/vehicle-position.repository.ts", // nome do técnico no carro do mapa, alcance efetivo em lote
    "src/modules/field-ops-realtime/field-ops-realtime.subscriber-filter.ts", // tempo real, alcance efetivo em lote
    "src/modules/fuel-logs/fuel-log.service.ts", // operador do abastecimento, alcance efetivo em lote
    "src/modules/impound/impound.service.ts", // liberação fora de hora, alcance efetivo em lote
    "src/modules/legacy-import/legacy-import-user-completion.ts", // pátios da pessoa trazida do sistema antigo, dentro do alcance de quem completa
    "src/modules/operator-profiles/operator-profile.service.ts", // ler e editar o perfil de operador de outra pessoa
    "src/modules/operator-profiles/responsible-access.ts", // ler e gerir responsáveis, alcance efetivo em lote
    "src/modules/parties/external-lookup/external-lookup.service.ts", // ler e gerir o teto de outra pessoa
    "src/modules/professional-statements/professional-statement.service.ts", // ler e montar o extrato de outra pessoa
    "src/modules/teams/team.service.ts", // integrantes da equipe, alcance efetivo em lote
    "src/modules/technician-performance/technician-performance.service.ts", // filtrar técnicos no desempenho, alcance efetivo em lote
    "src/modules/telemetry/telemetry.service.ts", // trajeto do profissional, alcance efetivo na transação da leitura
    "src/modules/vehicle-assignments/vehicle-assignment.service.ts", // técnico que recebe ou detém o carro, alcance efetivo em lote
    "src/modules/work-orders/approval.controller.ts", // nomes nas aprovações, alcance efetivo em lote
    "src/modules/work-orders/work-order.service.ts", // atribuir OS a outra pessoa, alcance efetivo em lote
  ]);
  for (const arquivo of ["src/modules/auth/services/identity-link.service.ts", "src/modules/auth/services/session-admin.service.ts"]) {
    assert.match(semComentario(arquivo), /\breadWriterAndTargetReach\(/, `${arquivo} usa alcance efetivo na transação`);
  }
  assert.match(semComentario("src/modules/core-saas/routes/audit.routes.ts"), /\bresolveUsersReach\(/, "auditoria usa alcance efetivo em lote");
  assert.match(semComentario("src/modules/field-ops-realtime/field-ops-realtime.subscriber-filter.ts"), /\bresolveUsersReach\b/, "tempo real usa alcance efetivo em lote");
  const despesas = semComentario("src/modules/expense-management/expense-management.service.ts");
  assert.match(despesas, /\breadApprovalReach\(/, "aprovação usa alcance efetivo na transação");
  assert.doesNotMatch(despesas, CRUA, "aprovação de despesa não usa a leitura crua");
  for (const rota of ["src/modules/auth/routes/auth.routes.ts", "src/modules/core-saas/routes/users.routes.ts"]) {
    assert.match(semComentario(rota), /\bresolveUserTargetReach\(/, `${rota} decide pela conta única`);
    assert.doesNotMatch(semComentario(rota), /\b(resolveActorAccessScope|resolveCanonicalUserAccessScopes|RlsUserAccessScopeRepository)\b/, `${rota} não lê a crua`);
  }
  // Quem, no núcleo de acesso, ainda encosta na leitura crua.
  assert.deepEqual(quemUsa(CRUA, /^src\/(app\.ts|modules\/(core-saas|auth)\/)/).filter((arquivo) => /resolveActorAccessScope|resolveCanonicalUserAccessScopes|AccessScopeRepository/.test(semComentario(arquivo))), [
    "src/modules/auth/routes/me.routes.ts", // resolve o alcance efetivo da própria sessão para o relatório de margem
    "src/modules/core-saas/access-scope/effective-reach.ts", // a conta única parte dela
    "src/modules/core-saas/access-scope/user-access-scope.ts", // a definição
    "src/modules/core-saas/access-scope/user-target-reach.ts", // só no modo memória, que não guarda perfil no banco
    "src/modules/core-saas/repositories/user-access-scope.repository.ts", // o leitor
    "src/modules/core-saas/store/prisma-core-saas.store.ts", // só confere se HÁ alcance gravado antes de promover a administrador
  ]);
  assert.match(
    semComentario("src/modules/auth/routes/me.routes.ts"),
    /return resolveEffectiveActorAccessScope\(new RlsUserAccessScopeRepository\(prisma\), \{ userId, tenantId \}\);/,
    "margem de veículos aplica o alcance efetivo da sessão",
  );
  const alvo = semComentario("src/modules/core-saas/access-scope/user-target-reach.ts");
  assert.match(alvo, /const actorScope = await reachOf\(input\.actorUserId, input\.tenantId\);\s*const targetScope = await reachOf\(input\.targetUserId, input\.tenantId\);/, "autor e alvo pela mesma função");
});

// Pergunta à própria guarda da rota, com uma pessoa sem permissão nenhuma, o que ela exige.
async function permissoesPedidas(rota: Rota): Promise<string[]> {
  const pedidas: string[] = [];
  for (const handle of rota.handles ?? []) {
    if (typeof handle !== "function" || !String(handle).includes("permission_required")) continue;
    let mensagem = "";
    const resposta = { status() { return this; }, setHeader() {}, getHeader() {}, json(corpo: { error?: { message?: string } }) { mensagem = corpo.error?.message ?? ""; return this; } };
    const pedido = { method: rota.method, baseUrl: "", path: rota.path, headers: {}, header() {}, get() {}, params: {}, query: {}, tenantContext: { tenantId: "t", userId: "u", roles: ["x"], permissions: [] } };
    await (handle as (...args: unknown[]) => unknown)(pedido, resposta, () => {});
    pedidas.push(...(/required: (.*)\.$/.exec(mensagem)?.[1]?.split(", ") ?? []));
  }
  return pedidas;
}
