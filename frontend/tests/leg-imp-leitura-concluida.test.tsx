// B-LEG-IMPRESSOS-CONF — o papel só sai com a leitura concluída da organização e da filial atuais, e só afirma vazio
// quando o servidor respondeu vazio (dossiê, ordem de manutenção, dano e liquidação). Componentes, hooks e cliente HTTP
// reais; só o `fetch` e o `window.print` são dublados. Dados fictícios (repositório público).

process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";

import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { ReactNode } from "react";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

const dom = installMiniDom();
let printCalls = 0;
// O dossiê liga uma classe no <body> só durante a impressão; o DOM mínimo não tem classList.
Object.assign(dom.doc.body, { classList: { add() {}, remove() {} } });
Object.assign(dom.win, { print: () => { printCalls += 1; } });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { VehicleDossieModal } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { MaintenanceFormModal } = await import("../src/modules/fleet/maintenance/components/MaintenanceFormModal");
const { DamageFormModal } = await import("../src/modules/fleet/damages/components/DamageFormModal");
const { LiquidacaoPanel } = await import("../src/modules/patios/settlement/components/LiquidacaoPanel");

const act = (React as unknown as { act: (callback: () => Promise<void>) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/impressos/${name}.json`, import.meta.url), "utf8")).caso;
const DOSSIE = fixture("dossie");
const MANUTENCAO = fixture("maintenance");
const DANO = fixture("damage");
const LEILAO = fixture("auction");

type Reply = { readonly status: number; readonly body: unknown } | "pendente";
const ok = (body: unknown): Reply => ({ status: 200, body });
const FALHA: Reply = { status: 500, body: {} };
const RECUSA: Reply = { status: 403, body: { error: { code: "FORBIDDEN", reason: "permission_required" } } };
const VAZIO = ok({ data: null, items: [] });

let answer: (path: string) => Reply = () => VAZIO;
globalThis.fetch = ((input: unknown, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return Promise.resolve(menuResponse);
  const reply = answer(String(input).replace(/^.*\/api\/v1/, "").replace(/\?.*$/, ""));
  if (reply === "pendente") return new Promise(() => {});
  return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } }));
}) as typeof fetch;

const settle = () => act(async () => { for (let i = 0; i < 15; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

async function naTela(permissions: readonly string[], node: ReactNode, confere: (corpo: MiniDomElement) => Promise<void>) {
  dom.storage.clear();
  printCalls = 0;
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-exemplo" }, user: { ...mockSession.user, roles: ["tenant_admin"], permissions: [...permissions] } } as typeof mockSession);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-exemplo", tenantName: "Organização Exemplo", tenantStatus: "active", branchId: "filial-1", branchName: "Matriz",
    role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(
      <MemoryRouter><AuthProvider><TenantProvider><PermissionProvider>{node}</PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>,
    ));
    await settle();
    await confere(dom.doc.body as unknown as MiniDomElement);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

const botao = (corpo: MiniDomElement, nome: string) => {
  const achado = elements(corpo, (el) => el.localName === "button" && (el.getAttribute("aria-label") === nome || text(el).trim() === nome))[0];
  assert.ok(achado, `botão "${nome}" em: ${text(corpo).slice(0, 400)}`);
  return achado;
};
const travado = (el: MiniDomElement) => Boolean(propsOf(el).disabled);
const clicar = async (corpo: MiniDomElement, nome: string) => {
  const el = botao(corpo, nome);
  assert.equal(travado(el), false, `"${nome}" responde ao clique`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
};
const aviso = (corpo: MiniDomElement) =>
  elements(corpo, (el) => el.hasAttribute("data-impressao-travada")).map((el) => text(el)).join(" ");
const folha = (corpo: MiniDomElement, classe: string) => elements(corpo, (el) => hasClass(el, classe)).map((el) => text(el)).join(" ");

// ================================================= Dossiê (F3) =================================================

const PROCESSO = DOSSIE.process.id as string;
const LEITURAS = ["impound:read", "charging:read", "screen:impound_charges"];
const IMPRIMIR_DOSSIE = "Imprimir ou salvar o dossiê";
const dossie = <VehicleDossieModal processId={PROCESSO} onClose={() => {}} />;
const guia = { ...DOSSIE.statement, processId: PROCESSO, lines: DOSSIE.statement.lines.map((line: object) => ({ ...line, quantity: "1.00" })) };

const servidorDoDossie = (troca: Record<string, Reply>) => (path: string): Reply => {
  for (const [fim, reply] of Object.entries(troca)) if (path.endsWith(fim)) return reply;
  if (path === `/impound-processes/${PROCESSO}`) return ok({ data: { ...DOSSIE.process, yardId: null } });
  if (path.endsWith("/charges/statement")) return ok({ data: guia });
  if (path.endsWith("/inspection") || path.endsWith("/issuing-letterhead")) return { status: 404, body: {} };
  return VAZIO;
};

test("dossiê: a guia que não pôde ser lida trava a impressão com o motivo, e Tentar de novo libera", async () => {
  answer = servidorDoDossie({ "/charges/statement": FALHA });
  await naTela(LEITURAS, dossie, async (corpo) => {
    assert.equal(travado(botao(corpo, IMPRIMIR_DOSSIE)), true, "sem a guia, o dossiê não sai");
    assert.match(aviso(corpo), /guia de débitos/);
    answer = servidorDoDossie({});
    await clicar(corpo, "Tentar de novo");
    assert.equal(aviso(corpo), "");
    await clicar(corpo, IMPRIMIR_DOSSIE);
    assert.equal(printCalls, 1);
    assert.doesNotMatch(folha(corpo, "dossie-print__doc"), /Nenhum encargo registrado/);
  });
});

test("dossiê: enquanto a guia carrega, a impressão espera e diz o que falta", async () => {
  answer = servidorDoDossie({ "/charges/statement": "pendente" });
  await naTela(LEITURAS, dossie, async (corpo) => {
    assert.equal(travado(botao(corpo, IMPRIMIR_DOSSIE)), true);
    assert.match(aviso(corpo), /guia de débitos/);
  });
});

test("dossiê: linha do tempo, integridade e histórico que falharam também travam", async () => {
  for (const [fim, nome] of [["/events", /linha do tempo/], ["/verify", /integridade/], ["/custody-history", /histórico de custódias/]] as const) {
    answer = servidorDoDossie({ [fim]: FALHA });
    await naTela(LEITURAS, dossie, async (corpo) => {
      assert.equal(travado(botao(corpo, IMPRIMIR_DOSSIE)), true, fim);
      assert.match(aviso(corpo), nome);
    });
  }
});

test("dossiê: quem não pode ver os encargos imprime sem a seção de débitos, nunca 'Nenhum encargo registrado'", async () => {
  for (const [permissoes, resposta] of [[["impound:read"], VAZIO], [LEITURAS, RECUSA]] as const) {
    answer = servidorDoDossie({ "/charges/statement": resposta });
    await naTela(permissoes, dossie, async (corpo) => {
      assert.equal(travado(botao(corpo, IMPRIMIR_DOSSIE)), false, `a falta de acesso não é falha de leitura: ${aviso(corpo)}`);
      const papel = folha(corpo, "dossie-print__doc");
      assert.match(papel, /Identificação e origem/);
      assert.doesNotMatch(papel, /guia de débitos/i, "B-LEG-M03-10 CA-05: sem acesso, a seção fica fora do papel");
      assert.doesNotMatch(papel, /Nenhum encargo registrado/);
    });
  }
});

// ========================================= Ordem de manutenção (F6) =========================================

const IMPRIMIR_MANUTENCAO = "Imprimir manutenção";
const ORDEM = `/maintenance-orders/${MANUTENCAO.order.id}`;
const detalhe = ok({ data: { ...MANUTENCAO.order, items: MANUTENCAO.items, totals: MANUTENCAO.totals } });
const CONTEXTO = { tenantId: "org-exemplo", branchId: "filial-1" };
const manutencao = <MaintenanceFormModal order={MANUTENCAO.order} vehicles={[]} context={CONTEXTO} onClose={() => {}} onSaved={() => {}} />;

test("manutenção: sem o detalhe da ordem não há papel; Tentar de novo traz os itens e o total", async () => {
  answer = (path) => (path === ORDEM ? FALHA : VAZIO);
  await naTela(["maintenance_orders:read"], manutencao, async (corpo) => {
    assert.equal(travado(botao(corpo, IMPRIMIR_MANUTENCAO)), true);
    assert.match(aviso(corpo), /itens/);
    assert.doesNotMatch(text(corpo), /Nenhum item cadastrado/, "falha de leitura não é ordem sem itens");
    answer = (path) => (path === ORDEM ? detalhe : VAZIO);
    await clicar(corpo, "Tentar de novo");
    await clicar(corpo, IMPRIMIR_MANUTENCAO);
    const papel = folha(corpo, "mo-print-root");
    assert.ok(papel.includes(MANUTENCAO.items[0].description), "os itens saem");
    assert.match(papel, /Total Serviços/);
  });
});

test("manutenção: enquanto o detalhe carrega a impressão espera; vazio só quando o servidor respondeu vazio", async () => {
  answer = (path) => (path === ORDEM ? "pendente" : VAZIO);
  await naTela(["maintenance_orders:read"], manutencao, async (corpo) => {
    assert.equal(travado(botao(corpo, IMPRIMIR_MANUTENCAO)), true);
    assert.match(aviso(corpo), /itens/);
  });
  answer = (path) => (path === ORDEM ? ok({ data: { ...MANUTENCAO.order, items: [], totals: {} } }) : VAZIO);
  await naTela(["maintenance_orders:read"], manutencao, async (corpo) => {
    await clicar(corpo, IMPRIMIR_MANUTENCAO);
    assert.match(folha(corpo, "mo-print-root"), /Nenhum item cadastrado/);
  });
});

// ================================================== Dano (F8) ==================================================

const TERMO = "Incluir termo de ciência do profissional na impressão";
const PROFISSIONAL = "profissional-interno-1";
const semResponsavel = { ...DANO.damage, responsibleOperatorProfileId: null, disposition: "none", discountStatus: "no_driver", statementDebit: null };
const comDesconto = { ...DANO.damage, responsibleOperatorProfileId: PROFISSIONAL, discountStatus: "approved", statementDebit: { ...DANO.damage.statementDebit, firstDueDate: "2026-08-10", hasSettled: false } };
const tela = (damage: unknown, profiles: readonly unknown[] = [{ id: PROFISSIONAL, fullName: DANO.responsibleName }], detailRead = true) => (
  <DamageFormModal damage={damage as never} vehicles={[]} workOrders={[]} operatorProfiles={profiles as never} detailRead={detailRead} context={CONTEXTO} onClose={() => {}} onSaved={() => {}} />
);
const abreDano = (corpo: MiniDomElement) => clicar(corpo, "Imprimir dano da viatura —");
const temTermo = (corpo: MiniDomElement) => elements(corpo, (el) => el.getAttribute("aria-label") === TERMO).length > 0;

test("dano: o termo de ciência só existe com profissional e desconto lançado", async () => {
  answer = () => VAZIO;
  const aguardando = { ...comDesconto, discountStatus: "pending", statementDebit: null };
  for (const [nome, damage, termo] of [["sem responsável", semResponsavel, false], ["desconto ainda não lançado", aguardando, false], ["desconto lançado", comDesconto, true]] as const) {
    await naTela(["damages:read"], tela(damage), async (corpo) => {
      await abreDano(corpo);
      assert.equal(temTermo(corpo), termo, nome);
      if (!termo) assert.doesNotMatch(folha(corpo, "damage-print-root"), /desconto lançado|Declaro estar ciente/, nome);
    });
  }
});

test("dano: detalhe ou nome do responsável não lidos travam o papel; nunca 'empresa absorve'", async () => {
  const detalheDoDano = `/damages/${DANO.damage.id}`;
  const daLista = { ...comDesconto, statementDebit: null };
  answer = () => FALHA;
  for (const node of [tela(daLista, undefined, false), tela(comDesconto, [])]) {
    answer = () => FALHA;
    await naTela(["damages:read"], node, async (corpo) => {
      await abreDano(corpo);
      assert.equal(travado(botao(corpo, "Imprimir")), true);
      assert.notEqual(aviso(corpo), "");
      assert.equal(folha(corpo, "damage-print-root"), "", "nem o atalho do navegador imprime a folha");
      answer = (path) =>
        path === detalheDoDano ? ok({ data: comDesconto }) : path.startsWith("/operator-profiles/") ? ok({ data: { id: PROFISSIONAL, userId: "usuario-interno-1", fullName: DANO.responsibleName } }) : VAZIO;
      await clicar(corpo, "Tentar de novo");
      const papel = folha(corpo, "damage-print-root");
      assert.ok(papel.includes(DANO.responsibleName), papel);
      assert.match(papel, /Desconto do profissional/);
    });
  }
});

// ================================================ Liquidação (F4) ================================================

test("liquidação: sem a venda lida, o comprovante não sai com arrematante e nota em branco", async () => {
  const processo = { ...LEILAO.process, status: "AUCTION_CLOSED" };
  const venda = { ...LEILAO.certame, id: "venda-1", processId: processo.id, outcome: "SOLD" };
  const liquidacao = ok({ data: { settlement: LEILAO.settlement, allocations: LEILAO.allocations } });
  const servidor = (leilao: Reply) => (path: string): Reply => (path.endsWith("/auction/settlement") ? liquidacao : path.endsWith("/auction") ? leilao : VAZIO);
  answer = servidor(FALHA);
  await naTela(["impound:read"], <LiquidacaoPanel process={processo as never} context={CONTEXTO} onDone={() => {}} />, async (corpo) => {
    await clicar(corpo, "Abrir comprovante de liquidação");
    assert.equal(travado(botao(corpo, "Imprimir ou salvar em PDF")), true);
    assert.match(aviso(corpo), /venda/);
    assert.doesNotMatch(folha(corpo, "comprovante-leilao-print"), /Nota do leilão/);
    answer = servidor(ok({ status: "AUCTION_CLOSED", attempts: [venda], edicts: [] }));
    await clicar(corpo, "Tentar de novo");
    assert.equal(travado(botao(corpo, "Imprimir ou salvar em PDF")), false);
    assert.ok(folha(corpo, "comprovante-leilao-print").includes(LEILAO.certame.winnerRef));
  });
});
