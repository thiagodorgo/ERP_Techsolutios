import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import ts from "typescript";

// B-CRED-AUTORIDADE-LINK, T-15 (CA-09) — a página "Criar senha" do portal RODANDO: as fontes do portal compiladas e
// executadas num navegador mínimo, que anota a ordem em que a tela mexe no endereço, na rede, no armazenamento e no console.
// Código do link e senhas sintéticos.

const TOKEN = "codigo-sintetico-do-link";
const SENHA = "senha-sintetica-1";

class No {
  [key: string]: unknown;
  filhos: (No | string)[] = [];
  ouvintes: Record<string, (event: unknown) => void> = {};
  attrs: Record<string, string> = {};
  value = "";
  disabled = false;
  focado = false;
  constructor(readonly tag: string) {}
  append(...nodes: (No | string)[]) { this.filhos.push(...nodes); }
  prepend(...nodes: (No | string)[]) { this.filhos.unshift(...nodes); }
  replaceChildren(...nodes: (No | string)[]) { this.filhos = nodes; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  addEventListener(type: string, listener: (event: unknown) => void) { this.ouvintes[type] = listener; }
  focus() { this.focado = true; }
  set textContent(value: string) { this.filhos = [value]; }
  get textContent(): string { return this.filhos.map((filho) => (typeof filho === "string" ? filho : filho.textContent)).join(" "); }
  todos(): No[] { return this.filhos.flatMap((filho) => (typeof filho === "string" ? [] : [filho, ...filho.todos()])); }
}

const compilar = (arquivo: string) =>
  ts.transpileModule(readFileSync(new URL(`../portals/authority-portal/src/${arquivo}`, import.meta.url), "utf8").replaceAll("import.meta.url", '"http://portal.invalid/"'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
const API = compilar("api.ts");
const MAIN = compilar("main.ts");

type Resposta = { readonly status: number; readonly reason?: string } | "sem-rede";
type Chamada = { readonly url: string; readonly method: string; readonly body: string; readonly enderecoNaHora: string };

function abrir(hash: string, respostas: Resposta[] = [], online = true) {
  const app = new No("div");
  const passos: string[] = [];
  const chamadas: Chamada[] = [];
  const guardado: string[] = [];
  const escrito: string[] = [];
  const janela: Record<string, () => void> = {};
  const location = { hash, pathname: "/", search: "" };
  const armazenamento = { getItem: () => null, setItem: (chave: string, valor: string) => void guardado.push(`${chave}=${valor}`), removeItem: () => undefined };
  const anotar = (...partes: unknown[]) => void escrito.push(partes.map(String).join(" "));
  const context = vm.createContext({
    document: { querySelector: () => app, createElement: (tag: string) => new No(tag), createElementNS: (_ns: string, tag: string) => new No(tag), createTextNode: (text: string) => text, documentElement: new No("html") },
    location,
    history: {
      replaceState: (_state: unknown, _title: string, url: string) => {
        passos.push("endereço limpo");
        location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
      },
    },
    navigator: { onLine: online },
    localStorage: armazenamento,
    sessionStorage: armazenamento,
    console: { log: anotar, info: anotar, warn: anotar, error: anotar, debug: anotar },
    window: { addEventListener: (type: string, listener: () => void) => void (janela[type] = listener) },
    fetch: async (url: string, init: { method?: string; body?: string } = {}) => {
      passos.push("chamada");
      chamadas.push({ url, method: init.method ?? "GET", body: init.body ?? "", enderecoNaHora: location.hash });
      const resposta = respostas.shift() ?? { status: 500 };
      if (resposta === "sem-rede") throw new Error("sem rede");
      return { status: resposta.status, ok: resposta.status < 400, json: async () => ({ error: { reason: resposta.reason } }) };
    },
  });
  const carregar = (codigo: string, require: (nome: string) => unknown) => {
    const module = { exports: {} as Record<string, unknown> };
    (vm.runInContext(`(function (module, exports, require) {${codigo}\n})`, context) as (...args: unknown[]) => void)(module, module.exports, require);
    return module.exports;
  };
  const api = carregar(API, () => ({}));
  carregar(MAIN, (nome) => (nome === "./api.js" ? api : {}));

  const campo = (id: string) => app.todos().find((no) => no.id === id);
  return {
    app, passos, chamadas, guardado, escrito, location, janela, campo,
    texto: () => app.textContent,
    botao: () => app.todos().find((no) => no.tag === "button" && no.type === "submit")!,
    enviar: async (senha: string, repetida = senha) => {
      campo("new-password")!.value = senha;
      campo("repeat-password")!.value = repetida;
      app.todos().find((no) => no.tag === "form")!.ouvintes.submit!({ preventDefault() {} });
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("CRED-LINK-15 página Criar senha tira o token do endereço antes do fetch e não guarda o token", async (t) => {
  await t.test("cria a senha: endereço limpo antes da chamada, código só no corpo, volta ao acesso", async () => {
    const tela = abrir(`#criar-senha=${TOKEN}`, [{ status: 204 }]);
    assert.match(tela.texto(), /Criar senha.*Nova senha.*10 caracteres ou mais.*Repetir a senha/s);
    await tela.enviar(SENHA);
    assert.deepEqual(tela.passos, ["endereço limpo", "chamada"]);
    assert.deepEqual(tela.chamadas, [{ url: "/portal/v1/authority/access-link/redeem", method: "POST", body: JSON.stringify({ token: TOKEN, password: SENHA }), enderecoNaHora: "" }]);
    assert.match(tela.texto(), /Senha criada\. Entre com seu usuário\./);
    assert.ok(tela.campo("username"), "voltou ao acesso");
    for (const [onde, conteudo] of [["armazenamento", tela.guardado], ["console", tela.escrito], ["tela", [tela.texto()]]] as const) {
      assert.ok(!conteudo.join("\n").includes(TOKEN) && !conteudo.join("\n").includes(SENHA), `código ou senha em: ${onde}`);
    }
  });

  await t.test("senha curta, senhas diferentes e sem internet não saem da tela", async () => {
    const tela = abrir(`#criar-senha=${TOKEN}`);
    await tela.enviar("curta");
    assert.match(tela.texto(), /A senha precisa ter 10 caracteres ou mais\./);
    await tela.enviar(SENHA, `${SENHA}x`);
    assert.match(tela.texto(), /As duas senhas estão diferentes\./);
    assert.equal(tela.campo("repeat-password")!.focado, true);
    const fora = abrir(`#criar-senha=${TOKEN}`, [], false);
    await fora.enviar(SENHA);
    assert.match(fora.texto(), /Você está sem internet\./);
    assert.deepEqual([...tela.chamadas, ...fora.chamadas], []);
  });

  await t.test("queda de rede, limite e senha recusada deixam tentar de novo com o mesmo link; link vencido encerra", async () => {
    const tela = abrir(`#criar-senha=${TOKEN}`, ["sem-rede", { status: 429 }, { status: 400, reason: "invalid_password" }, { status: 400, reason: "invalid_or_expired_link" }]);
    for (const frase of [/Não foi possível criar a senha agora/, /Muitas tentativas em pouco tempo/, /ser diferente do seu usuário/]) {
      await tela.enviar(SENHA);
      assert.match(tela.texto(), frase);
      assert.equal(tela.botao().disabled, false);
    }
    await tela.enviar(SENHA);
    assert.match(tela.texto(), /Este link não vale mais.*Peça um novo ao pátio/s);
    assert.equal(tela.campo("new-password"), undefined);
    assert.equal(tela.chamadas.length, 4);
  });

  await t.test("sem link abre o acesso; link vazio não vale; link tocado com o portal aberto também abre a tela", () => {
    const tela = abrir("");
    assert.ok(tela.campo("username"));
    assert.deepEqual(tela.passos, []);
    tela.location.hash = `#criar-senha=${TOKEN}`;
    tela.janela.hashchange!();
    assert.ok(tela.campo("new-password"));
    assert.equal(tela.location.hash, "");
    assert.match(abrir("#criar-senha=").texto(), /Este link não vale mais/);
  });
});
