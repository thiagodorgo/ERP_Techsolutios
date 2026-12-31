// B-PADRAO-ONDAS-WEB, CA-I: mede, na forma real (vite + navegador + API dublada), as telas já no padrão.
// Em 1440x900, 1280x800, 924x540 e 760x900: a linha de cartões não corta nem estoura (e fica numa linha só a partir
// de 1280), a lista não tem rolagem lateral e tem linha de até 44 px; o detalhe abre por clique e por teclado.
// Sai com código 1 dizendo rota, janela e motivo. Uso: node scripts/padrao-cards-medir.mjs [fatia ou nome ...]
// Os dados vêm dos dublês dos testes em frontend/tests: nenhuma cópia, nenhuma dependência nova.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(RAIZ, "package.json"));
export const JANELAS = [[1440, 900], [1280, 800], [924, 540], [760, 900]];
// O Vite carrega módulos sob demanda antes de a tela poder ser medida.
const PRAZO_CARREGAMENTO_MS = 60_000;
const AT = "2026-06-01T12:00:00.000Z";
const PLAT = { plataforma: true };

// fatia, nome, rota; `lista: false` = tela sem lista com detalhe; `cartoes: false` = tela sem linha de cartões.
export const ROTAS = [
  ["2B", "equipes", "/cadastros/equipes"],
  ["2B", "credenciais-autoridade", "/cadastros/credenciais-autoridade"],
  ["2B", "orgaos-unidades", "/cadastros/orgaos-unidades"],
  ["2B", "unidades-autoridade", "/patios/unidades-autoridade"],
  ["2B", "filiais", "/cadastros/filiais"],
  ["2B", "tipos", "/cadastros/tipos-veiculo"],
  ["1C", "tabelas", "/cadastros/tabelas-valores"],
  ["1C", "tabelas-patio", "/patios/tarifas"],
  ["1C", "tarifas", "/cadastros/tarifas"],
  ["1C", "orcamentos", "/operations/quotes"],
  ["M13", "contas-receber", "/relatorios/financeiro"],
  ["M13", "contas-pagar", "/relatorios/financeiro?vista=pagar"],
  ["M13", "contas-recebidas", "/relatorios/financeiro?vista=recebidas"],
  ["M13", "contas-pagas", "/relatorios/financeiro?vista=pagas"],
  ["0B", "financeiras", "/cadastros/financeiras"],
  ["1A", "clientes", "/cadastros/clientes"],
  ["1A", "fornecedores", "/cadastros/fornecedores"],
  ["1A", "tags", "/cadastros/tags"],
  ["1A", "cidades", "/cadastros/cidades"],
  ["1A", "pontos", "/cadastros/pontos-interesse"],
  ["1B", "viaturas", "/cadastros/viaturas"],
  ["1B", "reboques", "/cadastros/reboques"],
  ["1B", "guincheiros", "/cadastros/guincheiros"],
  ["1B", "servicos", "/cadastros/servicos"],
  ["1B", "profissionais", "/cadastros/profissionais"],
  ["1D", "abastecimento", "/fleet/fuel"],
  ["1D", "manutencao", "/fleet/maintenance"],
  ["1D", "pedidos-compra", "/fleet/purchase-orders"],
  ["1D", "multas", "/fleet/fines"],
  ["1E", "seguros", "/fleet/insurance"],
  ["1E", "danos", "/fleet/damages"],
  ["1E", "extrato", "/fleet/statement/11111111-1111-4111-8111-111111111111"],
  ["1E", "extrato-selecao", "/fleet/statement", { lista: false, cartoes: false }],
  ["2A", "pessoas", "/cadastros/pessoas"],
  ["2A", "duplicadas", "/cadastros/pessoas?vista=duplicadas"],
  ["3A", "quilometragem", "/telemetria/quilometragem", { profissional: true }],
  ["3A", "acessos", "/telemetria/acessos", { profissional: true }],
  ["3A", "recusas", "/telemetria/recusas", { profissional: true }],
  ["3A", "dispositivos", "/telemetria/dispositivos"],
  ["3A", "rastreamento", "/telemetria/rastreamento", { profissional: true }],
  ["3B", "checklists", "/operations/checklists"],
  ["3B", "execucao", "/operations/checklists/a1/run", { lista: false, cartoes: false, pronto: 'h1:text-is("Coleta leve")', menuPath: "/operations/checklists/:checklistId/run" }],
  ["3B", "modelos", "/operations/checklists?aba=montagem"],
  ["3B", "editor", "/operations/checklists/montagem/m1", { lista: false, cartoes: false }],
  ["3C", "aprovacoes", "/approvals"],
  ["3C", "aprovacao", "/approvals/ap-1", { lista: false, cartoes: false }],
  ["3C", "estoque", "/inventory"],
  ["3C", "item", "/inventory/itm-1", { lista: false }],
  ["3C", "espera-legado", "/legacy-import/holds"],
  ["3H", "conciliacao-legado", "/legacy-import/batches/lote-exemplo/reconciliation", { menuPath: "/legacy-import/batches/:batchId/reconciliation" }],
  ["3D", "liberacoes", "/patios/liberacoes"],
  ["3D", "patios", "/patios/patios"],
  ["3D", "patio-detalhe", "/patios/patios/yard-centro", { lista: false }],
  ["3D", "processos", "/patios/processos"],
  ["3D", "dossie", "/patios/processos/550e8400-e29b-41d4-a716-446655440000", { lista: false, menuPath: "/patios/processos/:processId" }],
  ["3D", "caixa", "/patios/caixa", { cartoes: false }],
  ["3D", "conferencia-vistorias", "/patios/conferencia-vistorias"],
  ["3D", "pedidos-autoridade", "/patios/pedidos"],
  ["3H", "usuarios", "/users"],
  ["3H", "auditoria", "/audit"],
  ["3H", "logs-usuarios", "/controle/usuarios/logs"],
  ["3H", "acervo", "/legacy-archive"],
  ["3H", "acervo-acessos", "/legacy-archive/access-log", { cartoes: false }],
  ["3H", "acervo-arquivos", "/legacy-archive/media", { cartoes: false }],
  ["3H", "grupo", "/group", { cartoes: false }],
  ["3H", "dashboard", "/dashboard", { lista: false, pronto: "button.pat-kpi" }],
  ["3H", "ordens-servico", "/work-orders"],
  ["3H", "orcamentos", "/operations/quotes"],
  ["3H", "nova-os", "/work-orders/new", { lista: false, cartoes: false }],
  ["3H", "detalhe-os", "/work-orders/wo-1", { lista: false, cartoes: false, menuPath: "/work-orders/:workOrderId" }],
  ["3D", "apresentacoes", "/patios/apresentacoes"],
  ["3D", "notificacoes-patio", "/patios/notificacoes"],
  ["3D", "outros-destinos", "/patios/outros-destinos"],
  ["3D", "ordens-judiciais", "/patios/ordens-judiciais"],
  ["3D", "perfis", "/patios/perfis"],
  ["3D", "painel", "/patios/painel", { lista: false }],
  ["3D", "remuneracoes", "/finance/commissions", { fechar: "Voltar" }],
  ["3D", "faturas", "/finance/documentos-fiscais"],
  ["3E", "despachos", "/operations/dispatches", { linha: "[data-despacho] button" }],
  ["3E", "console", "/dispatch/console", { lista: false }],
  ["3E", "operadores", "/field-operators"],
  ["3E", "mapa", "/operations/map", { lista: false, cartoes: false }],
  ["3F", "visao-geral", "/platform/overview", { ...PLAT, navega: true }], // a linha abre a página da organização
  ["3F", "organizacao", "/platform/tenants/11111111-1111-4111-8111-111111111111", { ...PLAT, lista: false }],
  ["3F", "modulos", "/platform/tenants/11111111-1111-4111-8111-111111111111/modules", { ...PLAT, lista: false, cartoes: false }],
  ["3F", "saude", "/platform/health", { ...PLAT, pronto: "text=Saúde do Sistema" }],
  ["3F", "configuracoes", "/administrator/settings", { lista: false, cartoes: false }],
  ["3G", "plat-plans-modules", "/platform/plans-modules", { ...PLAT, lista: false, cartoes: false, pronto: "text=Catálogo comercial ainda sem fonte" }],
  ["3G", "plat-audit", "/platform/audit", { ...PLAT, lista: false, cartoes: false, pronto: "text=Trilha global ainda sem fonte" }],
  ["3G", "plat-apis", "/platform/apis", { ...PLAT, lista: false, cartoes: false, pronto: "text=Gestão de credenciais ainda indisponível" }],
  ["3G", "plat-settings", "/platform/settings", { ...PLAT, lista: false, cartoes: false, pronto: "text=Configurações globais ainda sem fonte" }],
  ["3H", "acessos-usuarios", "/controle/usuarios/acessos"],
  ["3H", "sessoes", "/controle/usuarios/sessoes"],
  ["3H", "notificacoes", "/notifications"],
  ["3H", "central", "/controle/notificacoes"],
  ["3H", "organizacoes", "/select-context", { lista: false, cartoes: false }],
];

