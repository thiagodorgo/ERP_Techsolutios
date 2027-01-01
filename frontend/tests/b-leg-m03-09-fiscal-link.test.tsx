import { fixtureNavigationMenu as getMockNavigationMenu } from "./helpers/fixture-menu";
import { fixtureMenuMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation, useNavigate } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { PermissionGuard } = await import("../src/guards/PermissionGuard");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { FiscalDocumentsPage } = await import("../src/modules/finance/pages/InvoicesPage");

const processId = "77777777-7777-4777-8777-777777777777";
const nextProcessId = "99999999-9999-4999-8999-999999999999";
const unavailableId = "88888888-8888-4888-8888-888888888888";
const fiscalPath = "/finance/documentos-fiscais";
const destination = `${fiscalPath}?processId=${processId}`;
const dossier = `/patios/processos/${processId}?conta=externa`;
const statementPath = `/impound-processes/${processId}/charges/statement`;
const commentsPath = `/impound-processes/${processId}/charge-comments`;
const comments = [
  { id: "c1", authorName: "Pessoa A", createdAt: "2026-12-20T12:00:00Z", body: "Primeira observação", alert: true },
  { id: "c2", authorName: "Pessoa B", createdAt: "2026-12-20T13:00:00Z", body: "Segunda observação", alert: false },
];
const guidePermissions = ["impound:read", "charging:read", "screen:impound_charges"];
const permissions = [...guidePermissions, "fiscal_documents:read", "screen:finance.fiscalDocuments"];
const act = (React as unknown as { act: (fn: () => void) => Promise<void> }).act;

function respond(data: unknown, status = 200) {
  return Response.json(data, { status });
}

async function mount(t: TestContext, entry: string, appearance = "C", grants = permissions) {
  const requests: URL[] = [];
  const missing = new Set<string>();
  const chargeReads: string[] = [];
  const statements: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname.replace("/api/v1", "");
    if (path === "/navigation/menu") return respond({ data: getMockNavigationMenu().data, metadata: { ...fixtureMenuMetadata(), governedPaths: [] } });
    if (path === `/impound-processes/${processId}`) {
      return respond({ data: { id: processId, vehiclePlate: "TST0A00", status: "IN_REMOVAL", custodySeqHead: 1 } });
    }
    if (path === `/impound-processes/${nextProcessId}`) {
      return respond({ data: { id: nextProcessId, vehiclePlate: "TST0B00", status: "IN_REMOVAL", custodySeqHead: 1 } });
    }
    if (path === `/impound-processes/${nextProcessId}/charges/statement`) {
      statements.push(url);
      return respond({ data: { processId: nextProcessId, total: "50.00", paidTotal: "0.00", balance: "50.00", lines: [] } });
    }
    if (path === statementPath) {
      statements.push(url);
      chargeReads.push(path);
      return respond({ data: {
        processId, total: "123.45", paidTotal: "23.45", balance: "100.00",
        lines: [
          { id: "paid", kind: "ADDITIONAL", quantity: "1.00", unitAmount: "23.45", totalAmount: "23.45", settledAt: comments[0]!.createdAt },
          { id: "open", kind: "REMOVAL", quantity: "1.00", unitAmount: "100.00", totalAmount: "100.00" },
        ],
      } });
    }
    if (path === commentsPath) {
      chargeReads.push(path);
      return respond({ data: comments });
    }
    if (path === "/fiscal/documents") {
      requests.push(url);
      return respond({
        items: [],
        summary: { total: 0, byStatus: {}, stuck: 0, totalAmount: "0.00" },
        pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 1 },
      });
    }
    missing.add(path);
    return respond({ error: { code: "NOT_FOUND", reason: "not_found", message: "Não encontrado" } }, 404);
  });

  dom.storage.clear();
  const context = {
    tenantId: "org-sintetica", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1",
    branchName: "Matriz", role: "manager", permissions: grants, enabledModules: ["patios", "finance"], scope: "tenant",
  };
  setStoredAuthSession({
    ...mockSession,
    tenant: { id: context.tenantId, name: context.tenantName },
    user: { ...mockSession.user, roles: ["manager"], permissions: grants },
    contexts: [context],
  } as never);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(context));
  dom.win.localStorage.setItem(`techsol.aparencia.${context.tenantId}.${mockSession.user.id}`, JSON.stringify({ "processo-dossie": appearance }));

  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  t.after(async () => {
    await act(() => root.unmount());
    dom.doc.body.removeChild(container);
  });
  let address = "";
  let navigate: ReturnType<typeof useNavigate>;
  function CurrentAddress() {
    const { pathname, search } = useLocation();
    navigate = useNavigate();
    address = pathname + search;
    return null;
  }
  await act(() => root.render(
    <MemoryRouter initialEntries={[entry]}>
      <AuthProvider><TenantProvider><PermissionProvider>
        <CurrentAddress />
        <Routes>
          <Route path="/patios/processos/:processId" element={<ProcessoDossiePage />} />
          <Route path={fiscalPath} element={
            <PermissionGuard permissions={["fiscal_documents:read"]}>
              <PermissionGuard permissions={["screen:finance.fiscalDocuments"]}><FiscalDocumentsPage /></PermissionGuard>
            </PermissionGuard>
          } />
        </Routes>
      </PermissionProvider></TenantProvider></AuthProvider>
    </MemoryRouter>,
  ));
  return { container, requests, missing, chargeReads, statements, go: (path: string) => act(() => { void navigate(path); }), address: () => address };
}

