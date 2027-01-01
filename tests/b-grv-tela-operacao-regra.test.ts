import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import { reportKeyApplies } from "../src/modules/core-saas/permissions/legacy-finance-reports.js";
import { dossierKeyApplies } from "../src/modules/core-saas/permissions/finance-dossier-reader.js";
import type { ScreenAccessEntry } from "../src/modules/navigation/screen-access.registry.js";
import { instalarRegistroDeCaminhos, percorrerApp } from "./helpers/route-walk.js";

// B-GRV-TELA-OPERACAO-PATIO (F1) — a matriz inteira: toda rota do app real × todos os perfis do sistema antigo e as somas.
// As rotas e os portões vêm da pilha do Express do app; cada resposta vem de chamar o PRÓPRIO portão. "Antes" é a regra de 18d908c39 (copiada só aqui) com o melhor cabeçalho possível.
// As listas são congeladas por NOME em fixtures/tela-operacao-abertas.json: operação nova na lista = parar e perguntar.

type Portao = (request: never, response: never, next: never) => Promise<void>;
type RotaComPortoes = {
  readonly operacao: string;
  readonly metodo: string;
  readonly caminho: string;
  readonly portoes: readonly { readonly chamar: Portao; readonly permissoes: readonly string[] }[];
  readonly telasAntes: readonly ScreenAccessEntry[];
  readonly telasDepois: readonly ScreenAccessEntry[];
};
type Ator = {
  readonly nome: string;
  readonly papeis: readonly Role[];
  readonly permissoes: ReadonlySet<string>;
  readonly negadas?: readonly string[];
  readonly comTelasDerivadas?: boolean;
};

const HISTORICO_REPASSE = [
  "GET /api/v1/legacy-archive/payouts",
  "GET /api/v1/legacy-archive/payouts/:groupId",
] as const;

const OPERACOES_771 = new Set<string>([
  "GET /api/v1/impound-processes/:processId/legal-restrictions",
  "POST /api/v1/impound-processes/:processId/legal-restrictions",
  "PATCH /api/v1/impound-processes/:processId/legal-restrictions/:restrictionId",
  "PATCH /api/v1/impound-processes/:processId/operational-profile",
]);

// A base exigia as ações de #771 e do histórico de Repasse, sem vínculo de tela.
const SEM_TELA_NA_BASE = new Set<string>([...OPERACOES_771, ...HISTORICO_REPASSE]);
// B-FROTA-INTERLIGADA F3: rotas que não existiam na base. Não há "antes" para comparar: vale a regra de hoje, permissão e tela ligada.
const NASCERAM_DEPOIS = new Set([
  "GET /api/v1/fleet-cards", "POST /api/v1/fleet-cards", "PATCH /api/v1/fleet-cards/:fleetCardId",
  "GET /api/v1/fleet-cards/invoices", "GET /api/v1/fleet-cards/invoices/titles",
]);
const LEITURA_ACERVO = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"];

async function carregarRotas(): Promise<{ readonly todas: readonly RotaComPortoes[]; readonly semCaminho: readonly string[] }> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  instalarRegistroDeCaminhos();
  const [{ createApp }, { screensForOperation }, { CoreSaasRegistry },
    { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/navigation/screen-access.registry.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const percurso = percorrerApp(createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))));
  const sondados = new Map<unknown, readonly string[] | null>();
  const todas: RotaComPortoes[] = [];
  for (const rota of percurso.rotas) {
    const portoes: { chamar: Portao; permissoes: readonly string[] }[] = [];
    for (const handler of rota.handles ?? []) {
      if (!String(handler).includes('"permission_required"')) continue;
      if (!sondados.has(handler)) sondados.set(handler, await permissoesDoPortao(handler as Portao));
      const permissoes = sondados.get(handler);
      if (permissoes) portoes.push({ chamar: handler as Portao, permissoes });
    }
    todas.push({
      operacao: `${rota.method} ${rota.path}`,
      metodo: rota.method,
      caminho: rota.path,
      portoes,
      telasAntes: screensForOperation(rota.method, rota.path),
      telasDepois: screensForOperation(rota.method, rota.path, { routeTemplate: true }),
    });
  }
  return { todas, semCaminho: percurso.semCaminho };
}

async function permissoesDoPortao(chamar: Portao): Promise<readonly string[] | null> {
  const resposta = await chamarPortao(chamar, "GET", "/", { nome: "sonda", papeis: ["legacy_consultation"], permissoes: new Set() });
  const lista = /required: (.+)\.$/.exec(resposta?.mensagem ?? "")?.[1];
  return resposta?.motivo === "permission_required" && lista ? lista.split(", ") : null;
}

const contextos = new WeakMap<Ator, object>();
function contextoDe(ator: Ator): object {
  let contexto = contextos.get(ator);
  if (!contexto) {
    contexto = {
      tenantId: "org",
      userId: "pessoa",
      roles: ator.papeis,
      permissions: [...ator.permissoes] as Permission[],
      explicitPermissions: false,
      deniedPermissions: ator.negadas ?? [],
    };
    contextos.set(ator, contexto);
  }
  return contexto;
}

async function chamarPortao(chamar: Portao, metodo: string, caminho: string, ator: Ator, cabecalho?: string, query: Readonly<Record<string, string>> = {}) {
  let recusa: { motivo: string; mensagem: string } | null = null;
  let passou = false;
  const resposta = {
    status() { return this; },
    json(corpo: { error: { reason: string; message: string } }) {
      recusa = { motivo: corpo.error.reason, mensagem: corpo.error.message };
      return this;
    },
  };
  await chamar(
    {
      method: metodo,
      baseUrl: "",
      query,
      path: caminho,
      route: { path: caminho },
      header: (nome: string) => (nome.toLowerCase() === "x-screen-path" ? cabecalho : undefined),
      tenantContext: contextoDe(ator),
    } as never,
    resposta as never,
    (() => { passou = true; }) as never,
  );
  if (!passou && !recusa) throw new Error(`portão sem resposta: ${metodo} ${caminho}`);
  return recusa as { motivo: string; mensagem: string } | null;
}

/** `null` = todos os portões da rota deixam passar; senão, o motivo da primeira recusa. */
async function respostaDaRota(rota: RotaComPortoes, ator: Ator, cabecalho?: string, query: Readonly<Record<string, string>> = {}): Promise<string | null> {
  for (const portao of rota.portoes) {
    const recusa = await chamarPortao(portao.chamar, rota.metodo, rota.caminho, ator, cabecalho, query);
    if (recusa) return recusa.motivo;
  }
  return null;
}

