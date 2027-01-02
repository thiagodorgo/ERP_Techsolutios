import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// B-MARCA-LOGIN-SIDEBAR (fatia L) — o login da marca Pátio Sul, renderizado no servidor (molde: `smoke-flow.test.tsx`).
//   T-L1  a marca: "Pátio Sul", o slogan e a imagem com o texto alternativo "Pátio Sul Brasil"; "TechSolutions" não aparece;
//   T-L2  sem o botão do Google e sem "ou continue com";
//   T-L3  "E-mail" ligado a `login-email`, "Senha" ligado a `login-password`, os `autoComplete` de hoje e o botão "Entrar";
//   T-L5  modo demonstração: com VITE_USE_MOCKS=true, a faixa e os campos preenchidos; sem ele, sem faixa e campos vazios;
//   T-L14 o título do documento é "Pátio Sul";
//   T-L18 o logo de letras amarelas no painel escuro e o de letras pretas na Branca, um de cada vez.
// Alvo: docs/claude-code-handoff/screen-refs/login-patiosul.reference.html.

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "..");

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    setTimeout: globalThis.setTimeout.bind(globalThis),
  },
});

async function renderLogin(useMocks: boolean): Promise<string> {
  process.env.VITE_USE_MOCKS = useMocks ? "true" : "false";
  storage.clear();
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { LoginPage } = await import("../src/pages/LoginPage");
  return renderToString(
    <MemoryRouter initialEntries={["/login"]}>
      <AuthProvider>
        <LoginPage />
      </AuthProvider>
    </MemoryRouter>,
  );
}

/** O texto visível: sem marcação, com as entidades básicas resolvidas. */
function visible(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
}

/** As tags de abertura de um elemento, por nome. */
function tags(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map((match) => match[0]);
}

function attr(tag: string, name: string): string | null {
  return new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag)?.[1] ?? null;
}

test("T-L1 a marca: \"Pátio Sul\", o slogan e o logo com o texto alternativo \"Pátio Sul Brasil\"; sem \"TechSolutions\"", async () => {
  const html = await renderLogin(false);
  const text = visible(html);
  assert.match(text, /Pátio Sul/, "o nome do sistema");
  assert.doesNotMatch(text, /Pátio Sul ERP/, "sem o segundo nome");
  assert.match(text, /Gestão de pátio, guincho e leilão em um só sistema\./, "o slogan");
  assert.match(text, /© Pátio Sul\b(?! ERP)/, "o rodapé do cartão");
  const logos = tags(html, "img");
  assert.equal(logos.length, 2, "as duas versões do logo; a folha mostra uma (T-L18)");
  for (const logo of logos) assert.equal(attr(logo, "alt"), "Pátio Sul Brasil");
  assert.doesNotMatch(html, /TechSolutions/, "a marca antiga não aparece");
  assert.doesNotMatch(html, /Plataforma de operações de campo/, "o subtítulo antigo não aparece");
});

test("T-L2 sem o botão \"Entrar com Google\" e sem o divisor \"ou continue com\"", async () => {
  const text = visible(await renderLogin(false));
  assert.doesNotMatch(text, /Google/);
  assert.doesNotMatch(text, /ou continue com/);
});

test("T-L3 \"E-mail\" e \"Senha\" ligados aos campos, com os autoComplete de hoje, e o botão de envio \"Entrar\"", async () => {
  const html = await renderLogin(false);
  const emailLabel = tags(html, "label").find((tag) => attr(tag, "for") === "login-email");
  assert.ok(emailLabel, "o rótulo do e-mail aponta para login-email");
  assert.match(html, /<label[^>]*for="login-email"[^>]*>E-mail<\/label>/, "o rótulo diz \"E-mail\"");
  const email = tags(html, "input").find((tag) => attr(tag, "id") === "login-email");
  assert.ok(email, "o campo login-email existe");
  assert.equal(attr(email, "type"), "email");
  assert.equal(attr(email, "autocomplete"), "email");

  // A senha é o `PasswordInput` da biblioteca: o <label> envolve o rótulo "Senha" e o campo login-password.
  const passwordLabel = /<label[^>]*>(?:(?!<\/label>).)*<\/label>/gs;
  const wrapping = [...html.matchAll(passwordLabel)].map((match) => match[0]).find((block) => /id="login-password"/.test(block));
  assert.ok(wrapping, "um <label> envolve o campo login-password");
  assert.match(wrapping, /<span>Senha<\/span>/, "o rótulo do campo de senha é \"Senha\"");
  const password = tags(wrapping, "input")[0];
  assert.equal(attr(password, "type"), "password");
  assert.equal(attr(password, "autocomplete"), "current-password");
  assert.match(wrapping, /aria-label="Mostrar senha"/, "o olho da biblioteca está no campo");

  const submit = /<button[^>]*type="submit"[^>]*>(?:(?!<\/button>).)*<\/button>/s.exec(html)?.[0] ?? "";
  assert.equal(visible(submit).trim(), "Entrar", "o botão de envio diz \"Entrar\"");
});

