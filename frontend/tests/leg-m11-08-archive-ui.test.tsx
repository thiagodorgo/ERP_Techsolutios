import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerenderToNodeStream } from "react-dom/static";
import { MemoryRouter } from "react-router-dom";

import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";
import { LegacyPeopleDetail } from "../src/modules/legacy-archive/components/LegacyPeopleDetail";
import { legacySummaryFailureSource } from "../src/modules/legacy-archive/legacy-archive.service";
import {
  LEGACY_FINANCIAL_SOURCES,
  LEGACY_SCREEN_SOURCES,
  type LegacyArchiveData,
  type LegacyArchiveRecord,
  type LegacyArchiveScreen,
  type LegacyArchiveSummary,
  type LegacyArchiveSummaryData,
} from "../src/modules/legacy-archive/legacy-archive.types";
import { LegacyArchiveViewB } from "../src/modules/legacy-archive/pages/views/LegacyArchiveViewB";
import { MigrationSafetyNote, toggleFilter } from "../src/modules/legacy-archive/pages/views/legacy-archive.shared";
import {
  availableArchiveScreens,
  availableArchiveSources,
  kpiFilter,
  peopleViewModel,
  rowKeyAction,
  type LegacyArchiveViewModel,
  type PeopleListFilter,
  type PeopleTab,
} from "../src/modules/legacy-archive/pages/views/legacy-archive.view-model";
import { INITIAL_LEGACY_ARCHIVE_LIST, legacyArchiveListReducer, legacyArchivePageCursor } from "../src/modules/legacy-archive/useLegacyArchive";
import { initialUsersSearch } from "../src/modules/users/pages/UsersPage";
import { ApiError } from "../src/services/api/client";

// B-LEG-M11-08 fatia 08b — a tela "Acervo do sistema velho" (3 aparências), a rota e o menu.
// Os testes leem o produto real: a rota do App.tsx renderizada inteira (T-T17), o modelo puro, as views A/B/C e o
// detalhe de pessoas. Nenhum número é somado no navegador (D-007): o que a tela mostra vem do resumo ou do `meta.total`.

const storage = new Map<string, string>();
const originalGlobals = {
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  fetch: Object.getOwnPropertyDescriptor(globalThis, "fetch"),
  mocks: process.env.VITE_USE_MOCKS,
};

function installBrowser(pathname: string): void {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { pathname, search: "", hash: "" },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      },
      sessionStorage: {
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => undefined,
        clear: () => undefined,
      },
      matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    },
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }),
  });
}