/**
 * A conta da permissão, feita à parte do middleware. Para quem tem `impound:read` só pelo perfil financeiro, a chave vale
 * apenas na ficha (D-DONO-0101-FINANCEIRO-CONSULTA-FICHA); a lista dessas rotas é provada em trem-aj-financeiro-so-ficha.
 */
function temAsPermissoes(rota: RotaComPortoes, ator: Ator): boolean {
  return rota.portoes.every((portao) => portao.permissoes.some((permissao) => ator.permissoes.has(permissao)
    && (permissao !== "impound:read" || dossierKeyApplies(ator.papeis, rota.metodo, rota.caminho))
    && reportKeyApplies({ roles: ator.papeis, permissions: [...ator.permissoes] }, permissao, rota.caminho)));
}

const segmentos = (caminho: string) => caminho.toLowerCase().replace(/\?.*$/, "").split("/").filter(Boolean);
const mesmaPagina = (tela: ScreenAccessEntry, caminho: string) => {
  const molde = segmentos(tela.path);
  const real = segmentos(caminho);
  return molde.length === real.length && molde.every((parte, indice) => parte.startsWith(":") || parte === real[indice]);
};

/** A regra ANTIGA com o melhor cabeçalho possível: algum caminho de página faria esta chamada passar? */
function passavaAntes(rota: RotaComPortoes, ator: Ator): boolean {
  if (!temAsPermissoes(rota, ator)) return false;
  // Tabela aprovada em 01/01: tela da Frota no perfil passa a integrar a baseline.
  if (!ator.negadas?.length && rota.telasDepois.some(tela => FROTA.has(tela.permission) && ator.permissoes.has(tela.permission))) return true;
  // D-DONO-0101-FROTA-TABELA-APROVADA: consulta de veículos já nasce no perfil.
  if (["/api/v1/vehicles", "/api/v1/vehicles/:vehicleId"].includes(rota.caminho)) {
    return ator.permissoes.has("screen:registry.vehicles");
  }
  if (rota.operacao === "GET /api/v1/yards" && !ator.negadas?.length) {
    return rota.telasDepois.some(tela => ator.permissoes.has(tela.permission))
      || catalogo.resolvePermissionsForRoles(ator.papeis.filter(role => !role.startsWith("legacy_"))).includes("yard:read");
  }
  if (NASCERAM_DEPOIS.has(rota.operacao)) return rota.telasDepois.some((tela) => ator.permissoes.has(tela.permission));
  if (rota.telasAntes.length === 0 || SEM_TELA_NA_BASE.has(rota.operacao)) return true;
  return rota.telasAntes.some((pagina) => {
    const cabecalho = pagina.path.replace(/:\w+/g, "x");
    return rota.portoes.every((portao) => {
      // A Auditoria listava Usuários sem declarar a ação no catálogo da base.
      const escolhida = rota.telasAntes.find(
        (tela) => mesmaPagina(tela, cabecalho)
          && (
            (rota.operacao === "GET /api/v1/users" && tela.id === "tenant.auditWeb")
            || tela.actionPermissions.length === 0
            || portao.permissoes.some((permissao) => tela.actionPermissions.includes(permissao))
          ),
      );
      if (rota.operacao === "GET /api/v1/users" && escolhida?.id === "tenant.auditWeb" && ator.comTelasDerivadas) {
        return true;
      }
      return escolhida !== undefined && ator.permissoes.has(escolhida.permission);
    });
  });
}

type Congelado = {
  readonly abremPerfilSozinho: Record<string, readonly string[]>;
  // Com as chaves de tela derivadas JÁ no contexto (o modelo da crítica do plano): só o que a tela não listava.
  readonly abremPerfisSomados: readonly string[];
  // No contexto real de hoje, em que o papel moderno não tem chave de tela gravada: tudo o que a soma perdia (D4).
  readonly abremPerfisSomadosContextoReal: readonly string[];
  readonly telaDesligadaSegueRecusando: readonly string[];
  readonly residuoSomaSemModulo: readonly string[];
};

const [{ todas, semCaminho }, catalogo, legado, registro] = await Promise.all([
  carregarRotas(),
  import("../src/modules/core-saas/permissions/catalog.js"),
  import("../src/modules/core-saas/permissions/legacy-access.catalog.js"),
  import("../src/modules/navigation/screen-access.registry.js"),
]);
const congelado = JSON.parse(await readFile(new URL("./fixtures/tela-operacao-abertas.json", import.meta.url), "utf8")) as Congelado;

const rotas = todas.filter((rota) => rota.portoes.length > 0);
const ANTIGOS = legado.LEGACY_ACCESS_ROLE_KEYS as readonly Role[];
const MODERNOS = catalogo.DEFAULT_ROLES.filter((papel) => !papel.startsWith("legacy_"));
const PRINCIPAIS = legado.LEGACY_FIXED_ACCESS_PROFILES.filter((perfil) => perfil.kind === "principal").map((perfil) => perfil.key as Role);
const COMPLEMENTOS = legado.LEGACY_FIXED_ACCESS_PROFILES.filter((perfil) => perfil.kind === "complement").map((perfil) => perfil.key as Role);
const FROTA = new Set<string>(legado.FLEET_SCREEN_PERMISSION_KEYS);
const pares = (de: readonly Role[], com: readonly Role[]) => de.flatMap((a) => com.map((b) => [a, b]));
const duplas = (de: readonly Role[]) => de.flatMap((a, indice) => de.slice(indice + 1).map((b) => [a, b]));

function ator(papeis: readonly Role[], negadas: readonly string[] = []): Ator {
  const permissoes = new Set<string>(catalogo.resolvePermissionsForRoles(papeis));
  for (const chave of negadas) permissoes.delete(chave);
  return { nome: papeis.join("+"), papeis, permissoes, negadas };
}

const MODULOS = [...new Set(registro.SCREEN_ACCESS_CATALOG.flatMap((tela) => tela.modules))];
function atorComDerivadas(papeis: readonly Role[]): Ator {
  const quem = ator(papeis);
  return {
    ...quem,
    comTelasDerivadas: true,
    permissoes: new Set([...quem.permissoes, ...registro.deriveScreenPermissions([...quem.permissoes], MODULOS)]),
  };
}