test("T-L5 o modo demonstração: com VITE_USE_MOCKS=true, a faixa e os campos preenchidos; sem ele, sem faixa e com os campos vazios", async () => {
  const demo = await renderLogin(true);
  assert.match(visible(demo), /Ambiente de demonstração · dados fictícios\./, "a faixa aparece no modo demonstração");
  assert.match(demo, /data-faixa="demonstracao"/);
  assert.ok(attr(tags(demo, "input").find((tag) => attr(tag, "id") === "login-email") ?? "", "value"), "o e-mail de exemplo vem preenchido");
  assert.ok(attr(tags(demo, "input").find((tag) => attr(tag, "id") === "login-password") ?? "", "value"), "a senha de exemplo vem preenchida");

  const real = await renderLogin(false);
  assert.doesNotMatch(visible(real), /Ambiente de demonstração/, "fora do modo demonstração, sem a faixa");
  assert.doesNotMatch(real, /data-faixa="demonstracao"/);
  assert.equal(attr(tags(real, "input").find((tag) => attr(tag, "id") === "login-email") ?? "", "value"), "", "o e-mail vem vazio");
  assert.equal(attr(tags(real, "input").find((tag) => attr(tag, "id") === "login-password") ?? "", "value"), "", "a senha vem vazia");
});

test("T-L14 o título do documento é \"Pátio Sul\"", () => {
  const index = readFileSync(resolve(FRONTEND, "index.html"), "utf8");
  assert.equal(/<title>([^<]*)<\/title>/.exec(index)?.[1], "Pátio Sul");
});

test("T-L18 cada cor do sistema mostra uma versão do logo: letras amarelas no fundo escuro, letras pretas no claro", async () => {
  const [amarelo, escuro] = tags(await renderLogin(false), "img");
  assert.match(attr(amarelo, "src") ?? "", /patiosul-logo\.png$/);
  assert.match(attr(escuro, "src") ?? "", /patiosul-logo-escuro\.png$/);
  assert.equal(attr(amarelo, "class"), "ps-logo__amarelo");
  assert.equal(attr(escuro, "class"), "ps-logo__escuro");

  const css = readFileSync(resolve(FRONTEND, "src/styles/marca.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const regras = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((match) => /\.ps-logo/.test(match[1]));
  for (const [, seletor, corpo] of regras) {
    assert.doesNotMatch(corpo, /mask|filter|blend|opacity|background/, `${seletor.trim()}: sem máscara, filtro ou fundo`);
  }
  // a última regra que casa com o tema decide, como na folha (as de tema vêm depois e pesam mais)
  const visivel = (sobre: string, versao: string, tema: string) => {
    let display = "block";
    for (const [, seletores, corpo] of regras) {
      const valor = /display:\s*(\w+)/.exec(corpo)?.[1];
      for (const seletor of valor ? seletores.split(/,(?![^(]*\))/) : []) {
        if (!seletor.includes(`[data-sobre="${sobre}"]`) || !seletor.includes(`.ps-logo__${versao}`)) continue;
        const temas = [...seletor.matchAll(/data-tema="(\w+)"/g)].map((match) => match[1]);
        if (temas.length === 0 || temas.includes(tema)) display = valor ?? display;
      }
    }
    return display === "block";
  };
  for (const tema of ["grafite", "branca", "preta", "azul", "escuro", "contraste"]) {
    assert.equal(visivel("painel", "escuro", tema), tema === "branca", `painel, ${tema}`);
    assert.equal(visivel("painel", "amarelo", tema), tema !== "branca", `painel, ${tema}`);
    const paginaEscura = tema === "escuro" || tema === "contraste";
    assert.equal(visivel("pagina", "amarelo", tema), paginaEscura, `página, ${tema}`);
    assert.equal(visivel("pagina", "escuro", tema), !paginaEscura, `página, ${tema}`);
  }
});

test("T-L19 a marca fica centrada na metade esquerda da página, e só a versão estreita volta para a borda", () => {
  const css = readFileSync(resolve(FRONTEND, "src/styles/marca.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
  const [largo, estreito] = css.split("@media (max-width: 900px)");
  const rule = (source: string, selector: string) => new RegExp(`[{}]\\s*${selector.replace(".", "\\.")} \\{([^}]*)\\}`).exec(` } ${source}`)?.[1] ?? "";
  assert.match(rule(largo, ".ps-login"), /grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/, "duas metades iguais");
  const marca = rule(largo, ".ps-login__marca");
  assert.match(marca, /align-items: center;/, "centrada na horizontal");
  assert.match(marca, /justify-content: center;/, "centrada na vertical");
  assert.match(marca, /text-align: center;/, "nome e frase alinhados com o logo");
  assert.match(marca, /padding: 56px 52px;/, "mesma folga em cima e embaixo");
  assert.match(rule(estreito, ".ps-login__marca"), /align-items: flex-start;.*text-align: left;/, "abaixo de 900 px, como na imagem aprovada");
});
