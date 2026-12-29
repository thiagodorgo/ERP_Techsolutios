// B-LEG-M08-06b — T-F1, T-F2 e T-F10-IMP: as folhas dos três documentos de saída (Autorização de Transporte, Termo do
// Condutor e Termo da Oficina) no MOLDE do sistema velho (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO), SEM pessoa (decisão do
// dono de 12/12). Oráculo: `tests/fixtures/impressos/exit-documents.json`, transcrito do fonte do velho (jsPDF A4 em pt),
// independente dos componentes. Prende a SEQUÊNCIA inteira (logo, textos e formas na ordem de desenho do velho), a
// Desde o B-LEG-M02-12, os dois termos saem em português corrigido e com o texto corrido justificado (dono, 16/12).
// GEOMETRIA (x/y da linha de base, corpo e peso de cada texto; retângulos e réguas), o TEXTO fixo byte a byte, as linhas
// em branco e os valores variáveis. Todos os dados são fictícios (repositório público).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, installMiniDom, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ExitDocumentSheet } = await import("../src/modules/patios/processes/components/documents/ExitDocumentPrint");
const { textWidth } = await import("../src/lib/metrica-helvetica");
const { adaptExitDocument } = await import("../src/modules/patios/processes/exit-documents.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

// ================================================ Oráculo (fixture) ================================================

type Elemento = { campo: string; x: number; y: number; size: number; bold: boolean; text?: string; legado?: string };
type Paragrafo = { campo: string; x: number; y: number; size: number; largura: number; text?: string };
type Forma = { forma: string; tipo: "rect" | "line"; x?: number; y?: number; width?: number; height?: number; radius?: number; x1?: number; y1?: number; x2?: number; y2?: number };
type Documento = { linhas: string; sequencia: string[]; logo: { x: number; y: number; width: number; height: number }; elementos: Elemento[]; paragrafos?: Paragrafo[]; formas: Forma[] };
type Fixture = {
  page: { widthPt: number; heightPt: number };
  textFillGray: number;
  documentos: Record<string, Documento>;
  casos: { exemplo: { payload: Record<string, unknown>; esperado: Record<string, Record<string, string>> } };
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/exit-documents.json", import.meta.url), "utf8")) as Fixture;
const GRAY = `#${FIX.textFillGray.toString(16).padStart(2, "0").repeat(3)}`;
const TYPES: Record<string, string> = {
  "autorizacao-transporte": "TRANSPORT_AUTHORIZATION",
  "termo-condutor": "DRIVER_TERM",
  "termo-oficina": "REPAIR_SHOP_TERM",
};
const LOGO_URL = "blob:logo-exemplo";

// ================================================ Arnês ================================================

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const num = (el: MiniDomElement, attr: string) => Number(el.getAttribute(attr));

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

/** A carga do servidor para o tipo, com o que o caso pedir por cima (cópia profunda). */
function rawPayload(slug: string, patch: (data: Record<string, any>) => void = () => undefined) {
  const data = JSON.parse(JSON.stringify(FIX.casos.exemplo.payload)) as Record<string, any>;
  data.documentType = TYPES[slug];
  patch(data);
  return { data };
}

async function renderSheet(slug: string, patch?: (data: Record<string, any>) => void, logoUrl: string | null = LOGO_URL) {
  const payload = adaptExitDocument(rawPayload(slug, patch));
  assert.ok(payload, `${slug}: a carga do contrato é aceita pelo adapter`);
  return mount(h(ExitDocumentSheet, { payload, logoUrl }));
}

function folha(root: MiniDomNode, slug: string): MiniDomElement {
  const found = all(root, (el) => el.getAttribute("data-exit-folha") !== null);
  assert.equal(found.length, 1, `${slug}: uma folha`);
  assert.equal(found[0].getAttribute("data-exit-folha"), slug, `${slug}: a folha é a do tipo`);
  return found[0];
}

/** A sequência de desenho da folha: logo, textos (`data-campo`) e formas (`data-forma`), na ordem do documento. */
function sequencia(svg: MiniDomElement): string[] {
  return all(svg, (el) => (el.localName === "image" && el.getAttribute("data-branch-logo") !== null) || el.getAttribute("data-campo") !== null || el.getAttribute("data-paragrafo") !== null || el.getAttribute("data-forma") !== null).map((el) => {
    if (el.localName === "image") return "logo";
    if (el.getAttribute("data-paragrafo") !== null) return `paragrafo:${el.getAttribute("data-paragrafo")}`;
    const campo = el.getAttribute("data-campo");
    return campo !== null ? `campo:${campo}` : `forma:${el.getAttribute("data-forma")}`;
  });
}

function campo(svg: MiniDomElement, key: string, where: string): MiniDomElement {
  const found = all(svg, (el) => el.getAttribute("data-campo") === key);
  assert.equal(found.length, 1, `${where}/${key}: exatamente um nó`);
  return found[0];
}

function assertElemento(el: MiniDomElement, spec: Elemento, expected: string, where: string) {
  assert.equal(el.localName, "text", `${where}: é texto da folha`);
  assert.equal(text(el), expected, `${where}: texto`);
  assert.equal(num(el, "x"), spec.x, `${where}: x`);
  assert.equal(num(el, "y"), spec.y, `${where}: linha de base`);
  assert.equal(num(el, "font-size"), spec.size, `${where}: corpo da fonte`);
  assert.equal(el.getAttribute("font-weight"), spec.bold ? "bold" : "normal", `${where}: peso`);
  assert.equal(el.getAttribute("fill")?.toLowerCase(), GRAY, `${where}: cinza ${FIX.textFillGray}`);
}

/** As linhas de um parágrafo justificado, na ordem. */
function linhas(svg: MiniDomElement, key: string, where: string): MiniDomElement[] {
  const found = all(svg, (el) => el.getAttribute("data-paragrafo") === key);
  assert.equal(found.length, 1, `${where}/${key}: um parágrafo`);
  return all(found[0], (el) => el.localName === "text");
}

function assertParagrafo(svg: MiniDomElement, spec: Paragrafo, expected: string, where: string) {
  const lines = linhas(svg, spec.campo, where);
  // O espaço que não quebra só segura palavras juntas; o texto lido é o mesmo.
  assert.equal(lines.map((line) => text(line)).join(" ").replace(/\u00a0/g, " "), expected, `${where}/${spec.campo}: texto`);
  lines.forEach((line, index) => {
    assert.deepEqual([num(line, "x"), num(line, "y"), num(line, "font-size")], [spec.x, spec.y + index * 20, spec.size], `${where}/${spec.campo}: linha ${index + 1} no molde`);
    assert.equal(line.getAttribute("fill")?.toLowerCase(), GRAY, `${where}/${spec.campo}: cinza ${FIX.textFillGray}`);
  });
}

/** O molde inteiro do tipo: sequência, página, logo, cada texto e cada forma, no oráculo. */
function assertMolde(root: MiniDomNode, slug: string, esperado: Record<string, string>) {
  const doc = FIX.documentos[slug];
  const svg = folha(root, slug);
  assert.equal(svg.getAttribute("viewBox"), `0 0 ${FIX.page.widthPt} ${FIX.page.heightPt}`, `${slug}: página A4 em pt`);
  assert.deepEqual(sequencia(svg), doc.sequencia, `${slug}: sequência inteira de desenho do velho`);

  const [logo] = all(svg, (el) => el.localName === "image" && el.getAttribute("data-branch-logo") !== null);
  assert.deepEqual([num(logo, "x"), num(logo, "y"), num(logo, "width"), num(logo, "height")], [doc.logo.x, doc.logo.y, doc.logo.width, doc.logo.height], `${slug}: caixa do logo`);
  assert.equal(logo.getAttribute("href"), LOGO_URL, `${slug}: o logo é o da carga`);

  for (const spec of doc.elementos) {
    const value = spec.text ?? esperado[spec.campo];
    assert.equal(typeof value, "string", `${slug}/${spec.campo}: o oráculo tem o valor`);
    assertElemento(campo(svg, spec.campo, slug), spec, value, `${slug}/${spec.campo}`);
  }
  for (const spec of doc.paragrafos ?? []) assertParagrafo(svg, spec, spec.text ?? esperado[spec.campo], slug);
  for (const forma of doc.formas) {
    const found = all(svg, (el) => el.getAttribute("data-forma") === forma.forma);
    assert.equal(found.length, 1, `${slug}/forma ${forma.forma}: uma forma`);
    const el = found[0];
    if (forma.tipo === "rect") {
      assert.equal(el.localName, "rect", `${slug}/forma ${forma.forma}: retângulo`);
      assert.deepEqual(
        [num(el, "x"), num(el, "y"), num(el, "width"), num(el, "height"), num(el, "rx"), num(el, "ry")],
        [forma.x, forma.y, forma.width, forma.height, forma.radius, forma.radius],
        `${slug}/forma ${forma.forma}: geometria`,
      );
    } else {
      assert.equal(el.localName, "line", `${slug}/forma ${forma.forma}: régua`);
      assert.deepEqual([num(el, "x1"), num(el, "y1"), num(el, "x2"), num(el, "y2")], [forma.x1, forma.y1, forma.x2, forma.y2], `${slug}/forma ${forma.forma}: geometria`);
    }
  }
}

// ================================================ T-F1 ================================================

test("T-F1 os três impressos seguem os campos variáveis do molde", async () => {
  const esperado = FIX.casos.exemplo.esperado;
  for (const slug of Object.keys(FIX.documentos)) {
    const variaveis = FIX.documentos[slug].elementos.filter((spec) => spec.legado !== undefined);
    const paragrafos = (FIX.documentos[slug].paragrafos ?? []).filter((spec) => spec.text === undefined);
    assert.deepEqual([...variaveis, ...paragrafos].map((spec) => spec.campo).sort(), Object.keys(esperado[slug]).sort(), `${slug}: todo campo variável do velho tem valor no oráculo`);
    const view = await renderSheet(slug);
    const svg = folha(view.container, slug);
    for (const spec of variaveis) assertElemento(campo(svg, spec.campo, slug), spec, esperado[slug][spec.campo], `${slug}/${spec.campo}`);
    for (const spec of paragrafos) assertParagrafo(svg, spec, esperado[slug][spec.campo], slug);
    await view.unmount();
  }

  // A Ouvidoria sai vazia (sem fonte canônica até o B-EMPRESA-OUVIDORIA): rótulo do velho, valor vazio.
  const transporte = await renderSheet("autorizacao-transporte", (data) => {
    data.print.letterhead.phone = "(11) 3999-0000";
    data.print.letterhead.email = "filial@example.invalid";
  });
  const svg = folha(transporte.container, "autorizacao-transporte");
  assert.equal(text(campo(svg, "fone_ouvidoria", "transporte")), "Fone Ouvidoria: ", "o telefone da filial não vira Ouvidoria");
  assert.equal(text(campo(svg, "email_ouvidoria", "transporte")), "e-mail Ouvidoria: ", "o e-mail da filial não vira Ouvidoria");
  await transporte.unmount();
});

// ================================================ T-F2 ================================================

const SENTINELAS = ["Pessoa Sentinela Seis", "52998224725", "529.982.247-25", "sentinela@example.invalid", "11977776666", "Rua Sentinela", "Cidade Sentinela"];
const PARTY_SENTINELA = {
  id: "880e8400-e29b-41d4-a716-446655440000",
  displayName: "Pessoa Sentinela Seis",
  document: "52998224725",
  role: "DRIVER",
  contacts: [
    { type: "PHONE", phone: "11977776666" },
    { type: "EMAIL", email: "sentinela@example.invalid" },
  ],
  address: { street: "Rua Sentinela", city: "Cidade Sentinela" },
};

function assertSemSentinela(root: MiniDomNode, where: string) {
  const all = text(root);
  for (const sentinela of SENTINELAS) assert.equal(all.includes(sentinela), false, `${where}: "${sentinela}" não entra na folha`);
}

test("T-F2 dados pessoais da carga não entram na folha", async () => {
  for (const slug of Object.keys(FIX.documentos)) {
    // (a) Servidor antigo que ainda mande pessoa: o adapter fecha `party` e `personalData`.
    const raw = rawPayload(slug, (data) => {
      data.personalData = true;
      data.party = PARTY_SENTINELA;
    });
    const adapted = adaptExitDocument(raw);
    assert.ok(adapted, `${slug}: carga aceita`);
    assert.equal(adapted.party, null, `${slug}: o adapter descarta a pessoa`);
    assert.equal(adapted.personalData, false, `${slug}: o adapter fixa personalData=false`);
    assert.equal(JSON.stringify(adapted).includes("Sentinela"), false, `${slug}: nada da pessoa sobra na carga adaptada`);
    const viaAdapter = await mount(h(ExitDocumentSheet, { payload: adapted, logoUrl: LOGO_URL }));
    assertSemSentinela(viaAdapter.container, `${slug} (via adapter)`);
    await viaAdapter.unmount();

    // (b) Direto no componente, com a pessoa injetada na carga: a folha não lê `party`.
    const injected = { ...adaptExitDocument(rawPayload(slug))!, personalData: true, party: PARTY_SENTINELA } as never;
    const direct = await mount(h(ExitDocumentSheet, { payload: injected, logoUrl: LOGO_URL }));
    assertSemSentinela(direct.container, `${slug} (direto)`);
    await direct.unmount();
  }

  // As linhas da pessoa no Termo do Condutor ficam em branco, como no velho.
  const condutor = await mount(
    h(ExitDocumentSheet, { payload: { ...adaptExitDocument(rawPayload("termo-condutor"))!, party: PARTY_SENTINELA } as never, logoUrl: LOGO_URL }),
  );
  const svg = folha(condutor.container, "termo-condutor");
  assert.match(text(campo(svg, "nome_pessoa_branco", "condutor")), /^_+$/, "a linha do nome sai em branco");
  assert.equal(text(campo(svg, "nome_proprietario", "condutor")), "Nome do Proprietário:", "o rótulo do proprietário fica sem nome");
  assert.equal(text(campo(svg, "rg", "condutor")), "RG:", "o RG fica sem número");
  await condutor.unmount();
});

// ================================================ T-F10-IMP ================================================

test("T-F10-IMP três impressos reproduzem o legado campo a campo", async () => {
  const esperado = FIX.casos.exemplo.esperado;
  assert.deepEqual(Object.keys(FIX.documentos), ["autorizacao-transporte", "termo-condutor", "termo-oficina"], "os três moldes do velho");
  for (const slug of Object.keys(FIX.documentos)) {
    const view = await renderSheet(slug);
    assertMolde(view.container, slug, esperado[slug]);
    await view.unmount();
  }

  // Valores ausentes ficam na célula (vazios), sem "—" nem texto inventado; a sequência não muda.
  const vazio = await renderSheet("autorizacao-transporte", (data) => {
    data.process.vehicleYear = null;
    data.process.vehicleRenavam = "";
    data.print.vehicleTypeName = null;
  });
  const svg = folha(vazio.container, "autorizacao-transporte");
  assert.deepEqual(sequencia(svg), FIX.documentos["autorizacao-transporte"].sequencia, "a sequência não muda com valor ausente");
  for (const key of ["valor_ano", "valor_renavam", "valor_tipo", "valor_inquerito", "valor_processo", "valor_re"]) {
    assert.equal(text(campo(svg, key, "vazio")), "", `${key}: célula vazia`);
  }
  assert.equal(text(svg).includes("—"), false, "nenhum travessão de valor ausente");
  await vazio.unmount();

  // O número do procedimento da ficha sai em N.Inquérito; pátio sem UF não deixa o traço solto.
  const procedimento = await renderSheet("autorizacao-transporte", (data) => {
    data.process.authorityCaseNumber = "EXM-PROC-001";
    data.print.yard.state = "";
  });
  const comNumero = folha(procedimento.container, "autorizacao-transporte");
  assert.equal(text(campo(comNumero, "valor_inquerito", "procedimento")), "EXM-PROC-001");
  assert.equal(text(campo(comNumero, "valor_processo", "procedimento")), "");
  assert.equal(text(campo(comNumero, "valor_entrega_cidade", "procedimento")), "Cidade Exemplo");
  await procedimento.unmount();

  // Sem logo, a caixa fica vazia e o resto do molde não se move.
  const semLogo = await renderSheet("termo-oficina", undefined, null);
  const oficina = folha(semLogo.container, "termo-oficina");
  assert.deepEqual(sequencia(oficina), FIX.documentos["termo-oficina"].sequencia.filter((token) => token !== "logo"), "sem logo, só o logo sai");
  await semLogo.unmount();
});

// ================================================ B-LEG-M02-12 ================================================

const TERMOS = ["termo-condutor", "termo-oficina"] as const;
const MARGEM_DIREITA = 565.28;
const NOME_COMPRIDO = "Companhia Metropolitana Fictícia de Remoção, Guarda e Gestão de Pátios Veiculares do Interior e do Litoral Limitada";
const comprido = (data: Record<string, any>) => {
  data.print.issuer.legalName = NOME_COMPRIDO;
  data.print.letterhead.address = "Avenida Presidente Fictício de Albuquerque e Vasconcelos, 12345 - Jardim das Palmeiras Imperiais do Norte - São José dos Exemplos - SP";
  data.print.yard.name = "Pátio Regional Integrado de Veículos Apreendidos da Zona Norte e Municípios Vizinhos";
  data.print.yard.street = "Rodovia Governador Fictício de Almeida Prado e Silva, quilômetro 123";
  data.print.yard.neighborhood = "Distrito Industrial Presidente Exemplo";
  data.process.vehicleBrand = "Marca Fictícia Internacional";
  data.process.vehicleModel = "Modelo Exemplo Cabine Dupla Turbo Diesel 4x4 Automática";
};
type Medida = { texto: string; x: number; y: number; size: number; largura: number; espaco: number };
function medidas(svg: MiniDomElement, match: (el: MiniDomElement) => boolean): Medida[] {
  return all(svg, (el) => el.localName === "text" && match(el)).flatMap((el) => {
    const spans = all(el, (child) => child.localName === "tspan");
    return (spans.length ? spans : [el]).map((node) => {
      const texto = text(node).trimEnd();
      const size = num(el, "font-size");
      const espaco = Number(el.getAttribute("word-spacing") ?? 0);
      return { texto, x: num(node, "x"), y: num(node, "y"), size, espaco, largura: textWidth(texto, size, el.getAttribute("font-weight") === "bold") + espaco * (texto.match(/[ \u00a0]/g)?.length ?? 0) };
    });
  });
}

test("T-12T-06 texto corrido justificado, sem esticar linha com campo em branco", async () => {
  for (const patch of [undefined, comprido]) {
    for (const slug of TERMOS) {
      const view = await renderSheet(slug, patch);
      const svg = folha(view.container, slug);
      let justificadas = 0;
      for (const paragrafo of all(svg, (el) => el.getAttribute("data-paragrafo") !== null)) {
        const lines = medidas(paragrafo, () => true);
        lines.forEach((line, index) => {
          if (line.texto.includes("_") || index === lines.length - 1) return assert.equal(line.espaco, 0, `${slug}: "${line.texto}" não estica`);
          justificadas += 1;
          assert.ok(Math.abs(line.x + line.largura - MARGEM_DIREITA) < 0.1, `${slug}: "${line.texto}" chega à margem (${line.x + line.largura})`);
        });
      }
      assert.ok(justificadas >= 3, `${slug}: há linhas justificadas (${justificadas})`);
      await view.unmount();
    }
  }
});

test("T-12T-07 nome comprido fica em uma página, dentro das margens e sem sobrepor", async () => {
  for (const slug of TERMOS) {
    const view = await renderSheet(slug, comprido);
    const svg = folha(view.container, slug);
    const lines = medidas(svg, () => true).filter((line) => line.texto);
    for (const line of lines) {
      assert.ok(line.x + line.largura <= MARGEM_DIREITA + 0.5, `${slug}: "${line.texto}" passa da margem (${line.x + line.largura})`);
      assert.ok(line.y <= 820, `${slug}: "${line.texto}" dentro da página`);
    }
    for (const a of lines) for (const b of lines) {
      if (a === b || b.y < a.y || (a.y === b.y && lines.indexOf(a) > lines.indexOf(b))) continue;
      const cruza = a.x < b.x + b.largura && b.x < a.x + a.largura;
      assert.equal(cruza && b.y - a.y < b.size * 0.9, false, `${slug}: "${a.texto}" e "${b.texto}" se sobrepõem`);
    }
    const inteiro = text(svg).replace(/\s+/g, " ");
    assert.ok(inteiro.includes(NOME_COMPRIDO), `${slug}: a razão social sai inteira no timbre`);
    if (slug === "termo-oficina") assert.ok(Math.max(...medidas(svg, (el) => el.getAttribute("data-campo") === "local_data").map((line) => line.y)) < 690, "a data fica acima da caixa do carimbo");
    await view.unmount();
  }
});

test("T-12T-08 os erros de português do velho não voltam", async () => {
  for (const slug of TERMOS) {
    const view = await renderSheet(slug);
    const inteiro = text(folha(view.container, slug));
    for (const erro of [/aos órgão /, /Transito/, /exclusivamente para o guincho/, /acima, sujeita-me a/, /ciente que/, /estarmos cientes/, /proprietário, caracterizará/, /de Dezembro/, /, vem por meio/]) assert.doesNotMatch(inteiro, erro, `${slug}: ${erro}`);
    await view.unmount();
  }
  const primeiroDia = await renderSheet("termo-condutor", (data) => { data.print.issuedDateLong = "1 de Março de 2027"; });
  assert.equal(text(campo(folha(primeiroDia.container, "termo-condutor"), "local_data", "data")), "Cidade Exemplo, em 1º de março de 2027.");
  await primeiroDia.unmount();
});