async function openReleaseSection(container: MiniDomElement, appearance: string) {
  assert.ok(elements(container, el => el.getAttribute("data-aparencia") === appearance).length, text(container));
  if (appearance !== "A") {
    const opener = elements(container, el => appearance === "B"
      ? el.getAttribute("role") === "tab" && /^(Débitos e liberação|Liberação)$/.test(text(el))
      : el.getAttribute("data-row-key") === "liberacao")[0];
    assert.ok(opener);
    await act(() => opener.click());
  }
}

async function openGuide(t: TestContext, appearance = "C", grants = permissions) {
  const page = await mount(t, dossier, appearance, grants);
  const { container } = page;
  await openReleaseSection(container, appearance);
  const guide = elements(container, el => hasClass(el, "m03-guia-debitos"))[0];
  assert.ok(guide, "Guia de débitos aberta");
  const links = elements(guide, el => el.localName === "a" && el.getAttribute("href")?.startsWith(fiscalPath) === true);
  return { ...page, guide, links };
}

test("T-M03-10-05 · nenhuma chave de leitura isolada mostra débitos no dossiê", async t => {
  for (const appearance of ["C"]) {
    for (const missingGrant of ["charging:read", "screen:impound_charges"]) {
      await t.test(`${appearance} sem ${missingGrant}`, async sub => {
        const { container, chargeReads } = await mount(sub, dossier, appearance, permissions.filter(grant => grant !== missingGrant));
        await openReleaseSection(container, appearance);
        assert.doesNotMatch(text(container), /Guia de débitos|Débitos e liberação|Observações da cobrança|Documentos fiscais do processo/);
        assert.equal(elements(container, el => hasClass(el, "m03-guia-debitos")).length, 0);
        assert.deepEqual(chargeReads, []);
      });
    }
  }
});

test("T-M03-10-04/10 · valores e observações vêm das rotas do mesmo processo", async t => {
  const { container, guide, chargeReads } = await openGuide(t);
  assert.deepEqual([...new Set(chargeReads)].sort(), [commentsPath, statementPath].sort());
  assert.match(text(guide), /123,45/);
  assert.match(text(guide), /23,45/);
  assert.match(text(guide), /100,00/);
  const card = elements(container, el => el.localName === "section" && text(el).includes("Observações da cobrança"))[0];
  assert.ok(card);
  assert.match(text(card), /Pessoa A.*Alerta.*Primeira observação.*Pessoa B.*Segunda observação/s);
  assert.deepEqual(elements(card, el => el.localName === "time").map(el => el.getAttribute("dateTime")), comments.map(comment => comment.createdAt));
});

async function followLink(link: MiniDomElement) {
  const onClick = propsOf(link).onClick as (event: unknown) => void;
  await act(() => onClick({ button: 0, currentTarget: link, target: link, preventDefault() {} }));
}

test("T-F3-01 · a guia abre o destino fiscal com apenas o processo do dossiê", async t => {
  const page = await openGuide(t);
  assert.equal(page.links.length, 1);
  await followLink(page.links[0]!);
  assert.equal(page.address(), destination);
  assert.equal(page.links[0]!.getAttribute("href"), destination);
  assert.ok(page.requests.length);
  assert.deepEqual(page.requests.at(-1)?.searchParams.getAll("processId"), [processId]);
});

test("T-F3-02 · sem leitura fiscal, a guia mantém o lançamento e oculta o atalho", async t => {
  const { guide, links } = await openGuide(t, "C", [...guidePermissions, "charging:create"]);
  assert.match(text(guide), /Lançar encargo/);
  assert.equal(links.length, 0);
  assert.doesNotMatch(text(guide), /Documentos fiscais do processo/);
});