/** Constantes de um teste (listas e objetos), avaliadas sem rodar o teste. */
function dubles(arquivo) {
  const ts = require("typescript");
  const caminho = path.join(RAIZ, "frontend/tests", arquivo);
  const fonte = ts.createSourceFile(caminho, fs.readFileSync(caminho, "utf8"), ts.ScriptTarget.ES2022, true);
  const contexto = vm.createContext({ Date, Intl, URL });
  for (const instrucao of fonte.statements) {
    if (!ts.isVariableStatement(instrucao) && !ts.isFunctionDeclaration(instrucao)) continue;
    const texto = instrucao.getText(fonte);
    if (/\bawait\b/.test(texto)) continue;
    const js = ts.transpileModule(texto, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    try {
      vm.runInContext(js.replace(/^export /, "").replace(/^const /, "var "), contexto);
    } catch {
      // DTO literal passado a um adaptador no teste: reutiliza a entrada da API.
      if (ts.isVariableStatement(instrucao)) for (const decl of instrucao.declarationList.declarations) {
        const valor = decl.initializer;
        if (ts.isIdentifier(decl.name) && valor && ts.isCallExpression(valor) && valor.arguments[0] && ts.isObjectLiteralExpression(valor.arguments[0])) {
          try {
            const literal = `var ${decl.name.text} = ${valor.arguments[0].getText(fonte)};`;
            vm.runInContext(ts.transpileModule(literal, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, contexto);
          } catch { /* constante que depende do arnês, não um DTO literal */ }
        }
      }
    }
  }
  return new Proxy(contexto, {
    get(alvo, nome) {
      if (alvo[nome] === undefined) throw new Error(`dublê ausente: ${String(nome)} em ${arquivo}`);
      if (typeof alvo[nome] === "function") return (...args) => JSON.parse(JSON.stringify(alvo[nome](...args)));
      return JSON.parse(JSON.stringify(alvo[nome]));
    },
  });
}

/** Resposta da API dublada: (rota, caminho) -> corpo. */
export function montarApi() {
  const valor = dubles("cltelacadvalor.smoke.test.tsx");
  const money = dubles("b-leg-m13-01-financial-print.test.tsx");
  const orcamentos = dubles("b-orcamento-completo.test.tsx");
  const a = dubles("padrao-ondas-onda1a.smoke.test.tsx");
  const ab = dubles("padrao-ondas-onda1ab.smoke.test.tsx");
  const b = dubles("padrao-ondas-onda1b.smoke.test.tsx");
  const reboques = dubles("reboques.smoke.test.tsx");
  const unidades = dubles("authority-units-console.test.tsx");
  const saidas = dubles("processes.exit.test.tsx");
  const d = dubles("padrao-ondas-onda1d.smoke.test.tsx");
  const e = dubles("padrao-ondas-onda1e.smoke.test.tsx");
  const mm = dubles("cltelamanutmultas.smoke.test.tsx");
  const extr = dubles("cltelaextratoserv.smoke.test.tsx");
  const t = dubles("padrao-ondas-onda3a.smoke.test.tsx");
  const tel = dubles("cltelatelemetria.smoke.test.tsx");
  const chk = dubles("cltelachecklists.smoke.test.tsx");
  const est = dubles("cltelaaprovestoque.smoke.test.tsx");
  const desp = dubles("cltelaconsoledesp.smoke.test.tsx");
  const an = dubles("cltelaacessosnotif.smoke.test.tsx");
  const plat = dubles("cltelaplataforma.smoke.test.tsx");
  const cad = dubles("cltelacadequipes.smoke.test.tsx");
  const pf = dubles("cltelapatiofin.smoke.test.tsx");
  const yards = dubles("aparencia-patios-live.test.tsx");
  const pedidos = dubles("b-triagem-pedidos-autoridades.test.tsx");
  const vistorias = dubles("b-leg-m02-09-conferencia-vistorias-live.test.tsx");
  const usuarios = dubles("leg-m11-06-users-live.test.tsx");
  const dashboard = dubles("helpers/dashboard-aparencias.fixture.ts");
  const auditoria = dubles("gondasb-auditoria.smoke.test.tsx");
  const grupo = dubles("gondasb-grupo.smoke.test.tsx");
  const acervo = dubles("leg-m11-08-archive-ui.test.tsx");
  const os = dubles("work-order-hub.test.tsx");
  const dossie = dubles("patios-dossie-modal.smoke.test.tsx");
  const caixa = dubles("helpers/caixa-page.ts");
  const apresentacoes = dubles("patios-apresentacoes.test.tsx");
  const notificacoesPatio = dubles("patios-notificacoes.smoke.test.tsx");
  const nf = dubles("b-nfse-tela.test.tsx");
  const org = dubles("helpers/plat-org.fixture.ts");
  const lista = (items) => ({ items, pagination: { limit: 100, offset: 0, total: items.length } });
  const data = (valor) => ({ data: valor });
  const um = (itens, id) => itens.find((item) => item.id === id) ?? itens[0];
  const modelos = chk.MODELS;
  const towDriver = { id: "td-1", fullName: "Guincheiro Sintético", userId: null, supplierId: null, yardId: null, isActive: true, createdAt: AT };
  const locais = ["available", "on_route", "on_site", "paused", "offline"].map((status, i) => ({
    id: `loc-${i}`, userId: `op-${i}`, operatorUserId: `op-${i}`, displayName: `Pessoa de Campo ${i + 1}`, teamName: i % 2 ? "Equipe Norte" : "Equipe Sul",
    status, isStale: status === "offline", latitude: -23.5 - i / 100, longitude: -46.6, capturedAt: AT, receivedAt: AT,
  }));
  const danos = ["registrado", "em_tratativa", "resolvido"].map((status, i) => ({
    id: `dano-${i}`, vehicleId: "veh-1", workOrderId: null, responsibleOperatorProfileId: null, disposition: "none", discountStatus: "no_driver",
    discountProposedAmount: null, discountProposedInstallments: null, discountProposedFirstDueDate: null, discountDecidedBy: null, discountDecidedAt: null,
    discountDecisionReason: null, data: AT, gravidade: ["leve", "moderada", "grave"][i], descricao: "Avaria no para-choque traseiro durante a manobra de carga no pátio",
    status, tipo: "external", origem: "Operação", objeto: "Para-choque", identificacaoObjeto: null, analiseInterna: null, custoEstimado: 1250.5, custoReal: null,
    statementDebit: null, isActive: true, attachments: [], createdAt: AT, updatedAt: AT,
  }));
  const espera = ["blocking", "review", "info"].map((severity, i) => ({
    id: `iss-${i}`, importBatchId: "lote-1", sourceTable: "veiculos", issueCode: "duplicate_plate", severity, state: i === 2 ? "resolved" : "open",
    reason: "Registro sintético que precisa de decisão de uma pessoa antes de entrar no sistema", resolutionNote: null, resolvedBy: null, resolvedAt: null, createdAt: AT,
  }));
  const modulos = ["enabled", "disabled", "blocked_by_plan"].map((status, i) => ({
    key: ["dashboard", "vehicles", "api"][i], name: ["Painel", "Frota", "Integrações"][i], description: "Descrição sintética do módulo.",
    category: ["MVP", "Fase 2", "Enterprise"][i], status, availableInPlan: i !== 2,
  }));
  const config = ["business_name", "theme"].map((chave) => ({ key: `organization.${chave}`, value: "Organização Exemplo", category: "organization", description: null, updatedAt: AT }));

  const chamados = [1, 2].map((n) => ({
    id: `00000000-0000-4000-8000-0000000000${n}1`, plate: `TST${n}A00`, vehicleModel: "Sedan", vehicleColor: "Prata", status: "RECEIVED", pendingFields: [], hasNewInfo: false,
    joinedCount: 0, requestedAt: AT, receivedAt: AT, updatedAt: AT, authorityName: "Órgão Sintético", yardId: "y1", yardName: "Pátio Norte", workOrderId: `os-${n}`,
  }));

  return (nome, caminho, params = new URLSearchParams()) => {
    const [, recurso, id] = caminho.split("/");
    switch (recurso) {
      case "service-quotes": {
        if (caminho.endsWith("/items")) return data([]);
        const base = { ...orcamentos.COMPLETE, serviceCatalogId: extr.SERVICES[0].id, yardId: b.yards[0].id };
        const rows = [base, { ...base, id: "orc-2", number: "ORC-8", status: "void" }];
        return id ? data(rows.find((item) => item.id === id) ?? base) : lista(rows);
      }
      case "impound-inspection-review": return vistorias.RESPONSE;
      case "authority-removals": return nome !== "pedidos-autoridade"
        ? { data: caminho === "/authority-removals" ? chamados : {}, pagination: lista(chamados).pagination }
        : id
        ? data(caminho.endsWith("/options") ? { yards: [], services: [] } : pedidos.DETAIL)
        : { data: [pedidos.FIRST, pedidos.SECOND], pagination: { limit: 200, offset: 0, total: 2 } };
      case "users": return id ? data([]) : lista(usuarios.USERS_DTO);
      case "roles": return data([]);
      case "audit-events": return data(auditoria.EVENTS);
      case "group-panel": return data(id === "scope" ? { ...grupo.SCOPE, organizations: [...grupo.SCOPE.organizations, { ...grupo.SCOPE.organizations[0], id: "patio-demo-b", name: "Pátio de exemplo B" }] } : { ...grupo.SUMMARY, coverage: { ...grupo.SUMMARY.coverage, included: 2 }, organizations: [...grupo.SUMMARY.organizations, { ...grupo.SUMMARY.organizations[0], id: "patio-demo-b", name: "Pátio de exemplo B" }] });
      case "legacy-archive": return caminho.endsWith("/summary")
        ? data(acervo.summary())
        : { data: acervo.RECORDS.map((record) => ({ ...record, sourceTable: params.get("source_table") || record.sourceTable })), meta: { next_cursor: null, total: acervo.RECORDS.length } };
      case "impound-presentations": return { items: [apresentacoes.ITEM], total: 1 };
      case "impound-notifications": return id === "to-notify" ? notificacoesPatio.QUEUE : notificacoesPatio.TRAIL;
      case "teams": return lista(cad.teams);
      case "authority-units": return caminho.endsWith("/yards")
        ? data({ defaultYardId: unidades.NORTH, items: [{ id: unidades.NORTH, name: "Pátio Norte", active: true, selected: true }] })
        : data(unidades.UNITS());
      case "branches": return lista(cad.branches);
      case "vehicle-types": return lista(cad.vehicleTypes);
      case "price-tables": return lista(valor.TABLES);
      case "tariffs": return lista(valor.TARIFFS);
      case "service-quotes": return lista(valor.QUOTES);
      case "reports":
        if (caminho.endsWith("/scopes")) return data({ branches: [], yards: [], uops: [], authorities: [] });
        return data({ ...money.report, limit: Number(params.get("limit") ?? 50), offset: Number(params.get("offset") ?? 0) });
      case "financial-institutions": return lista(cad.financeiras);
      case "yard-cash-sessions":
        if (caminho.endsWith("/movements")) return data(caixa.day());
        if (caminho.endsWith("/history")) return data({ total: 0, people: [], toReview: { count: 0, short: "0.00", over: "0.00" }, items: [] });
        if (caminho.endsWith("/pending")) return data({ total: 0, limit: 50, offset: 0, items: [] });
        if (caminho.endsWith("/cash-out-limit")) return data({ limit_cents: 5000 });
        return data([caixa.line()]);
      case "impound-processes": {
        if (nome === "dossie" && id) {
          if (caminho.endsWith("/events")) return data(dossie.EVENTS);
          if (caminho.endsWith("/verify")) return data(dossie.VERIFY);
          if (caminho.split("/").length === 3) return data(dossie.PROCESS);
          return data([]);
        }
        if (nome === "outros-destinos" || nome === "ordens-judiciais") {
          if (caminho.endsWith("/exit-aggregates")) return saidas.AGGREGATES;
          const rows = nome === "outros-destinos" ? saidas.OTHER_ROWS : saidas.JUDICIAL_ROWS;
          return { data: params.get("limit") === "1" ? rows.slice(0, 1) : rows, pagination: { limit: 100, offset: 0, total: saidas.countTotal(params) } };
        }
        return { data: pf.PROCESSES, pagination: lista(pf.PROCESSES).pagination };
      }
      case "jurisdiction-profiles": return { data: pf.PROFILES, pagination: lista(pf.PROFILES).pagination };
      case "patios": return data(nome === "patios" ? yards.SUMMARY : pf.SUMMARY);
      case "commissions": return caminho.includes("calculations") ? { items: pf.CALCULATIONS, pagination: lista(pf.CALCULATIONS).pagination } : data(pf.PAYEES);
      case "fiscal": return /daily-summary/.test(caminho) ? data({ days: [] }) : nf.PAGE;
      case "parties": {
        const [um1, um2] = cad.people;
        if (caminho === "/parties/registry") return data({ rows: cad.people.map((party) => ({ party, processCount: 1, activeProcessCount: 1 })), total: 2, page: 1, pageSize: 25, summary: { active: 2, noDocument: 0, noAddress: 2, withProcess: 2 }, byKind: { CLIENT: 1, SUPPLIER: 1 }, registrationsByMonth: [{ month: "05/2026", total: 1 }, { month: "06/2026", total: 1 }] });
        if (caminho === "/parties/duplicates") return data({ rows: [{ target: um1, merged: um2, signals: ["same_name", "same_phone"] }], total: 1, page: 1, pageSize: 25, pending: 1, truncated: false });
        if (caminho === "/parties/merges") return data([{ event: { id: "ev-1", reason: "Conferido com a pessoa", movedRoles: 1, createdAt: AT }, target: um1, merged: um2 }]);
        return data({});
      }
      case "customers": {
        if (id) return data(um(a.CUSTOMERS, id));
        const term = params.get("search")?.trim().toLocaleLowerCase("pt-BR") ?? "";
        const rows = a.CUSTOMERS.filter((item) => (!params.has("id") || item.id === params.get("id"))
          && (!params.has("is_active") || item.isActive === (params.get("is_active") === "true"))
          && (!params.has("without_document") || !item.document)
          && (!params.has("without_phone") || !item.phone)
          && (!params.has("city") || item.city === params.get("city"))
          && (!params.has("state") || item.state === params.get("state"))
          && (!term || [item.name, item.document].some((value) => value?.toLocaleLowerCase("pt-BR").includes(term))));
        const locations = new Map();
        for (const item of rows) {
          const key = JSON.stringify([item.city, item.state]);
          const previous = locations.get(key);
          locations.set(key, { city: item.city, state: item.state, count: (previous?.count ?? 0) + 1 });
        }
        const limit = Number(params.get("limit") ?? 100);
        const offset = Number(params.get("offset") ?? 0);
        const summary = params.has("summary") ? {
          active: rows.filter((item) => item.isActive).length,
          inactive: rows.filter((item) => !item.isActive).length,
          noDocument: rows.filter((item) => !item.document).length,
          noPhone: rows.filter((item) => !item.phone).length,
          locations: [...locations.values()],
        } : undefined;
        return data({ items: rows.slice(offset, offset + limit), summary, pagination: { limit, offset, total: rows.length } });
      }
      case "suppliers": return data(id ? um(a.SUPPLIERS, id) : lista(a.SUPPLIERS));
      case "tags": return { data: ab.TAGS, pagination: lista(ab.TAGS).pagination };
      case "geographic-codes": return { data: ab.CITIES, pagination: lista(ab.CITIES).pagination };
      case "pois": return { data: ab.POIS, pagination: lista(ab.POIS).pagination };
      case "yard-areas":
        return data({ items: [{ id: "vaga-1", areaId: "area-1", code: "A-01", vehicleClass: "ANY", status: "FREE" }] });
      case "yards": {
        if (nome === "patio-detalhe") {
          if (caminho.endsWith("/areas")) return data({ items: [{ id: "area-1", yardId: id, kind: "BLOCK", name: "Quadra A", covered: false, vehicleClass: "ANY" }] });
          if (caminho.endsWith("/occupancy")) return data({ summary: { total: 1, free: 1, occupied: 0, blocked: 0 }, items: [] });
          return data(um(yards.YARDS, id));
        }
        if (nome === "orgaos-unidades" || nome === "unidades-autoridade") return lista([
          { id: unidades.NORTH, name: "Pátio Norte", active: true },
          { id: unidades.SOUTH, name: "Pátio Sul", active: true },
        ]);
        if (nome !== "patios") return lista(b.yards);
        if (caminho.endsWith("/areas")) return data({ items: [] });
        if (caminho.endsWith("/occupancy")) return data({ summary: { total: 0, free: 0, occupied: 0, blocked: 0 }, items: [] });
        return { data: yards.YARDS, pagination: lista(yards.YARDS).pagination };
      }
      case "tow-drivers": return id ? towDriver : lista([towDriver]);
      case "authority-credentials": return data([{ id: "cred-1", authorityName: "Órgão Sintético", username: "agente.teste", agentName: "Agente de Teste", authorityUnitId: "unidade-1", authorityUnitName: "Delegacia Exemplo", authorityUnitYard: { name: "Pátio Exemplo", active: true }, status: "ACTIVE", canUploadPhotos: true, accessStatus: "PASSWORD_SET", createdAt: AT, updatedAt: AT }]);
      case "provider-vehicles": return id ? reboques.PROVIDER_VEHICLE_SINGLE : lista([reboques.PROVIDER_VEHICLE_SINGLE]);
      case "vehicles": return id ? data(b.vehicles[0]) : lista(nome === "viaturas" ? b.vehicles : mm.vehicles);
      case "operator-profiles":
        if (id) return data(b.profiles[0]);
        return lista(nome === "profissionais" ? b.profiles : nome === "quilometragem" || nome === "rastreamento" ? tel.profissionais : t.profissionais);
      case "service-catalog": return { ...lista(extr.SERVICES), hasActiveCustodyLink: true };
      case "fuel-logs": return lista(d.logs);
      case "maintenance-orders": return lista(mm.ORDERS);
      case "purchase-orders": return { items: [{ id: "pedido-1", title: "Filtros para revisão", supplierName: "Fornecedor Sintético", status: "submitted", createdAt: AT, items: [{ id: "filtro-1", description: "Filtro de óleo", quantity: "2", unitValue: "25.00" }] }] };
      case "fines": return lista(mm.FINES);
      case "insurance-policies": return lista(e.POLICIES);
      case "damages": return id ? data(um(danos, id)) : lista(danos);
      case "professional-statements": return {
        operatorProfileId: "11111111-1111-4111-8111-111111111111", professionalName: "Profissional Sintético", manageable: true,
        summary: { currentBalance: 1200, totalDebits: 500, totalCredits: 1700, count: extr.ENTRIES.length }, ...lista(extr.ENTRIES),
      };
      case "telemetry":
        return data({ km: tel.km, devices: tel.aparelhos, track: tel.trajeto, access: t.acessos, refusals: t.recusas }[id] ?? []);
      case "checklist-runs":
        if (id !== "overview") return data({ ...chk.DETAIL, runId: id });
        return data({
          counters: { inProgress: 1, pending: 0, completedToday: 1, withDivergence: 0 },
          completedLast7Days: [{ date: chk.HOJE, total: 1 }],
          byType: [{ type: "towing_collection", label: "Guincho: coleta", total: 1 }, { type: "technical_evidence", label: "Evidência técnica", total: 1 }],
          items: chk.VISTORIAS,
          nextCursor: null,
          generatedAt: AT,
        });
      case "mobile":
        if (caminho.endsWith("/checklists/available")) return data(chk.AVAILABLE);
        if (caminho.includes("/render")) return data({ id: "a1", name: "Coleta leve", type: "technical_evidence", version: 3, schema: {}, components: modelos[0].components ?? [] });
        return data({ id: "r1", checklistId: "a1", status: "in_progress", answers: [], attachments: [], markers: [] });
      case "tenant":
        if (caminho.startsWith("/tenant/checklist-components") || caminho.includes("applicab")) return data([]);
        return data(caminho.split("/")[3] ? { ...um(modelos, caminho.split("/")[3]), activeRuns: 0 } : modelos);
      case "approvals": return data(id && id !== "pending" ? um(est.aprovacoes, id) : est.aprovacoes);
      case "inventory-items":
        if (id === "consumption-ranking") return { items: est.ranking };
        return id ? data(um(est.itens, id)) : lista(est.itens);
      case "stock-movements": return lista(est.movimentos);
      case "cycle-counts": return id ? data({ ...est.contagens[0], entries: [] }) : lista(est.contagens);
      case "legacy-import":
        if (caminho.endsWith("/reconciliation")) return data({
          version: "m04_reconciliation@1", status: "ready", generatedAt: AT,
          retentions: [{ reason: "par_incompleto", count: 2 }],
          dimensions: {
            parity: { data: { fields: [{ missingEvidence: false, differences: 0 }], entries: [{ missingEvidence: false, differences: 0 }] } },
            money: { data: { sourceEffects: 2, differences: 0, totals: [{ group: JSON.stringify(["receivable", "2026-06", "open", "BRL", "title"]), sourceCount: 2, targetCount: 2, sourceCents: "25000", targetCents: "25000", differenceCents: "0" }] } },
          },
        });
        return data(espera);
      case "operations":
        if (caminho.startsWith("/operations/work-orders-timeseries")) return data({ from: dashboard.SERIES_POINTS[0].date, to: dashboard.SERIES_POINTS.at(-1).date, points: dashboard.SERIES_POINTS });
        if (caminho.startsWith("/operations/dispatches/")) return data({ ...um(desp.DISPATCHES, caminho.split("/")[3]), timeline: [] });
        if (caminho === "/operations/dispatches") return lista(desp.DISPATCHES);
        return { items: [] };
      case "work-orders":
        if (caminho === "/work-orders/options/yards") return data({ yards: b.yards.map(({ id, name }) => ({ id, name })) });
        return id ? caminho.endsWith("/timeline") ? data([]) : data(os.actionBarWorkOrder) : lista(desp.WORK_ORDERS);
      case "dashboard": return data(dashboard.SUMMARY_DTO);
      case "field-locations": return lista(locais);
      case "platform":
        if (caminho === "/platform/overview") return data(plat.OVERVIEW);
        if (caminho.endsWith("/detail")) return data(org.DETAIL_A);
        if (caminho.endsWith("/modules")) return data(modulos);
        if (caminho === "/platform/tenants") return data([org.ORGANIZATION_A]);
        return data(org.ORGANIZATION_A);
      case "health": return { status: "ready", version: "1.0.0", commit: "abc123", timestamp: AT, checks: { postgres: { status: "up", latencyMs: 11 }, redis: { status: "up", latencyMs: 27 }, worker: { status: "healthy", ageSeconds: 3 } } };
      case "tenant-settings": return data(config);
      case "sessions": return data(id === "access-history" ? an.acessos : an.sessoes);
      case "notifications":
        if (id === "unread-count") return { data: { count: 2 } };
        return data(id === "scheduled" ? an.agendadas : an.avisos);
      case "me": return nome === "orgaos-unidades" || nome === "unidades-autoridade"
        ? data({ accessScope: { organizationWide: true } })
        : data(an.organizacoes);
      default: return { data: [], items: [], pagination: { limit: 100, offset: 0, total: 0 } };
    }
  };
}

/** Sessão sintética com o contrato atual do menu, só para medir a forma das telas. */
export async function menuParaCaptura(plataforma = false) {
  const { tsImport } = require("tsx/esm/api");
  const { NAVIGATION_REGISTRY } = await tsImport(pathToFileURL(path.join(RAIZ, "src/modules/navigation/navigation.registry.ts")).href, import.meta.url);
  const flatten = (items) => items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
  const items = flatten(NAVIGATION_REGISTRY).filter((item) => plataforma
    ? item.platformOnly || item.group === "platform"
    : !item.platformOnly && item.group !== "platform");
  return {
    data: items,
    metadata: {
      governedPaths: items.map((item) => item.path),
      enabledModules: [...new Set(items.flatMap((item) => item.requiredModules ?? []))],
      allowedScreenIds: items.map((item) => item.id),
      screenRoutes: items.map((item) => ({ id: item.id, paths: [item.path] })),
      allowedScreenPermissions: [...new Set(items.flatMap((item) => ["screen:" + item.id, ...(item.requiredScreenPermissions ?? [])]))],
    },
  };
}

/** Todas as chaves de permissão citadas no portal: a medição não testa acesso, só a forma. */
function permissoes(menus) {
  const chaves = new Set();
  const varrer = (pasta) => {
    for (const item of fs.readdirSync(pasta, { withFileTypes: true })) {
      const alvo = path.join(pasta, item.name);
      if (item.isDirectory()) varrer(alvo);
      else if (/\.tsx?$/.test(item.name)) {
        for (const achado of fs.readFileSync(alvo, "utf8").matchAll(/["']([a-z][a-z_-]*(?:[:.][a-zA-Z_-]+)+)["']/g)) chaves.add(achado[1]);
      }
    }
  };
  varrer(path.join(RAIZ, "frontend/src"));
  return [...new Set([...chaves, ...menus.flatMap((menu) => [...menu.metadata.allowedScreenPermissions, ...menu.data.flatMap((item) => item.requiredPermissions ?? [])])])];
}

function sessao(chaves, plataforma) {
  const papel = plataforma ? "Super Admin" : "Administrador";
  return [
    {
      provider: "mock", accessToken: "x", refreshToken: "y", tokenType: "Bearer", expiresAt: new Date(Date.now() + 36e5).toISOString(), sessionId: "s",
      tenant: { id: "ten-a", name: "Organização Exemplo" },
      user: { id: "u1", name: "Pessoa de Teste", email: "teste@example.com", roles: [papel], permissions: chaves, status: "active" },
    },
    {
      tenantId: "ten-a", tenantName: "Organização Exemplo", tenantStatus: "active", branchId: "fil-a", branchName: "Filial Exemplo", role: papel, permissions: chaves,
      enabledModules: ["dashboard", "work-orders", "work_orders", "patios", "finance", "fleet", "inventory", "tenant_checklist", "notifications", "users", "tenant-admin", "platform", "customers", "suppliers", "vehicles", "telemetry", "field-dispatch", "field_dispatch"],
      scope: plataforma ? "platform" : "tenant",
    },
  ];
}

// Roda no navegador.
function medirGeometria({ janelaLarga, colunaValor }) {
  const falhas = [];
  const visivel = (el) => el.getClientRects().length > 0;
  const rotulo = (el) => (el.textContent ?? "").trim().slice(0, 40);
  // A linha é o contêiner dos cartões, tenha ou não a classe pat-kpi-row.
  // Os cartões de despacho usam o estilo .pat-kpi, mas são a lista, não os indicadores.
  const indicadores = [...document.querySelectorAll(".pat-kpi")].filter((c) => !c.closest("[data-despacho]"));
  const linhasDeCartoes = new Set(indicadores.map((c) => c.parentElement));
  for (const linha of [...linhasDeCartoes].filter(visivel)) {
    const caixa = linha.getBoundingClientRect();
    const cartoes = [...linha.querySelectorAll(":scope > .pat-kpi")].filter(visivel);
    if (linha.scrollWidth > linha.clientWidth + 1) falhas.push(`linha de cartões estoura (${linha.scrollWidth} > ${linha.clientWidth})`);
    if (caixa.right > innerWidth + 1) falhas.push(`linha de cartões passa da janela (${Math.round(caixa.right)} > ${innerWidth})`);
    for (const cartao of cartoes) {
      const r = cartao.getBoundingClientRect();
      if (r.right > caixa.right + 1 || r.left < caixa.left - 1) falhas.push(`cartão fora da linha: ${rotulo(cartao)}`);
      for (const el of [cartao, ...cartao.querySelectorAll("*")]) {
        if (el instanceof HTMLElement && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) falhas.push(`cartão corta .${[...el.classList].join(".")}: ${rotulo(el)} (${el.scrollWidth} > ${el.clientWidth})`);
      }
    }
    if (janelaLarga && new Set(cartoes.map((c) => Math.round(c.getBoundingClientRect().top))).size > 1) falhas.push(`cartões em mais de uma linha (${cartoes.length} cartões)`);
  }
  const de = document.documentElement;
  if (de.scrollWidth > innerWidth + 1) falhas.push(`página rola de lado (${de.scrollWidth} > ${innerWidth})`);
  let encontrouColunaValor = false;
  for (const tabela of [...document.querySelectorAll(".pat-ab-table, .pat-table")].filter(visivel)) {
    for (let el = tabela.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible") {
        falhas.push(`lista rola de lado em .${[...el.classList].join(".")} (${el.scrollWidth} > ${el.clientWidth})`);
        break;
      }
    }
    // Coluna ilegível: menos de 40 px e o valor cortado (a principal sumiria; uma sigla de duas letras cabe e passa).
    [...tabela.querySelectorAll("thead th")].forEach((th, indice) => {
      const titulo = (th.textContent ?? "").trim();
      const medeValor = titulo === colunaValor;
      encontrouColunaValor ||= medeValor;
      if (!titulo || (!medeValor && th.getBoundingClientRect().width >= 40)) return;
      const celulas = [...tabela.querySelectorAll(`tbody tr:not(.pat-ab-detail-row) > td:nth-child(${indice + 1})`)];
      const temCorte = (el) => el.scrollWidth > el.clientWidth + 1;
      if (celulas.some((c) => temCorte(c) || (medeValor && [...c.querySelectorAll("*")].some((el) => el.clientWidth > 0 && temCorte(el))))) {
        falhas.push(`coluna ilegível: ${titulo} (${Math.round(th.getBoundingClientRect().width)} px)`);
      }
    });
    const r = tabela.getBoundingClientRect();
    if (r.right > innerWidth + 1) falhas.push(`lista passa da janela (${Math.round(r.right)} > ${innerWidth})`);
  }
  if (colunaValor && !encontrouColunaValor) falhas.push(`coluna ausente: ${colunaValor}`);
  const alturas = [...document.querySelectorAll(".pat-ab-row, .pat-table__row")].filter(visivel).map((el) => el.getBoundingClientRect().height);
  if (alturas.some((h) => h > 44.5)) falhas.push(`linha da lista com ${Math.round(Math.max(...alturas))} px (máximo 44)`);
  return [...new Set(falhas)];
}

const porta = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

async function main(filtros) {
  const { chromium } = require("playwright");
  const escolhidas = ROTAS.filter(([fatia, nome]) => !filtros.length || filtros.includes(fatia) || filtros.includes(nome));
  if (!escolhidas.length) throw new Error(`nenhuma rota para ${filtros.join(" ")}`);
  const api = montarApi();
  const menus = [await menuParaCaptura(false), await menuParaCaptura(true)];
  const chaves = permissoes(menus);
  const front = path.join(RAIZ, "frontend");
  const p = await porta();
  const base = `http://127.0.0.1:${p}`;
  const vite = spawn(process.execPath, [path.join(front, "node_modules/vite/bin/vite.js"), "--port", String(p), "--strictPort", "--host", "127.0.0.1"], {
    cwd: front, env: { ...process.env, VITE_USE_MOCKS: "false", VITE_API_BASE_URL: "/api/v1" }, stdio: "ignore",
  });
  console.log("VITE_PID=" + vite.pid);
  let falhas = 0;
  let browser;
  try {
    let no = false;
    for (let i = 0; i < 60 && !no; i++) {
      no = await fetch(base).then((r) => r.ok, () => false);
      if (!no) await new Promise((r) => setTimeout(r, 500));
    }
    if (!no) throw new Error("o vite não subiu");
    browser = await chromium.launch();
    for (const [fatia, nome, rota, opcoes = {}] of escolhidas) {
      const { lista = true, cartoes = true, plataforma = false, pronto, profissional = false, navega = false, fechar, menuPath = rota.split("?")[0], linha: seletor = ".pat-ab-row, .pat-table__row" } = opcoes;
      const colunaValor = { servicos: "Preço base", extrato: "Valor" }[nome];
      const contexto = await browser.newContext({
        viewport: { width: JANELAS[0][0], height: JANELAS[0][1] },
        serviceWorkers: "block",
      });
      await contexto.route((url) => url.origin !== base, (route) => route.abort());
      const page = await contexto.newPage();
      const erros = [];
      const achados = [];
      const falha = (janela, motivo) => achados.push(`${janela} | ${motivo}`);
      page.on("pageerror", (e) => erros.push(e.message));
      await page.addInitScript(([s, c]) => {
        localStorage.setItem("erp-techsolutions.auth-session", JSON.stringify(s));
        localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(c));
      }, sessao(chaves, plataforma));
      await page.route("**/api/v1/**", (route) => {
        const caminho = new URL(route.request().url()).pathname.replace(/^.*\/api\/v1/, "");
        let corpo;
        try {
          if (caminho === "/navigation/menu" && plataforma) {
            corpo = menus[1];
          } else if (caminho === "/navigation/menu") {
            corpo = {
              data: [{ id: nome, path: menuPath, label: "Cadastro", icon: "List", group: "tenant", status: "active", order: 1, requiredPermissions: [] }],
              metadata: {
                governedPaths: [menuPath],
                allowedScreenIds: [nome],
                screenRoutes: [{ id: nome, paths: [menuPath] }],
                allowedScreenPermissions: chaves.filter((key) => key.startsWith("screen:")),
              },
            };
          } else {
            corpo = api(nome, caminho, new URL(route.request().url()).searchParams);
          }
        } catch (e) {
          erros.push(e.message);
          return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(corpo) });
      });
      const nomeJanela = ([w, h]) => `${w}x${h}`;
      try {
        await page.goto(base + rota, { timeout: 60000 });
        if (profissional) {
          if (nome !== "rastreamento") await page.getByRole("button", { name: "Filtrar", exact: true }).first().click();
          const campo = page.locator("select").first();
          await campo.locator("option").nth(1).waitFor({ state: "attached", timeout: PRAZO_CARREGAMENTO_MS });
          await campo.selectOption({ index: 1 });
        }
        // Tela que abre numa janela de escolha (Remunerações): fecha a janela para medir a tela.
        if (fechar) await page.getByRole("button", { name: fechar }).click();
        const linhas = page.locator(seletor);
        await (lista ? linhas.first() : page.locator(pronto ?? "h1, .pat-page-header, .pat-kpi").first()).waitFor({ timeout: PRAZO_CARREGAMENTO_MS });
        if (cartoes) await page.locator(".pat-kpi").first().waitFor({ timeout: 8000 }).catch(() => falha("todas", "sem linha de cartões"));
        await page.waitForTimeout(400);
        if (new URL(page.url()).pathname !== new URL(rota, base).pathname) falha("todas", `a tela desviou para ${new URL(page.url()).pathname}`);
        if (lista && navega) {
          const abriu = () => page.waitForURL((u) => u.pathname !== rota, { timeout: 5000 }).then(() => true, () => false);
          await linhas.first().click();
          if (!(await abriu())) falha("1440x900", "a linha não abre por clique");
          await page.goto(base + rota);
          await linhas.first().waitFor({ timeout: PRAZO_CARREGAMENTO_MS });
          await linhas.first().focus();
          await page.keyboard.press("Enter");
          if (!(await abriu())) falha("1440x900", "a linha não abre por teclado (Enter)");
          await page.goto(base + rota);
          await linhas.first().waitFor({ timeout: PRAZO_CARREGAMENTO_MS });
        } else if (lista) {
          // Clique abre; segundo clique fecha; Enter abre de novo. A medição segue com o detalhe aberto.
          const linha = linhas.first();
          const aberto = async () => (await linha.getAttribute("aria-expanded")) === "true";
          const livre = linha.locator("td").filter({ hasNot: page.locator("input, button, a") });
          const celula = (await livre.count()) ? livre.first() : linha; // linha que não é de tabela: clica nela
          await celula.click();
          await page.waitForTimeout(200);
          if (!(await aberto())) falha("1440x900", "o detalhe não abre por clique");
          else {
            await celula.click();
            await page.waitForTimeout(200);
          }
          await linha.focus();
          await page.keyboard.press("Enter");
          await page.waitForTimeout(300);
          if (!(await aberto())) falha("1440x900", "o detalhe não abre por teclado (Enter)");
        }
        for (const janela of process.env.CAPTURAS ? [...JANELAS, [1366, 768]] : JANELAS) {
          await page.setViewportSize({ width: janela[0], height: janela[1] });
          await page.waitForTimeout(250);
          for (const motivo of await page.evaluate(medirGeometria, { janelaLarga: janela[0] >= 1280, colunaValor })) falha(nomeJanela(janela), motivo);
          // CAPTURAS=<pasta> grava uma imagem por rota e janela, para conferência visual.
          if (process.env.CAPTURAS) {
            await page.evaluate(() => {
              window.scrollTo(0, 0);
              for (const pane of document.querySelectorAll(".ps-conteudo__rolagem, .ps-conteudo")) pane.scrollTop = 0;
            });
            const target = path.join(process.env.CAPTURAS, `${fatia}-${nome}-${janela[0]}x${janela[1]}.png`);
            console.log("CAPTURA=" + target);
            await page.screenshot({ path: target });
          }
        }
        if (nome === "conciliacao-legado") {
          for (const [width, height] of [[1440, 900], [924, 540]]) {
            await page.setViewportSize({ width, height });
            const tabela = page.locator(".conciliacao-carga__titulo-valores + .conciliacao-carga__tabela");
            const linha = tabela.locator(".pat-ab-row").first();
            if (await linha.getAttribute("aria-expanded") !== "true") await linha.click();
            const detalhe = tabela.locator(".pat-ab-detail-row");
            await detalhe.waitFor();
            await detalhe.scrollIntoViewIfNeeded();
            const texto = await detalhe.innerText();
            const rotulos = texto.replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
            const valores = (texto.match(/250,00/g) ?? []).length;
            console.log(`Conciliação ${width}x${height}: ${JSON.stringify({ texto, valores })}`);
            if (!rotulos.includes("sistema antigo") || !rotulos.includes("neste sistema") || valores !== 2) {
              falha(`${width}x${height}`, `os dois valores comparados precisam continuar no detalhe: ${texto.replace(/\s+/g, " ")}`);
            }
            if (process.env.CAPTURAS) await page.screenshot({ path: path.join(process.env.CAPTURAS, `${fatia}-${nome}-valores-${width}x${height}.png`) });
          }
        }
        if (nome === "orcamentos") {
          await page.getByRole("button", { name: "Novo orçamento", exact: true }).click();
          const dialogo = page.getByRole("dialog");
          await dialogo.waitFor();
          for (const [width, height] of [[1440, 900], [924, 540]]) {
            await page.setViewportSize({ width, height });
            const problemas = await dialogo.evaluate((el) => {
              const caixa = el.getBoundingClientRect();
              const formulario = el.querySelector("form");
              const botoes = [...el.querySelectorAll("button.ui-button")];
              return [
                ...(caixa.width < caixa.height ? ["janela de orçamento sem paisagem"] : []),
                ...(caixa.left < 0 || caixa.right > innerWidth + 1 ? ["janela de orçamento passa da tela"] : []),
                ...(formulario && formulario.scrollWidth > formulario.clientWidth + 1 ? ["formulário de orçamento rola de lado"] : []),
                ...botoes.filter((button) => button.getBoundingClientRect().height < 43.5).map((button) => `ação do orçamento abaixo de 44 px: ${button.textContent.trim()}`),
              ];
            });
            for (const problema of problemas) falha(`${width}x${height}`, problema);
            if (process.env.CAPTURAS) await page.screenshot({ path: path.join(process.env.CAPTURAS, `${fatia}-${nome}-cadastro-${width}x${height}.png`) });
          }
        }
        if (nome === "notificacoes" || nome === "central") {
          await page.getByRole("button", { name: nome === "central" ? "Cadastrar notificação" : "Nova notificação", exact: true }).click();
          const dialogo = page.getByRole("dialog");
          await dialogo.waitFor();
          for (const [width, height] of [[1440, 900], [924, 540]]) {
            await page.setViewportSize({ width, height });
            const problemas = await dialogo.evaluate((el) => {
              const caixa = el.getBoundingClientRect();
              const corpo = el.querySelector(".pat-notifications-form");
              const rodape = el.querySelector(".pat-notifications-actions")?.getBoundingClientRect();
              return [
                ...(caixa.width < caixa.height ? ["janela de cadastro sem paisagem"] : []),
                ...(caixa.left < 0 || caixa.right > innerWidth + 1 ? ["janela de cadastro passa da tela"] : []),
                ...(corpo && corpo.scrollWidth > corpo.clientWidth + 1 ? ["formulário de cadastro rola de lado"] : []),
                ...(rodape && rodape.bottom > innerHeight ? ["ações do cadastro ficam fora da janela"] : []),
              ];
            });
            for (const problema of problemas) falha(`${width}x${height}`, problema);
            if (process.env.CAPTURAS) await page.screenshot({ path: path.join(process.env.CAPTURAS, `${fatia}-${nome}-cadastro-${width}x${height}.png`) });
          }
        }
      } catch (e) {
        const texto = await page.locator("body").innerText().catch(() => "");
        falha("todas", `não deu para medir: ${String(e.message).split("\n")[0].slice(0, 160)} ${String(e.message).split("\n").slice(1, 14).join(" | ")} | tela: ${texto.replace(/\s+/g, " ").slice(-200)}`);
      }
      for (const erro of erros) falha("todas", `erro na página: ${erro.slice(0, 200)}`);
      await contexto.close();
      falhas += achados.length;
      console.log(achados.length ? `FALHA ${fatia} ${rota}\n  ${achados.join("\n  ")}` : `ok    ${fatia} ${rota}`);
    }
  } finally {
    await browser?.close();
    vite.kill();
  }
  console.log(`${escolhidas.length} rota(s), ${falhas} falha(s)`);
  if (falhas) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