function recusasNovas(quem: Ator): string[] {
  const recusas: string[] = [];
  // Antes, o contexto com derivação abria Usuários pela tela de Auditoria sem exigir audit.read.
  if (quem.comTelasDerivadas && quem.permissoes.has("users.read")
    && !quem.permissoes.has("screen:tenant.usersWeb") && !quem.permissoes.has("screen:tenant.auditWeb")) {
    recusas.push("GET /api/v1/users");
  }
  // No Repasse geral, a concessão nominal é separada das três ações de leitura do acervo.
  if (LEITURA_ACERVO.every((chave) => quem.permissoes.has(chave)) && !quem.permissoes.has("screen:finance.payouts")) {
    recusas.push(...HISTORICO_REPASSE);
  }
  if (!quem.permissoes.has("screen:patios.processDetail")) {
    const modernos = new Set<string>(catalogo.resolvePermissionsForRoles(quem.papeis.filter((papel) => !papel.startsWith("legacy_"))));
    const telaDoModerno = ["impound:read", "presentation:read"]
      .some((chave) => modernos.has(chave) && quem.permissoes.has(chave));
    for (const operacao of OPERACOES_771) {
      const acao = operacao.startsWith("GET ") ? "impound:read" : "impound:update";
      const abrePeloModerno = telaDoModerno && modernos.has(acao);
      if (quem.permissoes.has(acao) && !abrePeloModerno) recusas.push(operacao);
    }
  }
  return recusas.map((operacao) => `${quem.nome} ${operacao} screen_permission_required`);
}

async function comparar(grupos: readonly (readonly Role[])[], criar: (papeis: readonly Role[]) => Ator = ator) {
  const abre = new Map<string, Set<string>>();
  const fecha: string[] = [];
  const semPermissaoMudou: string[] = [];
  const frotaAberta: string[] = [];
  for (const papeis of grupos) {
    const quem = criar(papeis);
    for (const rota of rotas) {
      const depois = await respostaDaRota(rota, quem);
      const antes = passavaAntes(rota, quem);
      if (!temAsPermissoes(rota, quem)) {
        // O motivo pode ser o da tela quando o PRIMEIRO portão passa e a tela barra antes do segundo; nunca `null`.
        if (depois === null) semPermissaoMudou.push(`${quem.nome} ${rota.operacao}`);
        continue;
      }
      if (depois === null && !antes) {
        (abre.get(rota.operacao) ?? abre.set(rota.operacao, new Set()).get(rota.operacao)!).add(quem.nome);
        if (rota.telasDepois.some((tela) => FROTA.has(tela.permission))) frotaAberta.push(`${quem.nome} ${rota.operacao}`);
      }
      if (depois !== null && antes) fecha.push(`${quem.nome} ${rota.operacao} ${depois}`);
    }
  }
  return { abre, fecha, semPermissaoMudou, frotaAberta };
}

const nomes = (mapa: ReadonlyMap<string, unknown>) => [...mapa.keys()].sort();

test("T-TOP-01 todas as rotas x todos os perfis: as diferenças se limitam às listas congeladas", async (t) => {
  // Primeiro o básico, sem a sonda dos portões: sem a permissão, 403 por permissão, com qualquer tela.
  const { requirePermission } = await import("../src/modules/core-saas/middleware/rbac.middleware.js");
  const semPermissao = await chamarPortao(requirePermission("release:approve") as unknown as Portao, "POST", "/api/v1/impound-processes/:processId/release/approve", ator(["legacy_yard_operator"]), "/patios/liberacoes");
  assert.equal(semPermissao?.motivo, "permission_required", "quem não tem a permissão da operação não passa");
  assert.deepEqual(semCaminho, [], "toda rota do app tem caminho legível");
  assert.ok(todas.length >= 779 && rotas.length >= 640, `a matriz não pode encolher: ${todas.length} rotas, ${rotas.length} com portão`);
  assert.equal(ANTIGOS.length, 18);

  const sozinhos = await comparar(ANTIGOS.map((papel) => [papel]));
  assert.deepEqual(sozinhos.semPermissaoMudou, []);
  assert.deepEqual(sozinhos.fecha.sort(), ANTIGOS.flatMap((papel) => recusasNovas(ator([papel]))).sort());
  assert.deepEqual(sozinhos.frotaAberta, []);
  assert.deepEqual(
    Object.fromEntries(nomes(sozinhos.abre).map((operacao) => [operacao, [...sozinhos.abre.get(operacao)!].sort()])),
    congelado.abremPerfilSozinho,
  );

  const grupos: Record<string, readonly (readonly Role[])[]> = {
    "principal + complemento": pares(PRINCIPAIS, COMPLEMENTOS),
    "principal + principal": duplas(PRINCIPAIS),
    "antigo + moderno": pares(ANTIGOS, MODERNOS),
    "principal + 2 modernos": PRINCIPAIS.flatMap((a) => duplas(MODERNOS).map((par) => [a, ...par])),
  };
  const somadas = new Set<string>();
  const somadasReal = new Set<string>();
  let atores = ANTIGOS.length;
  for (const [nome, lista] of Object.entries(grupos)) {
    atores += lista.length;
    for (const [criar, destino] of [[atorComDerivadas, somadas], [ator, somadasReal]] as const) {
      const resultado = await comparar(lista, criar);
      assert.deepEqual(resultado.semPermissaoMudou, [], nome);
      assert.deepEqual(resultado.fecha.sort(), lista.flatMap((papeis) => recusasNovas(criar(papeis))).sort(), nome);
      assert.deepEqual(resultado.frotaAberta, [], `${nome}: a Frota respeita as telas do perfil aprovado`);
      for (const operacao of nomes(resultado.abre)) destino.add(operacao);
    }
  }
  // GET /fiscal/documents/report nasceu com o B-LEG-M07-07, já com todos os portões: só quem soma as permissões abre.
  // GET /reports/stock entrou com a tela Estoque em custódia (B-LEG-M13-03 F2): a rota ganhou tela classificada e os portões
  // dela não mudaram. Medido contra a versão sem a tela, perfil a perfil e em toda soma: ninguém a mais abre.
  // As 8 ações da volta do sistema antigo passaram a declarar a tela dona: antes bastava a permissão, agora a tela também
  // precisa estar ligada. Ninguém a mais abre.
  assert.deepEqual([...somadas].sort(), congelado.abremPerfisSomados);
  assert.deepEqual([...somadasReal].sort(), congelado.abremPerfisSomadosContextoReal);
  t.diagnostic(`rotas=${todas.length} com portão=${rotas.length} atores=${atores} abrem: sozinho=${Object.keys(congelado.abremPerfilSozinho).length} somados=${somadas.size} somados no contexto real=${somadasReal.size}`);
});

// Congelada aqui de propósito: operação nova nesta lista = parar e perguntar.
const CAIXA_DO_BALCAO = [
  "GET /api/v1/yard-cash-sessions",
  "GET /api/v1/yard-cash-sessions/:cashSessionId",
  "GET /api/v1/yard-cash-sessions/cash-out-limit",
  "GET /api/v1/yard-cash-sessions/cash-outs/pending",
  "PATCH /api/v1/yard-cash-sessions/cash-out-limit",
  // Entrada avulsa e estorno dela: autorizados pelo dono em D-DONO-2712-CAIXA-BOTOES.
  "POST /api/v1/yard-cash-sessions/:cashSessionId/cash-ins",
  "POST /api/v1/yard-cash-sessions/:cashSessionId/cash-outs",
  "POST /api/v1/yard-cash-sessions/:cashSessionId/close",
  "POST /api/v1/yard-cash-sessions/cash-ins/:cashInId/reverse",
  "POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/approve",
  "POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/reject",
  "POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/reverse",
  "POST /api/v1/yard-cash-sessions/open",
];

