import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { scanRecordWindows, type WindowFinding } from "./helpers/record-windows-scan";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1c) — guarda das janelas, por PROPRIEDADE lida do código, sem lista de telas: janela aberta
// por um registro escolhido na tela tem a `key` desse registro. A regra, as SEIS formas que ela vê e o que ela NÃO vê (painel
// sempre desenhado, parâmetro lido por função própria, `useReducer`, texto digitado na própria tela, registro que vem do
// retorno de um hook, componente por variável e janela em `.ts`) estão no cabeçalho de `helpers/record-windows-scan.ts`, e o
// T-24 prova as duas listas.
//
// Na F3 o saldo chega a zero. Qualquer janela acusada precisa levar a chave do registro.
const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function screens(dir: string): { path: string; source: string }[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return screens(full);
    return entry.name.endsWith(".tsx") ? [{ path: path.relative(SRC, full).split(path.sep).join("/"), source: fs.readFileSync(full, "utf8") }] : [];
  });
}
const loose = (findings: readonly WindowFinding[]) => findings.filter((finding) => !finding.keyed);
const describe = (finding: WindowFinding) => `${finding.path}:${finding.line} <${finding.component} ${finding.props.join(" ")}> ${finding.key ? `com chave que não é do registro: ${finding.key}` : "sem chave"}`;

test("T-03 janela aberta por um registro tem a chave do registro", async (t) => {
  await t.test("no sistema, nenhuma janela de registro fica sem chave", () => {
    const findings = scanRecordWindows(screens(SRC));
    assert.ok(findings.some((finding) => finding.keyed), "nenhuma janela com chave: a guarda não leu nada");
    assert.deepEqual(
      loose(findings).map(describe),
      [],
      "janela aberta por um registro precisa da chave dele",
    );
  });

  await t.test("o detector acusa sem chave e com chave fixa, e não acusa linha de lista nem janela de sim ou não", () => {
    const scan = (body: string) =>
      loose(scanRecordWindows([{ path: "T.tsx", source: `const Janela = (p) => { const [texto] = useState(""); return <input value={texto} />; };\nexport function Tela() { ${body} }` }])).length;
    assert.equal(scan(`const [sel] = useState<string | null>(null); return sel ? <Janela id={sel} /> : null;`), 1, "sem chave");
    assert.equal(scan(`const [sel] = useState<string | null>(null); return sel ? <Janela key="fixa" id={sel} /> : null;`), 1, "chave fixa");
    assert.equal(scan(`const [sel] = useState<string | null>(null); return sel ? <Janela key={sel} id={sel} /> : null;`), 0, "com a chave do registro");
    assert.equal(scan(`const [linhas] = useState([]); return <ul>{linhas.map((linha) => <Janela id={linha.id} />)}</ul>;`), 0, "linha de lista");
    assert.equal(scan(`const [aberta] = useState(false); return aberta ? <Janela aberta={aberta} /> : null;`), 0, "sim ou não");
  });
});

// As 10 telas novas com o defeito que a crítica escreveu, e as 2 corretas. Se um dia o detector passar a ver uma das que ele
// não vê, este teste obriga a atualizar o cabeçalho dele.
const WINDOW = `import { useState } from "react";\nexport function Janela({ id }: { id: string }) { const [texto, setTexto] = useState(""); return <input value={texto} onChange={(e) => setTexto(e.target.value + id)} />; }`;
const SCREENS: readonly { readonly name: string; readonly seen: boolean; readonly body: string }[] = [
  { name: "condição direta", seen: true, body: `const [sel, setSel] = useState<string | null>(null); return <main>{sel ? <Janela id={sel} /> : null}</main>;` },
  { name: "parâmetro da busca", seen: true, body: `const [busca] = useSearchParams(); const sel = busca.get("ficha"); return <main>{sel ? <Janela id={sel} /> : null}</main>;` },
  { name: "retorno antecipado", seen: true, body: `const [sel, setSel] = useState<string | null>(null); if (!sel) return <Lista abrir={setSel} />; return <Janela id={sel} />;` },
  { name: "registro por índice", seen: true, body: `const [indice, setIndice] = useState<number | null>(null); return <main>{indice !== null ? <Janela id={linhas[indice].id} /> : null}</main>;` },
  { name: "propriedades espalhadas", seen: true, body: `const [sel, setSel] = useState<{ id: string } | null>(null); return <main>{sel ? <Janela {...sel} /> : null}</main>;` },
  { name: "número em texto montado", seen: true, body: "const [sel, setSel] = useState<string | null>(null); return <main>{sel ? <Janela id={`os-${sel}`} /> : null}</main>;" },
  { name: "painel sempre desenhado", seen: false, body: `const [sel, setSel] = useState<string>("1"); return <main><Janela id={sel} /></main>;` },
  { name: "parâmetro lido por função própria", seen: false, body: `const sel = lerFicha(); return <main>{sel ? <Janela id={sel} /> : null}</main>;` },
  { name: "useReducer", seen: false, body: `const [sel, abrir] = useReducer(escolher, null); return <main>{sel ? <Janela id={sel} /> : null}</main>;` },
  { name: "texto digitado na própria tela", seen: false, body: `const [placa, setPlaca] = useState(""); return <main><input onChange={(e) => setPlaca(e.target.value)} /><Janela id={placa} /></main>;` },
];
const RIGHT: readonly { readonly name: string; readonly body: string }[] = [
  { name: "com a chave do registro", body: `const [sel, setSel] = useState<string | null>(null); if (!sel) return null; return <Janela key={sel} id={sel} />;` },
  { name: "com a chave da escolha de que o registro deriva", body: `const [selId, setSelId] = useState<string | null>(null); const sel = linhas.find((linha) => linha.id === selId) ?? null; return <main>{sel ? <Janela key={selId} id={sel.id} /> : null}</main>;` },
];

test("T-24 o detector acusa seis formas, não acusa as corretas e declara as quatro que não vê", async (t) => {
  const scan = (body: string) => loose(scanRecordWindows([{ path: "Janela.tsx", source: WINDOW }, { path: "Tela.tsx", source: `export function Tela() { ${body} }` }]));
  for (const { name, seen, body } of SCREENS) await t.test(`${seen ? "acusa" : "não vê"}: ${name}`, () => assert.equal(scan(body).length, seen ? 1 : 0));
  for (const { name, body } of RIGHT) await t.test(`correta: ${name}`, () => assert.deepEqual(scan(body), []));
  await t.test("as contagens são as do cabeçalho do detector", () => {
    const header = fs.readFileSync(new URL("./helpers/record-windows-scan.ts", import.meta.url), "utf8");
    assert.equal(SCREENS.filter((screen) => screen.seen).length, (header.match(/^\/\/ {3}\d\. /gm) ?? []).length);
    for (const declared of ["painel sempre desenhado", "lido por função própria", "`useReducer`", "texto digitado na própria tela"]) assert.ok(header.includes(declared), `falta no "não vê": ${declared}`);
  });
});
