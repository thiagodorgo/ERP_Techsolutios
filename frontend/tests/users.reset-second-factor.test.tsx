import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRAVE-M11-2FA-RESET · T-10/T-11 do plano: a ação "Redefinir 2º fator" no diálogo "Editar usuário"
// e a interpretação dos erros. Segue o harness do `bapporg2s_users_tela.test.tsx` (mini-DOM do
// repositório; o `fetch` é o único dublê, cada chamada registrada com método, caminho e corpo cru).
// Diferença de fundo para o reset de senha: aqui NÃO existe segredo a revelar — o painel de sucesso
// carrega só contagens, e o autenticador novo é cadastrado pela própria pessoa no próximo acesso.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { UserFormModal } = await import("../src/modules/users/components/UserFormModal");
const { ResetSecondFactorFlow } = await import("../src/modules/users/components/ResetSecondFactorFlow");
const adapter = await import("../src/modules/users/users.adapter");
const { ApiError } = await import("../src/services/api/client");

type User = import("../src/modules/users/users.types").User;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ---- o servidor de mentira ------------------------------------------------------------------------------------------
type Call = { readonly method: string; readonly url: string; readonly rawBody: string | undefined };
type Reply = { readonly status?: number; readonly body?: unknown; readonly reason?: string; readonly message?: string; readonly hold?: Promise<void> };
type Route = (call: Call) => Reply | undefined;
let calls: Call[] = [];
let routes: Route[] = [];
// Mensagem do servidor que NENHUMA tela pode ecoar (o texto cru poderia citar o outro pátio).
const SERVER_LEAK = "Patio Norte Guinchos (tenant 7f3a)";

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", url: String(input), rawBody: init?.body === undefined ? undefined : String(init.body) };
  calls.push(call);
  for (const route of routes) {
    const reply = route(call);
    if (reply) {
      if (reply.hold) await reply.hold;
      const status = reply.status ?? 200;
      const body = status >= 400 ? { error: { code: "ERRO", reason: reply.reason ?? "erro", message: reply.message ?? SERVER_LEAK } } : reply.body;
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }
  }
  return new Response(JSON.stringify({ error: { code: "SEM_ROTA", reason: "sem_rota", message: call.url } }), { status: 599, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

function serve(...list: Route[]) {
  calls = [];
  routes = list;
}
const on = (method: string, pathPart: string, reply: Reply): Route => (call) => (call.method === method && call.url.includes(pathPart) ? reply : undefined);
const writes = () => calls.filter((call) => call.method !== "GET");

// ---- montagem ---------------------------------------------------------------------------------------------------------
const CONTEXT = { token: "tok-z", tenantId: "ten-z", permissions: ["users.read", "users.manage"] };
const TECH: User = { id: "22222222-2222-4222-8222-222222222222", name: "Carlos Guincheiro", email: "carlos@grupo.example", roles: ["field_technician"], branchIds: [], status: "active", createdAt: "2026-11-01T12:00:00.000Z" };
const ROTAS = "/reset-second-factor";
const OK = { data: { user_id: TECH.id, revoked_enrollments: 1, revoked_sessions: 3, affected_patios: 2 } };

type Mounted = { readonly container: MiniDomElement; readonly rerender: (element: unknown) => Promise<void>; readonly unmount: () => Promise<void> };

async function mount(element: unknown): Promise<Mounted> {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(element as Parameters<typeof root.render>[0]);
  });
  await settle();
  return {
    container,
    rerender: async (next) => {
      await act(async () => {
        root.render(next as Parameters<typeof root.render>[0]);
      });
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button");
function button(root: MiniDomElement, label: RegExp): MiniDomElement {
  const byText = buttons(root).filter((el) => label.test(text(el)));
  const found = byText.length > 0 ? byText : buttons(root).filter((el) => label.test(el.getAttribute("aria-label") ?? ""));
  assert.equal(found.length, 1, `exatamente 1 botão ${label} (achei ${found.length}): ${text(root)}`);
  return found[0];
}
const hasButton = (root: MiniDomElement, label: RegExp) => buttons(root).some((el) => label.test(text(el)));

async function click(el: MiniDomElement) {
  const handler = propsOf(el).onClick;
  if (typeof handler === "function") await act(async () => (handler as () => void)());
  await settle();
}

const flow = (onClose: () => void = () => {}) => React.createElement(ResetSecondFactorFlow, { user: TECH, context: CONTEXT, onClose });

// =====================================================================================================================
// T-10 — o fluxo: confirmar → done com contagens, erro em Alert, duplo clique, pedido velho e o gatilho
// =====================================================================================================================
test("T-10 frontend ResetSecondFactorFlow: confirmar->done com contagens, erro em Alert, duplo clique guardado, dismiss cancela resposta velha, gatilho so em edicao", async () => {
  // (a) confirmar → done com as contagens da resposta, sem segredo nenhum
  serve(on("POST", ROTAS, { body: OK }));
  const view = await mount(flow());
  assert.match(text(view.container), /Redefinir o 2º fator de Carlos Guincheiro\?/, "T-10-confirmação: nomeia o alvo");
  assert.match(text(view.container), /O autenticador e os códigos de recuperação atuais deixam de valer/, "T-10-confirmação: diz o que perde a validade");
  assert.match(text(view.container), /as sessões abertas são encerradas/, "T-10-confirmação: avisa que as sessões caem");
  assert.match(text(view.container), /cadastra o autenticador de novo no próximo acesso/, "T-10-confirmação: diz como a pessoa volta a entrar");
  assert.doesNotMatch(text(view.container), /com os códigos de recuperação novos/, "D01: redefinição não promete códigos na ativação");
  assert.equal(writes().length, 0, "T-10: abrir o fluxo ainda não redefine");

  await click(button(view.container, /^Redefinir 2º fator$/));
  assert.equal(writes().length, 1, "T-10-um-pedido");
  assert.equal(writes()[0].method, "POST", "T-10-método");
  assert.match(writes()[0].url, /\/auth\/users\/22222222-2222-4222-8222-222222222222\/reset-second-factor$/, "T-10-rota: o id do alvo vai no caminho");
  assert.equal(writes()[0].rawBody, undefined, "T-10-corpo-vazio: a rota recusa corpo não vazio");

  const shown = text(view.container);
  assert.doesNotMatch(shown, /com os códigos de recuperação novos/, "D01: sucesso não promete códigos na ativação");
  assert.match(shown, /2º fator redefinido/, "T-10-done: o painel de sucesso");
  assert.deepEqual(
    elements(view.container, (el) => el.localName === "strong").map((el) => text(el)),
    ["Carlos Guincheiro", "1", "3", "2"],
    "T-10-done: as contagens da resposta, na ordem (autenticadores, sessões, pátios)",
  );
  assert.match(shown, /Autenticadores revogados/, "T-10-done: rótulo em linguagem de negócio");
  assert.match(shown, /Sessões encerradas/, "T-10-done: rótulo em linguagem de negócio");
  assert.match(shown, /Pátios atingidos/, "T-10-done: rótulo em linguagem de negócio");
  assert.doesNotMatch(shown, new RegExp(SERVER_LEAK), "T-10-done: a mensagem crua do servidor nunca é ecoada");
  assert.doesNotMatch(shown, new RegExp(TECH.id), "T-10-done: nenhum id aparece no painel");
  assert.doesNotMatch(shown, /revoked_enrollments|revoked_sessions|affected_patios|user_id|secret|totp/i, "T-10-done: nenhum termo técnico");
  assert.equal(hasButton(view.container, /^Fechar$/), true, "T-10-done: dá para fechar");
  await view.unmount();

  // (a2) o adapter: falha fechada sem `user_id`, contagem inválida vira 0, pátios no mínimo 1
  assert.deepEqual(adapter.adaptSecondFactorResetResponse(OK), { userId: TECH.id, revokedEnrollments: 1, revokedSessions: 3, affectedPatios: 2 }, "T-10-adapter");
  assert.equal(adapter.adaptSecondFactorResetResponse({ data: { revoked_enrollments: 1, revoked_sessions: 3, affected_patios: 2 } }), null, "T-10-adapter: sem user_id → null (o service lança)");
  assert.deepEqual(adapter.adaptSecondFactorResetResponse({ data: { user_id: TECH.id } }), { userId: TECH.id, revokedEnrollments: 0, revokedSessions: 0, affectedPatios: 1 }, "T-10-adapter: contagem ausente vira 0 e pátios no mínimo 1");
  assert.deepEqual(adapter.adaptSecondFactorResetResponse({ data: { user_id: TECH.id, revoked_enrollments: -1, revoked_sessions: 1.5, affected_patios: 0 } }), { userId: TECH.id, revokedEnrollments: 0, revokedSessions: 0, affectedPatios: 1 }, "T-10-adapter: contagem negativa ou fracionária não passa");

  // (b) erro em Alert role="alert", frase fixa por motivo, sem termo técnico, e dá para tentar de novo
  const cases: [Reply, RegExp][] = [
    [{ status: 409, reason: "identity_linked_elsewhere" }, /^O 2º fator de uma conta ligada a outra organização não pode ser redefinido aqui\.$/],
    [{ status: 409, reason: "user_inactive" }, /^Este usuário está inativo neste pátio\. Reative o acesso antes de redefinir o 2º fator\.$/],
    [{ status: 409, reason: "cannot_reset_self" }, /^Para redefinir o seu próprio 2º fator, peça a outro administrador\.$/],
    [{ status: 403, reason: "target_not_manageable" }, /^O 2º fator deste usuário não pode ser redefinido por este pátio\.$/],
    [{ status: 404, reason: "user_not_found" }, /^Usuário não encontrado\. Atualize a lista e tente novamente\.$/],
    [{ status: 403, reason: "forbidden" }, /^Você não tem permissão para redefinir o 2º fator neste pátio\.$/],
    [{ status: 503, reason: "reset_unavailable" }, /^Não foi possível redefinir o 2º fator agora\. Nada foi alterado\. Tente novamente\.$/],
    [{ status: 200, body: { data: { revoked_enrollments: 1 } } }, /^Não foi possível redefinir o 2º fator agora\. Nada foi alterado\. Tente novamente\.$/],
  ];
  for (const [reply, phrase] of cases) {
    serve(on("POST", ROTAS, reply));
    const error = await mount(flow());
    await click(button(error.container, /^Redefinir 2º fator$/));
    const alert = elements(error.container, (el) => el.getAttribute("role") === "alert")[0];
    assert.ok(alert, `T-10-erro ${reply.reason ?? "resposta sem user_id"}: o Alert existe`);
    assert.match(text(elements(alert, (el) => el.localName === "p")[0]), phrase, `T-10-erro ${reply.reason ?? "resposta sem user_id"}`);
    assert.doesNotMatch(text(error.container), /Patio Norte|tenant 7f3a|identity_|_inactive|cannot_reset|target_not|user_not_found|reset_unavailable|second_factor/, `T-10-erro sem termo técnico nem outra organização (${reply.reason ?? "sem user_id"})`);
    assert.doesNotMatch(text(error.container), /2º fator redefinido/, `T-10-erro não mostra o painel de sucesso (${reply.reason ?? "sem user_id"})`);
    assert.equal(hasButton(error.container, /^Redefinir 2º fator$/), true, "T-10-erro: dá para tentar de novo");
    await error.unmount();
  }

  // (c) duplo clique guardado + (d) a resposta que chega depois do dismiss não reabre o painel
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  serve(on("POST", ROTAS, { body: OK, hold }));
  const slow = await mount(flow());
  const go = button(slow.container, /^Redefinir 2º fator$/);
  await act(async () => {
    (propsOf(go).onClick as () => void)();
    (propsOf(go).onClick as () => void)();
  });
  await settle();
  assert.equal(hasButton(slow.container, /Redefinindo…/), true, "T-10-carregando");
  assert.equal(propsOf(button(slow.container, /Redefinindo…/)).disabled, true, "T-10-carregando: o botão fica desabilitado");
  assert.equal(writes().length, 1, "T-10-duplo-clique: um pedido só");
  await click(button(slow.container, /^Fechar$/)); // o X do modal fecha mesmo com o pedido em voo
  release();
  await settle();
  assert.doesNotMatch(text(slow.container), /2º fator redefinido|Sessões encerradas/, "T-10-pedido-velho: a resposta tardia não reabre o painel de sucesso");
  await slow.unmount();

  // (e) o gatilho: só no modo de edição, ao lado do "Redefinir senha", e abre o fluxo no lugar do formulário
  serve();
  const create = await mount(React.createElement(UserFormModal, { user: null, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.equal(hasButton(create.container, /Redefinir 2º fator/), false, "T-10-criação: sem o botão do 2º fator");
  assert.equal(hasButton(create.container, /Redefinir senha/), false, "T-10-criação: sem o botão de senha tampouco");
  await create.unmount();

  // B-USUARIOS-POR-PATIO F2 — a criação já carrega as listas do "Onde a pessoa trabalha" ao abrir; zera o contador
  // para medir SÓ a edição (que continua preguiçosa: mostrar o botão não acorda o servidor).
  serve();
  const edit = await mount(React.createElement(UserFormModal, { user: TECH, context: CONTEXT, onClose: () => assert.fail("o formulário não fecha"), onSaved: () => assert.fail("não salvou") }));
  const trigger = button(edit.container, /^Redefinir 2º fator$/);
  assert.equal(trigger.getAttribute("aria-label"), "Redefinir o 2º fator de Carlos Guincheiro", "T-10-rótulo acessível");
  const css = readFileSync(new URL("../src/styles/ondas-web.css", import.meta.url), "utf8");
  assert.equal(hasClass(trigger, "ondas-usuario-reset"), true, "T-10: classe do alvo de toque");
  assert.match(css, /\.ondas-usuario-reset\s*\{[^}]*min-height:\s*38px/, "T-10-alvo de 38 px (D-DONO-2111-BOTAO-38)");
  assert.equal(hasClass(trigger, "ondas-usuario-reset--afastado"), true, "T-10: classe da separação do rodapé");
  assert.match(css, /\.ondas-usuario-reset--afastado\s*\{[^}]*margin-right:\s*auto/, "T-10-rodapé: o grupo da esquerda fecha neste botão");
  assert.equal(hasClass(trigger, "ui-button--secondary"), true, "T-10-variante: a mesma do Redefinir senha (ui-button--secondary)");
  assert.equal(hasClass(button(edit.container, /^Redefinir senha$/), "ui-button--secondary"), true, "T-10-paridade: os dois gatilhos têm a mesma variante");
  assert.equal(hasButton(edit.container, /^Redefinir senha$/), true, "T-10-edição: os dois botões convivem no rodapé");
  assert.equal(calls.length, 0, "T-10: mostrar o botão não chama o servidor");
  await click(trigger);
  assert.match(text(edit.container), /Redefinir o 2º fator de Carlos Guincheiro\?/, "T-10-abre: o clique abre a confirmação no lugar do formulário");
  assert.equal(writes().length, 0, "T-10: abrir o fluxo ainda não redefine");
  await edit.unmount();
});

// =====================================================================================================================
// T-11 — a interpretação dos erros: os reasons da lista fechada, o 404, o 403 e a genérica
// =====================================================================================================================
test("T-11 frontend interpretSecondFactorResetError: mapeia os reasons, 404, 403 e generica", () => {
  const cases: [number | undefined, string | undefined, string][] = [
    [409, "identity_linked_elsewhere", "O 2º fator de uma conta ligada a outra organização não pode ser redefinido aqui."],
    [409, "user_inactive", "Este usuário está inativo neste pátio. Reative o acesso antes de redefinir o 2º fator."],
    [409, "cannot_reset_self", "Para redefinir o seu próprio 2º fator, peça a outro administrador."],
    [403, "target_not_manageable", "O 2º fator deste usuário não pode ser redefinido por este pátio."],
    [404, "user_not_found", "Usuário não encontrado. Atualize a lista e tente novamente."],
    [404, undefined, "Usuário não encontrado. Atualize a lista e tente novamente."],
    [403, "forbidden", "Você não tem permissão para redefinir o 2º fator neste pátio."],
    [401, "jwt_required", "Não foi possível redefinir o 2º fator agora. Nada foi alterado. Tente novamente."],
    [503, "reset_unavailable", "Não foi possível redefinir o 2º fator agora. Nada foi alterado. Tente novamente."],
    [500, undefined, "Não foi possível redefinir o 2º fator agora. Nada foi alterado. Tente novamente."],
    [undefined, undefined, "Não foi possível redefinir o 2º fator agora. Nada foi alterado. Tente novamente."],
  ];
  for (const [status, reason, phrase] of cases) {
    const error = status === undefined ? new Error("rede") : new ApiError(status, SERVER_LEAK, "ERRO", reason);
    assert.equal(adapter.interpretSecondFactorResetError(error), phrase, `T-11 ${status ?? "sem status"} ${reason ?? "sem reason"}`);
  }

  // O reason aninhado ({error:{reason}}) também é lido — o mesmo caminho do reset de senha.
  assert.equal(adapter.interpretSecondFactorResetError({ error: { reason: "user_inactive" } }), "Este usuário está inativo neste pátio. Reative o acesso antes de redefinir o 2º fator.", "T-11-reason aninhado");
  assert.equal(adapter.interpretSecondFactorResetError(undefined), "Não foi possível redefinir o 2º fator agora. Nada foi alterado. Tente novamente.", "T-11-erro nulo");

  // Nenhuma frase ecoa o servidor, cita a outra organização ou expõe termo técnico.
  for (const [status, reason, phrase] of cases) {
    assert.doesNotMatch(phrase, /Patio Norte|tenant 7f3a|identity_linked_elsewhere|user_inactive|cannot_reset_self|target_not_manageable|user_not_found|reset_unavailable/, `T-11-sem eco (${status ?? "-"} ${reason ?? "-"})`);
    assert.equal(phrase.endsWith("."), true, `T-11-frase completa (${status ?? "-"} ${reason ?? "-"})`);
  }

  // A lista fechada do backend tem 6 reasons; os 5 com frase própria estão no mapa (o 6º, `reset_unavailable`,
  // cai na genérica de propósito — como no reset de senha).
  assert.deepEqual(Object.keys(adapter.SECOND_FACTOR_RESET_REASON_MESSAGE).sort(), ["cannot_reset_self", "identity_linked_elsewhere", "target_not_manageable", "user_inactive", "user_not_found"], "T-11-o mapa tem exatamente os 5 reasons com frase própria");
});