const TITULOS_POR_LADO = [
  "GET /api/v1/financial-titles",
  "GET /api/v1/financial-titles/:financialTitleId",
  "GET /api/v1/financial-titles/next-document",
  "POST /api/v1/financial-titles",
  "POST /api/v1/financial-titles/:financialTitleId/pay",
];

test("T-TOP-02 títulos: um deny nominal preserva o portão da outra tela", async () => {
  const telas = ["screen:finance.payables", "screen:finance.receivables"] as const;
  for (const operacao of TITULOS_POR_LADO) {
    const rota = rotas.find((item) => item.operacao === operacao);
    assert.ok(rota, operacao);
    for (const tela of telas) {
      const quem = ator(["legacy_finance"], [tela]);
      assert.equal(await respostaDaRota(rota, quem), null, `${operacao} sem ${tela}`);
    }
    const semTelas = ator(["legacy_finance"], [...telas]);
    assert.equal(await respostaDaRota(rota, semTelas), "screen_permission_required", operacao);
  }
});

test("P-TELA-NEGADA-FECHA-O-OUTRO-LADO: o portão encaminha o lado ligado e o serviço preserva a recusa", async () => {
  const { canActOnTitle, titleOperationScreenDirections } = await import("../src/modules/financial-titles/financial-title.access.js");
  for (const [negada, ladoNegado, ladoLigado] of [
    ["screen:finance.receivables", "receivable", "payable"],
    ["screen:finance.payables", "payable", "receivable"],
  ] as const) {
    const quem = ator(["legacy_finance"], [negada]);
    for (const operacao of TITULOS_POR_LADO) {
      const rota = rotas.find((item) => item.operacao === operacao);
      assert.ok(rota, operacao);
      assert.equal(await respostaDaRota(rota, quem), null, `${operacao}: ${ladoLigado}`);
    }
    for (const papel of ["legacy_finance", "finance"] as const) {
      const contexto = { roles: [papel], permissions: ["financial_titles:create", "financial_titles:read", "screen:finance.receivables", "screen:finance.payables"] as const, deniedPermissions: [negada] };
      const actor = { ...contexto, screenedDirections: titleOperationScreenDirections(contexto) };
      for (const acao of ["create", "read"] as const) {
        assert.equal(canActOnTitle(actor, acao, ladoLigado), true);
        assert.equal(canActOnTitle(actor, acao, ladoNegado), false);
      }
    }
  }
});