test("T-F3-03 · processo indisponível em 404 não produz atalho nem expõe o identificador", async t => {
  const path = `/impound-processes/${unavailableId}`;
  const { container, missing, requests } = await mount(t, `/patios/processos/${unavailableId}`);
  assert.ok(missing.has(path));
  assert.match(text(container), /Processo não encontrado/);
  assert.equal(elements(container, el => el.getAttribute("href")?.includes(unavailableId) === true).length, 0);
  assert.ok(!text(container).includes(unavailableId));
  assert.equal(requests.length, 0);
});

test("T-F3-04 · o desenho único abre o destino a partir da guia", async t => {
  for (const appearance of ["C"]) {
    await t.test(appearance, async sub => {
      const page = await openGuide(sub, appearance, [...permissions, "charging:create"]);
      assert.match(text(page.guide), /Lançar encargo/);
      assert.equal(page.links.length, 1);
      await followLink(page.links[0]!);
      assert.equal(page.address(), destination);
    });
  }
});

test("T-F3-05 · link nativo com nome acessível e foco de teclado", async t => {
  const { links } = await openGuide(t);
  assert.equal(links.length, 1);
  const link = links[0]!;
  assert.equal(text(link), "Documentos fiscais do processo");
  assert.equal(link.getAttribute("tabindex"), null);
  assert.equal(link.getAttribute("aria-hidden"), null);
  link.focus();
  assert.equal(dom.doc.activeElement, link);
});

test("T-F3-06 · recarregar o endereço do link mantém a primeira página filtrada", async t => {
  let href = "";
  await t.test("obter o endereço na guia", async sub => {
    const { links } = await openGuide(sub);
    assert.equal(links.length, 1);
    href = links[0]!.getAttribute("href")!;
  });
  assert.equal(href, destination);
  const { requests } = await mount(t, href);
  assert.ok(requests.length);
  for (const url of requests) {
    assert.deepEqual(url.searchParams.getAll("processId"), [processId]);
    assert.equal(url.searchParams.get("page"), "1");
  }
});

test("T-M03-10-14 · URL fiscal direta sem a chave de tela não consulta documentos", async t => {
  const { container, requests } = await mount(t, destination, "A", [...guidePermissions, "fiscal_documents:read"]);
  assert.match(text(container), /Acesso não autorizado/);
  assert.deepEqual(requests, []);
});

test("com a leitura fiscal e sem a tela, a guia oculta o destino fiscal", async t => {
  const { guide, links } = await openGuide(t, "C", [...guidePermissions, "charging:create", "fiscal_documents:read"]);
  assert.match(text(guide), /Lançar encargo/);
  assert.equal(links.length, 0);
  assert.doesNotMatch(text(guide), /Documentos fiscais do processo/);
});

test("T-M03-10-04-PROJECAO · trocar de processo descarta a data de simulação", async t => {
  const { container, go, statements } = await openGuide(t, "C", [...permissions, "charging:project"]);
  const input = () => elements(container, el => el.getAttribute("id") === "m03-guia-retirar-em")[0]!;
  const openFilter = async () => {
    const guide = elements(container, el => hasClass(el, "m03-guia-debitos"))[0]!;
    const button = elements(guide, el => el.localName === "button" && text(el).trim() === "Filtrar")[0]!;
    await act(async () => button.click());
  };
  await openFilter();
  const asOf = "2099-01-02";
  const change = propsOf(input()).onChange as (event: { currentTarget: { value: string } }) => void;
  await act(() => change({ currentTarget: { value: asOf } }));
  assert.equal(statements.at(-1)?.searchParams.get("asOf"), asOf);

  const nextPath = `/impound-processes/${nextProcessId}/charges/statement`;
  await go(`/patios/processos/${nextProcessId}`);
  await openReleaseSection(container, "C");
  await openFilter();
  const nextReads = statements.filter(url => url.pathname.endsWith(nextPath));
  assert.ok(nextReads.length);
  assert.ok(nextReads.every(url => !url.searchParams.has("asOf")), nextReads.map(url => url.search).join(", "));
  assert.equal(propsOf(input()).value, "");

  await go(dossier);
  await openReleaseSection(container, "C");
  assert.ok(statements.at(-1)?.pathname.endsWith(statementPath));
  assert.equal(statements.at(-1)?.searchParams.get("asOf"), null);
});