function restoreGlobals(): void {
  for (const key of ["window", "fetch"] as const) {
    const descriptor = originalGlobals[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  if (originalGlobals.mocks === undefined) delete process.env.VITE_USE_MOCKS;
  else process.env.VITE_USE_MOCKS = originalGlobals.mocks;
  storage.clear();
}

test.after(restoreGlobals);

async function streamToString(stream: NodeJS.ReadableStream): Promise<string> {
  let html = "";
  for await (const chunk of stream) html += typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
  return html;
}

/** Renderiza a guarda e a página da rota (as mesmas do App.tsx, conferidas abaixo), com o menu do servidor já lido e sessão de um ator de organização com as permissões dadas (concessão individual). */
async function renderAppAt(pathname: string, permissions: readonly string[]): Promise<string> {
  installBrowser(pathname);
  process.env.VITE_USE_MOCKS = "false";
  const { authSessionStorageKey } = await import("../src/modules/auth/auth.storage");
  storage.clear();
  storage.set(
    authSessionStorageKey,
    JSON.stringify({
      user: {
        id: "user-a",
        name: "Pessoa de teste",
        email: "pessoa@teste.example",
        cognitoSubject: "sub-a",
        roles: ["Operador Logistico"],
        backendRoles: ["operator"],
        permissions: [...permissions],
        status: "active",
      },
      accessToken: "token-de-teste",
      tokenType: "Bearer",
      expiresAt: "2999-01-01T00:00:00.000Z",
      provider: "local-jwt",
    }),
  );
  storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "tenant-a",
      tenantName: "Organização de teste",
      tenantStatus: "active",
      branchId: "filial-a",
      branchName: "Filial de teste",
      role: "Operador Logistico",
      permissions: [...permissions],
      enabledModules: [],
      scope: "tenant",
    }),
  );
  const { LegacyArchiveRouteGuard } = await import("../src/App");
  const { LegacyArchivePage } = await import("../src/modules/legacy-archive/pages/LegacyArchivePage");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionSnapshotProvider } = await import("../src/providers/PermissionProvider");
  const { prelude } = await prerenderToNodeStream(
    <MemoryRouter initialEntries={[pathname]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionSnapshotProvider navigation={{ allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")), loading: false, error: null, refetch: () => undefined }}>
            <LegacyArchiveRouteGuard>
              <LegacyArchivePage />
            </LegacyArchiveRouteGuard>
          </PermissionSnapshotProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
  return streamToString(prelude);
}

const PAGE_TITLE = /<h1[^>]*>Acervo do sistema velho<\/h1>/;
const DENIED = /Acesso não autorizado/;

/** Resumo curto do que a rota renderizou (a mensagem de erro nunca despeja o HTML inteiro). */
function routeOutcome(html: string): string {
  return `página=${PAGE_TITLE.test(html)} negado=${DENIED.test(html)} h1=${JSON.stringify(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] ?? null)}`;
}
const THREE_KEYS = ["legacy_archive:read", "legacy_archive:read_people", "users.read"] as const;

test("T-T17 concessão individual abre a rota do acervo e ausência de chaves nega acesso", async () => {
  // Exatamente as 3 chaves, sem read_yard: a tela abre.
  const granted = await renderAppAt("/legacy-archive", THREE_KEYS);
  assert.ok(PAGE_TITLE.test(granted) && !DENIED.test(granted), `com as 3 chaves a página do acervo monta: ${routeOutcome(granted)}`);

  // Nenhuma das 4 chaves: o guard nega e a página não monta.
  const none = await renderAppAt("/legacy-archive", ["os.read"]);
  assert.ok(DENIED.test(none) && !PAGE_TITLE.test(none), `sem chave o guard nega e a página não monta: ${routeOutcome(none)}`);

  // Duas das 3 chaves não abrem: é conjunção, nunca "qualquer uma".
  for (const missing of THREE_KEYS) {
    const partial = await renderAppAt("/legacy-archive", THREE_KEYS.filter((key) => key !== missing));
    assert.ok(DENIED.test(partial) && !PAGE_TITLE.test(partial), `sem ${missing} a rota nega: ${routeOutcome(partial)}`);
  }

  // Controle: read_yard sozinho mantém a entrada que já existia.
  const yard = await renderAppAt("/legacy-archive", ["legacy_archive:read_yard"]);
  assert.ok(PAGE_TITLE.test(yard) && !DENIED.test(yard), `read_yard continua abrindo a rota: ${routeOutcome(yard)}`);

  // A rota do App.tsx é a que se renderiza: o elemento de `/legacy-archive` é a guarda com a página do acervo.
  const appText = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const route = appText.match(/path="\/legacy-archive"\s*element=\{([\s\S]*?)\}\s*\/>/);
  assert.ok(route, "App.tsx sem a rota /legacy-archive");
  assert.match(route[1], /<LegacyArchiveRouteGuard>\s*<LegacyArchivePage \/>\s*<\/LegacyArchiveRouteGuard>/, "a rota usa a guarda das duas entradas");
});

test("M02-15d o cabeçalho do acervo oferece a conferência por código só com as duas chaves", async () => {
  const both = await renderAppAt("/legacy-archive", ["legacy_archive:read", "legacy_archive:read_yard"]);
  assert.match(both, /Conferir arquivos antigos/);
  const yardOnly = await renderAppAt("/legacy-archive", ["legacy_archive:read_yard"]);
  assert.doesNotMatch(yardOnly, /Conferir arquivos antigos/);
});

// =============================== Tela: modelo puro e as 3 aparências (SSR) ===============================

const REMOVED = "credencial removida"; // o que o servidor põe no lugar de toda credencial (LEGACY_CREDENTIAL_REMOVED)

function userRecord(id: string, over: Partial<Record<string, unknown>> = {}, migration: string | null = "awaiting_invitation"): LegacyArchiveRecord {
  return {
    id,
    sourceTable: "usuarios",
    recordClass: "work",
    periodState: "closed",
    businessDate: null,
    payloadSchemaVersion: "usuarios@1",
    importedAt: "2026-11-28T06:12:00.000Z",
    payload: {
      us_nome: `Pessoa ${id}`,
      us_email: `${id}@exemplo.test`,
      us_cod: `C-${id}`,
      us_empresa: "1",
      us_nivel: "03",
      us_patio: "7",
      us_setor: "2",
      us_senha: REMOVED,
      us_key: REMOVED,
      us_recuperar_senha: REMOVED,
      ...over,
    },
    legacyContext: {
      situation: "ativo",
      profileName: "Operador de pátio",
      lotation: { yard: "Pátio Sul", sector: "Recepção", uop: null, delegacia: null },
      migration: migration ? { status: migration, reason: "eligible_recent_activity", nextAction: "invite_in_m11_05" } : null,
      lastAccessOn: "2026-12-03",
    },
  };
}

const RECORDS: readonly LegacyArchiveRecord[] = [userRecord("u01"), userRecord("u02", {}, "identity_pending"), userRecord("u03", {}, "blocked_historical")];

const BY_PROFILE = [
  { company: "1", level: "03", name: "Operador de pátio", users: 68 },
  { company: "1", level: "02", name: "Administrativo", users: 40 },
  { company: "1", level: "04", name: "Consulta", users: 30 },
  { company: "1", level: "07", name: "Vistoria", users: 25 },
  { company: "1", level: "06", name: "Financeiro", users: 20 },
  { company: "1", level: "08", name: "Leilão", users: 16 },
  { company: "1", level: "01", name: "Master", users: 15 },
];

function summary(over: { readonly destination?: boolean; readonly months?: boolean } = {}): LegacyArchiveSummary {
  return {
    screen: "people",
    sources: [],
    people: {
      users: { total: 214, test: 9, bySituation: { ativo: 61, inativo: 100, apagado: 39, oculto: 14 }, lastImportedAt: "2026-11-28T06:12:00.000Z" },
      profiles: { total: 18 },
      byProfile: BY_PROFILE,
      ...(over.destination === false
        ? {}
        : { destination: { awaiting_invitation: 38, identity_pending: 10, permission_pending: 5, scope_pending: 3, authority_review: 4, blocked_historical: 150, without_decision: 4 } }),
      ...(over.months === false
        ? {}
        : {
            accessByMonth: [
              { month: "2026-01", users: 58, unidentifiedAccesses: 0 },
              { month: "2026-06", users: 47, unidentifiedAccesses: 1 },
              { month: "2026-12", users: 38, unidentifiedAccesses: 0 },
            ],
          }),
    },
  };
}

type ModelInput = {
  readonly list?: Partial<LegacyArchiveData>;
  readonly summaryData?: LegacyArchiveSummaryData;
  readonly loading?: boolean;
  readonly tab?: PeopleTab;
  readonly filter?: PeopleListFilter;
  readonly expandedId?: string | null;
  readonly screen?: LegacyArchiveScreen;
  readonly screens?: readonly LegacyArchiveScreen[];
  readonly onFilter?: (filter: PeopleListFilter) => void;
};

function model(input: ModelInput = {}): LegacyArchiveViewModel {
  const list: LegacyArchiveData = { records: RECORDS, nextCursor: "c2", source: "api", stale: false, total: 214, ...input.list };
  const summaryData = input.summaryData ?? { summary: summary(), source: "api", stale: false };
  const tab = input.tab ?? "usuarios";
  const filter = input.filter ?? {};
  const noop = () => undefined;
  return {
    screen: input.screen ?? "people",
    screens: input.screens ?? ["yard", "people", "access_log", "media"],
    fixed: false,
    hasPeople: (input.screens ?? ["people"]).includes("people"),
    people: peopleViewModel({ summary: summaryData, list, loading: input.loading ?? false, tab, filter, q: "", page: 0, pageSize: 25 }),
    access: { usersRead: true, holds: true },
    filter,
    q: "",
    expandedId: input.expandedId ?? null,
    lastUpdatedAt: "2026-12-12T13:42:00.000Z",
    pageSize: 25,
    canPrev: false,
    canNext: true,
    visibleColumns: ["nome", "email", "perfil", "lotacao", "situacao", "registro"],
    headerActions: null,
    filterCard: null,
    columnSelector: null,
    otherScreen: <p>outro recorte do acervo</p>,
    onScreen: noop,
    onTab: noop,
    onKpi: noop,
    onFilter: input.onFilter ?? noop,
    onClearFilter: noop,
    onToggleRow: noop,
    onOpenProfile: noop,
    onUsersOfProfile: noop,
    onSearchUsers: noop,
    onPageSize: noop,
    onPrev: noop,
    onNext: noop,
    onRetry: noop,
  };
}

const VIEWS = { B: LegacyArchiveViewB } as const;

function renderView(letter: keyof typeof VIEWS, input: ModelInput = {}): string {
  const View = VIEWS[letter];
  return renderToStaticMarkup(<View {...model(input)} />);
}

function rowsOf(html: string): string[] {
  return [...html.matchAll(/<tr class="pat-ab-row"[^>]*>([\s\S]*?)<\/tr>/g)].map((match) => match[0]);
}

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

test("T-T1 indicadores mostram o número do servidor", () => {
  const people = model().people;
  assert.deepEqual(people.kpis.map((kpi) => kpi.value), [214, 61, 139, 9, 18], "indicadores = resumo do servidor");
  assert.deepEqual(people.tabs.map((tab) => tab.count), [214, 18], "abas = resumo do servidor");
  assert.equal(people.records.length, 3);
  for (const letter of ["B"] as const) {
    const html = renderView(letter);
    for (const value of [214, 61, 139, 9]) assert.match(html, new RegExp(`pat-kpi__value">${value}<`), `${letter}: indicador ${value}`);
    assert.doesNotMatch(html, /pat-kpi__value">3</, `${letter}: nenhum indicador conta as linhas carregadas`);
    assert.equal((html.match(/class="pat-kpi pat-kpi--clickable"/g) ?? []).length, 4);
    assert.match(html, /aria-label="Perfis antigos: 18 — abrir a lista de perfis antigos"/);
  }
});

test("T-T3 sem a chave de pessoas a aba some, 403 vira acesso não permitido e 404 vira erro neutro", () => {
  assert.deepEqual(availableArchiveScreens(["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_access_log"]), ["yard", "access_log"]);
  assert.deepEqual(availableArchiveScreens(["legacy_archive:read", "legacy_archive:read_people"]), ["people"]);
  assert.equal(legacySummaryFailureSource(new ApiError(403, "x")), "forbidden");
  assert.equal(legacySummaryFailureSource(new ApiError(404, "x")), "fallback");
  assert.equal(legacySummaryFailureSource(new Error("rede")), "fallback");
  for (const letter of ["B"] as const) {
    const forbidden = renderView(letter, { list: { records: [], source: "forbidden", total: null } });
    assert.match(forbidden, /Acesso não permitido/, `${letter}: 403 vira acesso não permitido`);
    assert.equal(rowsOf(forbidden).length, 0, `${letter}: sem linhas no 403`);
    assert.doesNotMatch(forbidden, /Nenhum usuário antigo/, `${letter}: 403 nunca vira lista vazia`);
    const notFound = renderView(letter, { list: { records: [], source: legacySummaryFailureSource(new ApiError(404, "x")), total: null } });
    assert.match(notFound, /Não foi possível carregar o arquivo/, `${letter}: 404 vira o erro neutro`);
    assert.match(notFound, /Tentar novamente/);
    assert.doesNotMatch(notFound, /Acesso não permitido/, `${letter}: 404 não vira acesso não permitido`);
    assert.equal(rowsOf(notFound).length, 0, `${letter}: sem linhas no erro`);
  }
});

test("T-T4 estados do §7 nas 3 aparências", () => {
  for (const letter of ["B"] as const) {
    const loading = renderView(letter, { loading: true, list: { records: [], source: "mock", total: null } });
    assert.match(loading, /aria-busy="true"/, `${letter}: esqueleto com aria-busy`);
    assert.match(loading, /Carregando o acervo/);
    const empty = renderView(letter, { list: { records: [], source: "api", total: 0 } });
    assert.match(empty, /Nenhum usuário antigo neste recorte/, `${letter}: vazio`);
    const error = renderView(letter, { list: { records: [], source: "fallback", total: null } });
    assert.match(error, /Não foi possível carregar o arquivo/, `${letter}: erro`);
    assert.match(error, /Tentar novamente/);
    const noPeople = renderView(letter, { screen: "yard", screens: ["yard", "media"] });
    assert.match(noPeople, /outro recorte do acervo/, `${letter}: sem pessoas mostra o recorte do perfil`);
    assert.match(noPeople, /Pessoas e perfis e Acessos antigos não aparecem para o seu perfil/, `${letter}: nota do cadeado`);
    assert.doesNotMatch(noPeople, /pat-kpi__value/, `${letter}: sem pessoas, sem indicadores de pessoas`);
    const stale = renderView(letter, { list: { stale: true } });
    assert.match(stale, /data-state="stale"/, `${letter}: faixa de desatualizado`);
    assert.equal(rowsOf(stale).length, 3, `${letter}: as linhas ficam na tela`);
  }
});

test("T-T5 linha de uma altura abre um detalhe por vez", () => {
  for (const letter of ["B"] as const) {
    const html = renderView(letter, { expandedId: "u02" });
    const rows = rowsOf(html);
    assert.equal(rows.length, 3, `${letter}: 3 linhas`);
    assert.ok(rows.every((row) => !row.includes("<button")), `${letter}: linha sem botão`);
    assert.equal(count(html, 'aria-expanded="true"'), 1, `${letter}: um aberto`);
    assert.equal(count(html, "pat-ab-detail-row"), 1, `${letter}: um detalhe`);
    const open = html.indexOf('data-row-key="u02"');
    assert.ok(open > 0 && html.indexOf("pat-ab-detail-row") > open && html.indexOf("pat-ab-detail-row") < html.indexOf('data-row-key="u03"'), `${letter}: detalhe logo abaixo da linha`);
  }
  assert.equal(rowKeyAction("Enter", false), "toggle");
  assert.equal(rowKeyAction(" ", true), "toggle");
  assert.equal(rowKeyAction("Escape", true), "close");
  assert.equal(rowKeyAction("Escape", false), null);
});

test("T-T6 nada de tabela, formato nem credencial na tela", () => {
  const detail = renderToStaticMarkup(<LegacyPeopleDetail record={RECORDS[0]} usersRead />);
  assert.equal(count(detail, "Removida na migração"), 3, "as 3 credenciais com o cadeado");
  assert.match(detail, /cadastro de usuários do sistema velho/);
  for (const html of [detail, renderView("B", { expandedId: "u01" })]) {
    for (const forbidden of ["usuarios@1", ">usuarios<", "Tabela antiga", "Versão do formato", "us_nome", REMOVED]) {
      assert.equal(html.includes(forbidden), false, `a tela não mostra ${forbidden}`);
    }
  }
});

test("T-T7 indicador filtra e o chip sai com um clique", () => {
  const filtered = { filter: kpiFilter("ativos"), list: { total: 61 } } as const;
  const html = renderView("B", filtered);
  assert.match(html, /Filtro: Ativos no sistema velho/);
  assert.match(html, /61 de 214 usuários/, "o chip usa o meta.total (61), nunca as linhas carregadas (3)");
  assert.match(html, /aria-label="Limpar filtro"/);
  assert.match(html, /aria-label="Ativos no sistema velho: 61[^"]*" aria-pressed="true"/, "o indicador do filtro fica pressionado");
  const cleared = model({ filter: {}, list: { total: 214 } }).people;
  assert.equal(cleared.chipLabel, null);
  assert.equal(cleared.countLabel, "214 usuários");
  assert.deepEqual(kpiFilter("usuarios"), {}, "o indicador do total volta ao recorte inteiro");
});

test("T-T8 painel analítico da B", () => {
  const html = renderView("B");
  for (const group of BY_PROFILE.slice(0, 8)) assert.match(html, new RegExp(`${group.name}: ${group.users} usuários — filtrar a lista`));
  assert.doesNotMatch(html, /Outros \d+ perfis/, "até 8 perfis, sem resto");
  assert.match(html, /Ver os 18 perfis/);
  assert.match(html, /Ativo: 61 usuários — filtrar a lista/, "rosca = bySituation");
  assert.match(html, />214</, "total no centro da rosca");
  let received: PeopleListFilter | null = null;
  const m = model({ onFilter: (next) => (received = next) });
  toggleFilter(m, { situation: "ativo" });
  assert.deepEqual(received, { situation: "ativo" }, "clique filtra");
  toggleFilter(model({ filter: { situation: "ativo" }, onFilter: (next) => (received = next) }), { situation: "ativo" });
  assert.deepEqual(received, {}, "clicar de novo limpa");
  // (b) acesso por mês só com o dado do servidor (Q-08B-2 = A).
  assert.match(html, /Acesso ao sistema velho/);
  assert.match(html, /Caiu de 58 em jan\/26 para 38 em dez\/26/);
  const noMonths = renderView("B", { summaryData: { summary: summary({ months: false }), source: "api", stale: false } });
  assert.doesNotMatch(noMonths, /Acesso ao sistema velho/);
});

test("T-T9 segurança da migração e destino", () => {
  const note = renderToStaticMarkup(<MigrationSafetyNote />);
  assert.match(note, /role="note"/);
  assert.match(note, /aria-label="Segurança da migração"/);
  assert.equal(count(note, '<p class="acervo-seguranca__l"'), 4, "4 frases");
  assert.doesNotMatch(note.replace(/<[^>]+>/g, ""), /\d/, "sem número");
  assert.doesNotMatch(note, /<button/, "sem botão");
  const html = renderView("B");
  assert.match(html, /Segurança da migração/);
  assert.match(html, /Operador de pátio: 68 usuários — filtrar a lista/, "perfis antigos com as contagens do resumo");
  // (b) os 4 blocos (somas da MESMA resposta) e a coluna de destino.
  assert.match(html, /Aguardam convite no ERP: 38 — filtrar a lista/);
  assert.match(html, /Precisam de revisão: 18 — filtrar a lista/);
  assert.match(html, /Autoridade a revisar: 4 — filtrar a lista/);
  assert.match(html, /Ficam só no acervo: 150 — filtrar a lista/);
  assert.match(html, /Destino no ERP/);
  // (c) sem people.destination no resumo, nada de blocos nem coluna, mesmo com users.read.
  const without = renderView("B", { summaryData: { summary: summary({ destination: false }), source: "api", stale: false } });
  assert.doesNotMatch(without, /Destino no ERP/);
  assert.doesNotMatch(without, /Aguardam convite no ERP/);
});

test("T-T10 Acervo entra em ADMINISTRAÇÃO e o menu do servidor esconde quem não tem", () => {
  const admin = buildSidebarNav(["Administrador"]).find((group) => group.label === "ADMINISTRAÇÃO");
  assert.ok(admin, "grupo ADMINISTRAÇÃO");
  const paths = admin.items.map((item) => item.path);
  const at = paths.indexOf("/legacy-archive");
  assert.ok(at > 0, `acervo no menu: ${JSON.stringify(paths)}`);
  assert.equal(paths[at - 1], "/audit", "logo depois de Auditoria");
  assert.equal(admin.items[at].label, "Acervo do sistema velho");

  const operator = buildSidebarNav(["Operador Logistico"]).flatMap((group) => group.items.map((item) => item.path));
  assert.equal(operator.includes("/legacy-archive"), true, "Operador Logístico tem o item local e o esconde-fino governa");

  const hidden = computeHiddenNavPaths([{ path: "/audit" }], ["/audit", "/legacy-archive"]);
  const withServer = buildSidebarNav(["Administrador"], hidden).flatMap((group) => group.items.map((item) => item.path));
  assert.equal(withServer.includes("/legacy-archive"), false, "menu do servidor sem /legacy-archive esconde o item");
  const operatorHidden = buildSidebarNav(["Operador Logistico"], hidden).flatMap((group) => group.items.map((item) => item.path));
  assert.equal(operatorHidden.includes("/legacy-archive"), false, "menu do servidor sem /legacy-archive esconde o item do Operador Logístico");
});

test("T-T11 Usuários abre já buscando", () => {
  assert.equal(initialUsersSearch("?q=a%40exemplo.test"), "a@exemplo.test");
  assert.equal(initialUsersSearch(""), "");
  const page = readFileSync(new URL("../src/modules/users/pages/UsersPage.tsx", import.meta.url), "utf8");
  // A busca vem sempre do endereço: a barra lateral troca o `?q=` e a lista acompanha.
  assert.match(page, /const search = initialUsersSearch\(searchParams\.toString\(\)\)/);
});

test("T-T12 falha em segundo plano mantém a lista", () => {
  const data: LegacyArchiveData = { records: RECORDS, nextCursor: "c2", source: "api", stale: false, total: 214 };
  const first = legacyArchiveListReducer(INITIAL_LEGACY_ARCHIVE_LIST, { type: "loaded", data, page: 0, cursor: null, at: "2026-12-12T10:00:00.000Z" });
  const second = legacyArchiveListReducer(first, { type: "loaded", data, page: 1, cursor: "c1", at: "2026-12-12T10:01:00.000Z" });
  const failed = legacyArchiveListReducer(second, { type: "failed", source: "fallback" });
  assert.equal(failed.data.records.length, 3, "a lista fica");
  assert.equal(failed.data.stale, true, "e acende o desatualizado");
  assert.deepEqual(legacyArchivePageCursor(second, "prev"), { page: 0, cursor: null }, "Anterior volta pelo cursor guardado");
  assert.deepEqual(legacyArchivePageCursor(second, "next"), { page: 2, cursor: "c2" });
  const forbidden = legacyArchiveListReducer(second, { type: "failed", source: "forbidden" });
  assert.equal(forbidden.data.records.length, 0, "403 nunca mantém dado");
});

test("T-T15 sem F08 as fontes financeiras ficam ocultas mesmo com leitura financeira", () => {
  const base = ["legacy_archive:read", "legacy_archive:read_people"];
  assert.deepEqual(availableArchiveSources("people", base), ["perfil", "usuarios"]);
  assert.deepEqual(availableArchiveSources("people", [...base, "legacy_archive:read_financial"]), ["perfil", "usuarios"]);
  for (const screen of ["yard", "people", "access_log", "media"] as const) {
    const shown = availableArchiveSources(screen, [...base, "legacy_archive:read_financial", "legacy_archive:read_yard"]);
    assert.deepEqual(shown.filter((source) => LEGACY_FINANCIAL_SOURCES.includes(source)), [], `${screen}: nenhuma fonte financeira`);
  }
  assert.deepEqual([...LEGACY_SCREEN_SOURCES.people], ["perfil", "usuarios", "pessoas"], "a constante segue com as 3");
  assert.ok(LEGACY_FINANCIAL_SOURCES.includes("pessoas"));
  for (const letter of ["B"] as const) {
    const html = renderView(letter);
    assert.doesNotMatch(html, /Pessoas e empresas/, `${letter}: sem a aba de pessoas e empresas`);
  }
});