test("T-TOP-02 cabeçalho não decide; sem nenhuma tela ligada é 403; perfil somado não perde acesso", async (t) => {
  // Cabeçalho: nenhum, falso, e o de cada tela do catálogo que mais confundia a regra antiga.
  for (const papel of ANTIGOS) {
    const quem = ator([papel]);
    for (const rota of rotas.filter((item) => item.telasDepois.length > 0)) {
      const semCabecalho = await respostaDaRota(rota, quem);
      for (const pagina of ["/pagina/que-nao-existe", "/patios/processos/x", ...rota.telasDepois.map((tela) => tela.path)]) {
        assert.equal(await respostaDaRota(rota, quem, pagina), semCabecalho, `${papel} ${rota.operacao} ${pagina}`);
      }
    }
  }

  // Desligar telas: TODA combinação de telas ligadas à operação. Com alguma desligada nominalmente, nada passa a abrir
  // que a regra antiga recusasse, e nada fecha; com todas desligadas, 403 da tela, com qualquer cabeçalho.
  const abriu: string[] = [];
  const abriuNoCaixa = new Set<string>();
  const abriuNoPortaoDeTitulos = new Map([
    ["GET /api/v1/financial-titles", 0],
    ["GET /api/v1/financial-titles/:financialTitleId", 0],
  ]);
  const decidiuNoServicoDeTitulos = new Set<string>();
  const fechou: string[] = [];
  let combinacoes = 0;
  const seguemRecusadas = new Set<string>();
  for (const papeis of [...ANTIGOS.map((papel) => [papel]), ...pares(ANTIGOS, MODERNOS)]) {
    const inteiro = ator(papeis);
    for (const rota of rotas.filter((item) => item.telasDepois.length > 0 && temAsPermissoes(item, inteiro))) {
      const chaves = [...new Set(rota.telasDepois.map((tela) => tela.permission as string))];
      for (let mascara = 1; mascara < 2 ** chaves.length; mascara += 1) {
        const negadas = chaves.filter((_, indice) => mascara & (1 << indice));
        const quem = ator(papeis, negadas);
        if (!temAsPermissoes(rota, quem)) continue;
        combinacoes += 1;
        const leituraDoAcervo = rota.metodo === "GET"
          && ["/api/v1/legacy-archive/records", "/api/v1/legacy-archive/summary"].includes(rota.caminho);
        if (leituraDoAcervo && negadas.includes("screen:finance.archive")) {
          // Main e0ed6053d: com a permissão da rota, a leitura do Acervo sem screen continua permitida.
          const contexto = quem.nome + " " + rota.operacao;
          const leitorDoAcervo = ator(papeis, ["screen:finance.archive"]);
          assert.equal(await respostaDaRota(rota, leitorDoAcervo), null, contexto + " leitura do Acervo");
          assert.equal(await respostaDaRota(rota, quem, undefined, { screen: "finance" }), "screen_permission_required", contexto);
          assert.equal(await respostaDaRota(rota, quem, "/finance?aba=arquivo", { screen: "finance" }), "screen_permission_required", contexto);
          continue;
        }
        const depois = await respostaDaRota(rota, quem);
        const rotulo = `${quem.nome} ${rota.operacao} sem ${negadas.join(",")}`;
        if (SEM_TELA_NA_BASE.has(rota.operacao)) {
          const tela = OPERACOES_771.has(rota.operacao) ? "screen:patios.processDetail" : "screen:finance.payouts";
          const esperado = negadas.includes(tela) || !quem.permissoes.has(tela) ? "screen_permission_required" : null;
          assert.equal(depois, esperado, rotulo);
          assert.equal(await respostaDaRota(rota, quem, rota.telasDepois[0]!.path), esperado, rotulo);
          continue;
        }
        if (negadas.length === chaves.length) {
          // As abas Pagos e Recebidos usam o seletor com permissão de ação, mesmo com todas as telas de conta negadas.
          const consumidorDaLista = rota.operacao === "GET /api/v1/financial-accounts"
            && quem.permissoes.has("financial_entries:read")
            && ["financial_titles:read", "financial_payables:read", "financial_receivables:read"].some(chave => quem.permissoes.has(chave));
          const esperado = consumidorDaLista ? null : "screen_permission_required";
          assert.equal(depois, esperado, rotulo);
          assert.equal(await respostaDaRota(rota, quem, rota.telasDepois[0]!.path), esperado, `${rotulo}, cabeçalho forjado`);
        }
        const mudouLigacao = rota.telasAntes.map((tela) => tela.id).join() !== rota.telasDepois.map((tela) => tela.id).join();
        // A main não tinha a tela da projeção financeira. Na chamada sem screen=finance,
        // o melhor cabeçalho antigo podia escolher apenas as telas próprias do Acervo.
        const antes = passavaAntes(leituraDoAcervo
          ? { ...rota, telasAntes: rota.telasAntes.filter(tela => tela.id !== "finance.archive") }
          : rota, quem);
        if (depois === null && !antes && !mudouLigacao) {
          // B-PAGINA-DO-CAIXA — no caixa do balcão cada tela responde sozinha; só essas operações, e só com a outra ligada.
          if (CAIXA_DO_BALCAO.includes(rota.operacao)) {
            assert.ok(negadas.length < chaves.length, rotulo);
            abriuNoCaixa.add(rota.operacao);
          } else {
            const aberturas = abriuNoPortaoDeTitulos.get(rota.operacao);
            if (aberturas !== undefined && negadas.length === 1 && negadas[0] === "screen:finance.receivables"
              && quem.permissoes.has("screen:finance.payables")) {
              abriuNoPortaoDeTitulos.set(rota.operacao, aberturas + 1);
            } else if (aberturas === undefined && TITULOS_POR_LADO.includes(rota.operacao)) {
              assert.ok(negadas.length < chaves.length, rotulo);
              decidiuNoServicoDeTitulos.add(rota.operacao);
            } else {
              abriu.push(rotulo);
            }
          }
        }
        const negouUsuarios = rota.operacao === "GET /api/v1/users" && negadas.includes("screen:tenant.usersWeb");
        // Auditoria não declara a ação do cadastro de usuários. Sua tela não repõe a tela negada.
        if (negouUsuarios) assert.equal(depois, "screen_permission_required", rotulo);
        else if (depois !== null && antes && !mudouLigacao) fechou.push(rotulo);
        if (papeis.length === 1 && negadas.length === 1 && depois !== null && rota.telasDepois.some((tela) => quem.permissoes.has(tela.permission))) {
          seguemRecusadas.add(`${negadas[0]} :: ${rota.operacao}`);
        }
      }
    }
  }
  assert.deepEqual(abriu, []);
  assert.deepEqual([...abriuNoCaixa].sort(), [...CAIXA_DO_BALCAO].sort());
  assert.deepEqual([...decidiuNoServicoDeTitulos].sort(), TITULOS_POR_LADO.filter((operacao) => !abriuNoPortaoDeTitulos.has(operacao)).sort());
  assert.deepEqual(fechou, []);
  assert.equal(abriuNoPortaoDeTitulos.get("GET /api/v1/financial-titles"), 94);
  assert.equal(abriuNoPortaoDeTitulos.get("GET /api/v1/financial-titles/:financialTitleId"), 94);

  // O portão genérico deixa a leitura chegar ao serviço. No detalhe, T-TOP-03 (-db) prova a recusa
  // do título real a receber, o sucesso do título a pagar e o erro para o id desconhecido.
  const [{ FinancialTitleController }, { FinancialTitleService },
    { InMemoryFinancialTitleRepository, InMemoryFinancialPeriodCloseRepository }] = await Promise.all([
    import("../src/modules/financial-titles/financial-title.controller.js"),
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/financial-titles/financial-title.repository.js"),
  ]);
  const repositorio = new InMemoryFinancialTitleRepository();
  const consultas = t.mock.method(repositorio, "list");
  const servico = new FinancialTitleService(repositorio, new InMemoryFinancialPeriodCloseRepository(), async () => true);
  const controlador = new FinancialTitleController(async () => servico);
  const listarSemView = (quem: Ator) => controlador.list({
    tenantContext: contextoDe(quem),
    method: "GET",
    get: () => undefined,
    query: {},
  } as unknown as Parameters<typeof controlador.list>[0]);

  const soPagar = ator(["legacy_finance"], ["screen:finance.receivables"]);
  await listarSemView(soPagar);
  assert.equal(consultas.mock.callCount(), 1);
  assert.deepEqual(consultas.mock.calls[0]?.arguments[0].directions, ["payable"]);

  const ambasNegadas = ator(["legacy_finance"], ["screen:finance.receivables", "screen:finance.payables"]);
  await assert.rejects(() => listarSemView(ambasNegadas), { statusCode: 403, reason: "screen_permission_required" });
  assert.equal(consultas.mock.callCount(), 1, "nenhuma consulta com as duas telas negadas");
  // Os casos em que outra tela ligada existe e, mesmo assim, desligar UMA continua recusando (o alcance é pergunta do dono).
  assert.deepEqual([...seguemRecusadas].sort(), congelado.telaDesligadaSegueRecusando);

  // Perfis somam: os oito do plano, com um perfil principal e com um complemento (que não traz chave de tela nenhuma). O que
  // o papel moderno abre sozinho, a soma abre, fora a Frota e o resíduo abaixo.
  // RESÍDUO CONGELADO POR NOME: operação cujas telas não têm módulo no registro (Acessos e Sessões) não deriva; já era
  // recusada nessas somas e segue recusada.
  const residuo: string[] = [];
  for (const moderno of ["manager", "tenant_admin", "operator", "field_dispatcher", "auditor", "field_technician", "finance", "inventory"] as const) {
    for (const antigo of ["legacy_yard_operator", "legacy_complement_void_impound"] as const) {
      const perdidas: string[] = [];
      for (const rota of rotas) {
        if (await respostaDaRota(rota, ator([moderno])) !== null) continue;
        if (await respostaDaRota(rota, ator([antigo, moderno])) !== null) perdidas.push(rota.operacao);
      }
      const semFrota = perdidas.filter((operacao) => !rotas.find((rota) => rota.operacao === operacao)!.telasDepois.some((tela) => FROTA.has(tela.permission)));
      const semModulo = semFrota.filter((operacao) => rotas.find((rota) => rota.operacao === operacao)!.telasDepois.every((tela) => tela.modules.length === 0));
      residuo.push(...semModulo.map((operacao) => `${antigo}+${moderno} ${operacao}`));
      assert.deepEqual(semFrota.filter((operacao) => !semModulo.includes(operacao)), [], `${antigo}+${moderno}`);
    }
  }
  assert.deepEqual(residuo.sort(), congelado.residuoSomaSemModulo);
  // A soma não empresta tela: a permissão que só o complemento dá continua pedindo a tela dele, como hoje.
  const titulos = rotas.find((rota) => rota.operacao === "GET /api/v1/financial-titles")!;
  const complemento = ator(["legacy_complement_manage_financial_titles", "field_technician"]);
  assert.ok(temAsPermissoes(titulos, complemento));
  assert.equal(await respostaDaRota(titulos, complemento), "screen_permission_required");
  t.diagnostic(`combinações de tela desligada=${combinacoes} · seguem recusadas=${seguemRecusadas.size}`);
});

test("T-TOP-04 nome literal não casa com parâmetro e nenhuma rota fica solta", () => {
  const ids = (telas: RotaComPortoes["telasAntes"]) => telas.map((tela) => tela.id).sort().join(",");
  const esperado: Record<string, string> = {
    "GET /api/v1/approvals/pending": "operations.approvals",
    "GET /api/v1/financial-titles/next-document": "finance.payables,finance.receivables",
    // B-LEG-M07-07 — a lista de notas é da tela Documentos fiscais e do painel da nota nas telas do processo.
    "GET /api/v1/fiscal/documents": "finance.fiscalDocuments,patios.processDetail,patios.processes",
    // Relatório de títulos consulta as contrapartes; o cadastro continua consumidor das mesmas leituras.
    "GET /api/v1/customers": "registry.customers,reports.financialTitles",
    "GET /api/v1/customers/:customerId": "registry.customers,reports.financialTitles",
    "GET /api/v1/suppliers": "registry.suppliers,reports.financialTitles",
    "GET /api/v1/suppliers/:supplierId": "registry.suppliers,reports.financialTitles",
    "GET /api/v1/fuel-logs/summary": "fleet.fuel",
    // B-FROTA-INTERLIGADA: nome literal não casa com o parâmetro /fuel-logs/:fuelLogId.
    "GET /api/v1/fuel-logs/fleet-consumption": "",
    // B-FROTA-INTERLIGADA: os três moldes literais não herdam a tela de um detalhe por :id.
    "GET /api/v1/fuel-logs/payable-review": "",
    "GET /api/v1/maintenance-orders/payable-review": "",
    "GET /api/v1/fines/payable-review": "",
    "GET /api/v1/insurance-policies/payable-review": "",
    // B-LEG-M04-07a/07d: a lista serve aos seletores e o detalhe tem as telas Contas e Extrato.
    "GET /api/v1/financial-accounts": "finance.accounts,finance.cheques,finance.dashboard,finance.payables,finance.receivables,finance.reconciliation,finance.statement,patios.yardDetail,patios.yards,reports.financialTitles",
    "GET /api/v1/financial-accounts/:financialAccountId": "finance.accounts,finance.cheques,finance.statement",
    "GET /api/v1/financial-accounts/:financialAccountId/statement": "finance.statement",
    "GET /api/v1/financial-entries/reconciliation-policy": "finance.reconciliation",
    "GET /api/v1/cost-centers": "registry.financialClassifications,reports.financialTitles",
    "GET /api/v1/legacy-archive/summary": "finance.archive,finance.dashboard,tenant.legacyArchive,tenant.legacyArchiveAccessLog,tenant.legacyArchiveMedia",
    "GET /api/v1/legacy-archive/payouts": "finance.payouts,patios.processDetail,patios.yardDetail",
    "GET /api/v1/legacy-archive/payouts/:groupId": "finance.payouts",
    "GET /api/v1/impound-processes/auction-funnel": "patios.auctions",
    "GET /api/v1/impound-processes/branch-options": "patios.processes",
    "GET /api/v1/impound-processes/entry-charge-preview": "patios.processes",
    "GET /api/v1/impound-processes/exit-aggregates": "patios.judicialRemovals,patios.otherDestinations",
    "GET /api/v1/impound-processes/spot-options": "patios.processDetail,patios.yardDetail",
    "GET /api/v1/impound-processes/yard-transfers": "patios.processes",
    "GET /api/v1/impound-processes/:processId/yard-transfer-options": "patios.processDetail",
    // Confirmação da vistoria antiga: lida pela lista e pelo detalhe do processo.
    "GET /api/v1/impound-processes/:processId/legacy-inspection-confirmation": "patios.processDetail,patios.processes",
    "GET /api/v1/auction-pickups": "patios.auctions",
    "GET /api/v1/impound-processes/:processId/inspection": "patios.processDetail,patios.processes,patios.yardDetail",
    "GET /api/v1/impound-processes/:processId/inspection/suggestion": "patios.processDetail,patios.yardDetail",
    // A opção de viatura tem permissão própria e não herda a tela da rota /work-orders/:workOrderId.
    "GET /api/v1/work-orders/vehicle-options": "",
    // Seletor compartilhado da Frota; o portão próprio exige tela e leitura.
    "GET /api/v1/vehicles/options": "",
    "GET /api/v1/provider-vehicles": "patios.processDetail,patios.yardDetail,registry.providerVehicles",
    "PATCH /api/v1/provider-vehicles/:vehicleId": "patios.processDetail,patios.yardDetail,registry.providerVehicles",
    "GET /api/v1/auction-pickups/export": "patios.auctions",
    "GET /api/v1/auction-pickups/exports/:exportJobId": "patios.auctions",
    "GET /api/v1/inventory-items/consumption-ranking": "inventory.items",
    // B-PAGINA-DO-CAIXA F2 — movimento e histórico são só da tela Caixa.
    "GET /api/v1/yard-cash-sessions/movements": "patios.cash",
    "GET /api/v1/yard-cash-sessions/history": "patios.cash",
    "GET /api/v1/price-tables/yard-sheets": "patios.tariffs,patios.yardDetail,registry.priceTables",
    // A ficha do processo mostra os dados do pátio em que o veículo está.
    "GET /api/v1/yards": "fleet.purchase-orders,fleet.purchase-quotes,patios.yards",
    "GET /api/v1/yards/:yardId": "patios.processDetail,patios.yardDetail,patios.yards",
  };
  for (const [operacao, telas] of Object.entries(esperado)) {
    const rota = todas.find((item) => item.operacao === operacao);
    assert.ok(rota, `${operacao} existe`);
    assert.equal(ids(rota.telasDepois), telas, operacao);
  }
  // As duas da F0 ainda não existem aqui; nascem ligadas.
  for (const nome of ["entry-options", "entry-charge-suggestion"]) {
    assert.equal(ids(registro.screensForOperation("GET", `/api/v1/impound-processes/${nome}`, { routeTemplate: true })), "patios.processes");
  }
  const mudaram = todas.filter((rota) => ids(rota.telasAntes) !== ids(rota.telasDepois)).map((rota) => rota.operacao);
  assert.deepEqual(mudaram.filter((operacao) => !(operacao in esperado) && !operacao.endsWith("/entry-options") && !operacao.endsWith("/entry-charge-suggestion")), []);
  // Os moldes literais não herdam as telas de detalhe da OS ou da Frota.
  assert.deepEqual(todas.filter((rota) => rota.telasAntes.length > 0 && rota.telasDepois.length === 0).map((rota) => rota.operacao), [
    "GET /api/v1/work-orders/vehicle-options",
    "GET /api/v1/vehicles/options",
    "GET /api/v1/fuel-logs/payable-review",
    "GET /api/v1/fuel-logs/fleet-consumption",
    "GET /api/v1/maintenance-orders/payable-review",
    "GET /api/v1/fines/payable-review",
    "GET /api/v1/insurance-policies/payable-review",
  ]);

  // Toda ligação embutida aponta para uma tela que existe.
  for (const tela of Object.keys(registro.SCREEN_EMBEDDED_OPERATIONS)) {
    assert.ok(registro.SCREEN_ACCESS_CATALOG.some((item) => item.id === tela), tela);
  }
  // Caminho REAL (sem o molde da rota) segue o casamento de sempre: um id não vira operação solta.
  assert.deepEqual(
    registro.screensForOperation("GET", "/api/v1/impound-processes/0b0e7c1e-0000-4000-8000-000000000000").map((tela) => tela.id),
    ["patios.processes", "patios.processDetail"],
  );
});

test("T-TOP-07 exceção das tarifas: fechadas para os gestores de unidade até o serviço conferir a filial", async () => {
  const servico = (await readFile(new URL("../src/modules/tariffs/tariff.service.ts", import.meta.url), "utf8"))
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const confereFilial = /\b(resolveActorAccessScope|canWriteBranchResource|canReadBranchResource|canAccessScopedResource)\s*\(/.test(servico);
  const tarifas = rotas.filter((rota) => / \/api\/v1\/tariffs(\/:tariffId)?$/.test(rota.operacao));
  assert.deepEqual(tarifas.map((rota) => rota.operacao).sort(), [
    "GET /api/v1/tariffs",
    "GET /api/v1/tariffs/:tariffId",
    "PATCH /api/v1/tariffs/:tariffId",
    "POST /api/v1/tariffs",
  ]);
  for (const papeis of [["legacy_unit_manager"], ["legacy_unit_authority_manager"], ["legacy_unit_manager", "legacy_finance"]] as Role[][]) {
    const quem = ator(papeis);
    for (const rota of tarifas) {
      assert.ok(temAsPermissoes(rota, quem), `${quem.nome} tem a permissão de ${rota.operacao}`);
      const resposta = await respostaDaRota(rota, quem);
      assert.ok(
        confereFilial || resposta === "screen_permission_required",
        `${quem.nome} abriu ${rota.operacao} e tariff.service.ts ainda não confere a filial: a exceção só sai junto com o recorte (F02b)`,
      );
    }
  }
  // Perfis somam: o Gestor já mexe nas tarifas da organização sozinho; a soma não tira isso dele.
  for (const rota of tarifas) assert.equal(await respostaDaRota(rota, ator(["legacy_unit_manager", "manager"])), null, rota.operacao);
});

test("F2 vistoria mantém permissão de leitura na rota real", () => {
  const rota = todas.find((item) => item.operacao === "GET /api/v1/impound-processes/:processId/inspection");
  assert.ok(rota, "rota real da vistoria ausente");
  assert.ok(rota.portoes.some((portao) => portao.permissoes.includes("impound:read")), "permissão impound:read ausente da rota de vistoria");
});

// D-DONO-2612-TELA-DESLIGADA: desligar o Detalhe do processo ou o Detalhe do pátio de uma pessoa tira só aquela tela.
const LIBERAR_E_QUITAR = [
  "GET /api/v1/impound-processes/:processId/release",
  "GET /api/v1/impound-processes/:processId/release/term",
  "POST /api/v1/impound-processes/:processId/charges/settle",
  "POST /api/v1/impound-processes/:processId/release/approve",
  "POST /api/v1/impound-processes/:processId/release/approve/undo",
  "POST /api/v1/impound-processes/:processId/release/checks",
  "POST /api/v1/impound-processes/:processId/release/consume",
  "POST /api/v1/impound-processes/:processId/release/for-repair/return",
  "POST /api/v1/impound-processes/:processId/release/for-repair/start",
  "POST /api/v1/impound-processes/:processId/release/recipient",
  "POST /api/v1/impound-processes/:processId/release/start",
];
const DETALHES = ["screen:patios.processDetail", "screen:patios.yardDetail"];

test("tela desligada: sem os detalhes e com Liberações, a pessoa libera, aprova e quita; sem Liberações, 403", async () => {
  const operaram = new Set<string>();
  for (const papel of ANTIGOS) {
    const inteiro = ator([papel]);
    if (!inteiro.permissoes.has("screen:patios.releases")) continue;
    for (const operacao of LIBERAR_E_QUITAR) {
      const rota = rotas.find((item) => item.operacao === operacao);
      assert.ok(rota, operacao);
      if (!temAsPermissoes(rota, inteiro)) continue;
      for (const negadas of [[DETALHES[0]!], [DETALHES[1]!], DETALHES]) {
        assert.equal(await respostaDaRota(rota, ator([papel], negadas)), null, `${papel} ${operacao} sem ${negadas.join(",")}`);
      }
      operaram.add(operacao);
      // Liberações desligada, com os detalhes ligados ou não: 403. Também sem negação, só por não ter a tela.
      for (const negadas of [["screen:patios.releases"], ["screen:patios.releases", ...DETALHES]]) {
        assert.equal(await respostaDaRota(rota, ator([papel], negadas)), "screen_permission_required", `${papel} ${operacao} sem ${negadas.join(",")}`);
      }
      const semTela: Ator = { ...inteiro, permissoes: new Set([...inteiro.permissoes].filter((chave) => chave !== "screen:patios.releases")) };
      assert.equal(await respostaDaRota(rota, semTela), "screen_permission_required", `${papel} ${operacao} sem ter Liberações`);
    }
  }
  assert.deepEqual([...operaram].sort(), [...LIBERAR_E_QUITAR].sort(), "toda operação foi exercida por algum perfil real");
});

test("T-AC-LEITURAS · cadastros e relatório de títulos compartilham as leituras de contrapartes", async () => {
  const relatorio = "screen:reports.financialTitles";
  for (const [recurso, parametro, acao] of [
    ["customers", "customerId", "customers:read"],
    ["suppliers", "supplierId", "suppliers:read"],
  ] as const) {
    const cadastro = `screen:registry.${recurso}`;
    for (const caminho of [recurso, `${recurso}/:${parametro}`]) {
      const operacao = `GET /api/v1/${caminho}`;
      const rota = rotas.find((item) => item.operacao === operacao);
      assert.ok(rota, operacao);
      for (const tela of [cadastro, relatorio]) {
        const quem: Ator = { nome: tela, papeis: ["legacy_consultation"], permissoes: new Set([acao, tela]) };
        assert.equal(await respostaDaRota(rota, quem), null, `${operacao} com ${tela}`);
        assert.equal(await respostaDaRota(rota, { ...quem, permissoes: new Set([tela]) }), "permission_required", operacao);
      }
      const semTela: Ator = { nome: "sem tela", papeis: ["legacy_consultation"], permissoes: new Set([acao]) };
      assert.equal(await respostaDaRota(rota, semTela), "screen_permission_required", operacao);
    }
  }
});

test("T-AC-LEITURAS · sete vínculos e a autorização da projeção do acervo", async () => {
  const summary = "/api/v1/legacy-archive/summary";
  const detail = "/api/v1/financial-accounts/:financialAccountId";
  const pairs = [
    ["finance.cheques", detail],
    ["finance.dashboard", summary],
    ["reports.financialTitles", "/api/v1/cost-centers"],
    ["reports.financialTitles", "/api/v1/financial-accounts"],
    ["tenant.legacyArchive", summary],
    ["tenant.legacyArchiveAccessLog", summary],
    ["tenant.legacyArchiveMedia", summary],
  ] as const;
  for (const [id, path] of pairs) {
    assert.ok(registro.screensForOperation("GET", path, { routeTemplate: true }).some((screen) => screen.id === id),
      `${id} → ${path}`);
  }
  // RBAC_MATRIX: o detalhe, o extrato da conta e a política de desfazer conciliação não abrem só com a tela Financeiro.
  for (const path of [detail, detail + "/statement", "/api/v1/financial-entries/reconciliation-policy"]) {
    assert.ok(!registro.screensForOperation("GET", path, { routeTemplate: true }).some((screen) => screen.id === "finance.dashboard"), path);
  }

  const route = rotas.find(({ operacao }) => operacao === "GET " + summary)!;
  const read = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_media", "screen:tenant.legacyArchive", "screen:tenant.legacyArchiveMedia"];
  const actor: Ator = { nome: "Leitura do arquivo", papeis: ["manager"], permissoes: new Set(read) };
  assert.equal(await respostaDaRota(route, actor, undefined, { screen: "media" }), null);
  const blocked = { ...actor, negadas: ["screen:tenant.legacyArchiveMedia"] };
  assert.equal(await respostaDaRota(route, blocked, undefined, { screen: "media" }), "screen_permission_required");
  assert.equal(await respostaDaRota(route, blocked, undefined, { screen: "yard" }), null);
});

test("T-AC-LEITURAS abertas · cada leitura mantém sua ação e os consumidores autorizados", async () => {
  const account = "/api/v1/financial-accounts";
  const accountDetail = account + "/:financialAccountId";
  const reports = ["reports:read", "reports:money:read"];
  const casos = [
    [accountDetail, "financial_accounts:read", "screen:finance.cheques", ["cheques:read"]],
    [accountDetail + "/statement", "financial_entries:read", "screen:finance.statement", []],
    ["/api/v1/financial-entries/reconciliation-policy", "financial_entries:read", "screen:finance.reconciliation", []],
    [account, "financial_accounts:read", "screen:reports.financialTitles", reports],
  ] as const;
  for (const [path, permission, screen, consents] of casos) {
    const route = rotas.find(({ operacao }) => operacao === "GET " + path)!;
    const actor: Ator = { nome: screen, papeis: ["manager"], permissoes: new Set([permission, screen, ...consents]) };
    assert.equal(await respostaDaRota(route, actor), null, path + " " + screen);
    assert.equal(await respostaDaRota(route, { ...actor, negadas: [screen] }), "screen_permission_required", path + " " + screen);
    const withoutAction = { ...actor, permissoes: new Set([screen, ...consents]) };
    assert.equal(await respostaDaRota(route, withoutAction), "permission_required", path + " " + screen);
  }

  const centers = rotas.find(({ operacao }) => operacao === "GET /api/v1/cost-centers")!;
  const costActor: Ator = {
    nome: "Centros de custo", papeis: ["manager"],
    permissoes: new Set(["cost_centers:read", "screen:reports.financialTitles", "screen:registry.financialClassifications", ...reports]),
  };
  assert.equal(await respostaDaRota(centers, costActor), null);
  assert.equal(await respostaDaRota(centers, { ...costActor, negadas: ["screen:reports.financialTitles"] }), null);
  assert.equal(await respostaDaRota(centers, {
    ...costActor, negadas: ["screen:reports.financialTitles", "screen:registry.financialClassifications"],
  }), "screen_permission_required");

  const archive = rotas.find(({ operacao }) => operacao === "GET /api/v1/legacy-archive/summary")!;
  for (const [projection, screen] of [
    ["yard", "screen:tenant.legacyArchive"],
    ["access_log", "screen:tenant.legacyArchiveAccessLog"],
    ["media", "screen:tenant.legacyArchiveMedia"],
    ["finance", "screen:finance.archive"],
  ] as const) {
    const query = { screen: projection };
    const actor: Ator = { nome: projection, papeis: ["manager"], permissoes: new Set([
      "legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_access_log",
      "legacy_archive:read_media", "legacy_archive:read_financial", screen,
    ]) };
    assert.equal(await respostaDaRota(archive, actor, undefined, query), null, projection);
    assert.equal(await respostaDaRota(archive, { ...actor, negadas: [screen] }, undefined, query), "screen_permission_required", projection);
  }
});

test("T-MODERN-FROTA soma preserva telas explícitas e suas recusas", async () => {
  const route = rotas.find(item => item.operacao === "GET /api/v1/yards")!;
  assert.ok(route);
  for (const roles of [["inventory"], ["legacy_complement_void_impound", "inventory"]] as Role[][]) {
    assert.equal(await respostaDaRota(route, ator(roles)), null, roles.join("+"));
  }
  const denied = ator(["legacy_complement_void_impound", "inventory"], ["yard:read", "purchase_orders:create", "purchase_quotes:create"]);
  assert.equal(await respostaDaRota(route, denied), "permission_required");
});
