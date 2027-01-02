// B-CEP-EM-TODO-ENDERECO — TRAVA: tela que cadastra endereço usa a busca de CEP comum (ordem do dono: "se a tela cadastra
// endereço, usa a API de CEP"). A detecção é por conteúdo, sem lista de telas: tela nova entra sozinha. Ficar de fora só
// com nome e motivo em EXCECOES.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const PORTALS = fileURLToPath(new URL("../../portals/", import.meta.url));

const EXCECOES: Readonly<Record<string, string>> = {
  "modules/finance/fiscal-documents/components/CteTransportDialog.tsx": "município de origem e destino do transporte no CT-e (cidade, UF e código IBGE), sem logradouro nem CEP",
  "modules/finance/fiscal-configuration/components/MunicipalEvidenceModal.tsx": "\"Endereço da fonte oficial\" é a página da prefeitura na internet, não é endereço postal",
  "modules/patios/auction/components/EditalModal.tsx": "\"Endereço no PNCP\" é a página do edital na internet, não é endereço postal",
  "modules/operations/map/components/OperationsDispatchForm.tsx": "o bairro e o local do chamado só aparecem para leitura no despacho; o endereço é cadastrado na ordem de serviço",
  "modules/registry/cities/components/CityFormModal.tsx": "catálogo de municípios (nome e UF da cidade), não é endereço",
};

const CAMPO = new Set(["input", "textarea", "Input", "MaskedInput", "Field"]);
const BUSCA = new Set(["CepField", "CepAddressFields", "AddressFields"]);
const ROTULO = /(^|[^\p{L}])(CEP|Endereço|Logradouro|Rua|Bairro|Cidade|Local d[oa] (ve[ií]culo|remoç[aã]o))(?![\p{L}])/iu;
const NOME = /(?<![a-z])(address|street|district|neighbou?rhood|logradouro|bairro|zipCode|postalCode|cidade|city)|(Address|Street|District|Neighbou?rhood|City|ZipCode|PostalCode)(?![a-z])/;
const NAO_E_ENDERECO = /(email|ip|mac|wallet)[-_]?address/gi;
const ATRIBUTOS = new Set(["label", "aria-label", "id", "name", "value", "onChange"]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(path.join(dir, entry.name)) : entry.name.endsWith(".tsx") ? [path.join(dir, entry.name)] : [],
  );
}

export function inspect(name: string, source: string): { cadastra: boolean; busca: boolean } {
  const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let busca = false;
  let editable = false;
  let cadastra = false;
  let rotuloSolto = false;
  const visit = (node: ts.Node): void => {
    // Rótulos fora do JSX (listas de campos): "CEP", "Rua *", "Bairro"…
    if (ts.isStringLiteral(node) && /^(CEP|Rua|Logradouro|Bairro)( \*)?$/.test(node.text)) rotuloSolto = true;
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(tree);
      if (BUSCA.has(tag)) busca = true;
      else if (CAMPO.has(tag)) {
        const attributes = node.attributes.properties;
        const texts = attributes.flatMap((attribute) => {
          if (ts.isJsxSpreadAttribute(attribute)) return [attribute.expression.getText(tree)];
          return ATRIBUTOS.has(attribute.name.getText(tree)) ? [attribute.initializer?.getText(tree) ?? ""] : [];
        });
        const type = attributes.find((attribute) => ts.isJsxAttribute(attribute) && attribute.name.getText(tree) === "type");
        const skip = type && /search|radio|checkbox|date|time|password|email|file/.test(type.getText(tree));
        const writes = attributes.some((attribute) => ts.isJsxSpreadAttribute(attribute) || attribute.name.getText(tree) === "onChange");
        if (writes && !skip) {
          editable = true;
          // <label><span>CEP</span><input/></label>
          const label = tag === "input" || tag === "textarea" ? (node.parent.parent ?? node.parent).getText(tree).match(/<span>([^<{]+)<\/span>/)?.[1] : undefined;
          const all = [...texts, label ?? ""].join(" ").replace(NAO_E_ENDERECO, "");
          if (ROTULO.test(all) || NOME.test(all)) cadastra = true;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { cadastra: cadastra || (editable && rotuloSolto), busca };
}

test("toda tela que cadastra endereço usa a busca de CEP comum", () => {
  const offenders: string[] = [];
  const registering: string[] = [];
  for (const file of files(SRC)) {
    const name = path.relative(SRC, file).split(path.sep).join("/");
    if (name.startsWith("components/")) continue;
    const found = inspect(name, readFileSync(file, "utf8"));
    if (!found.cadastra) {
      if (found.busca) registering.push(name);
      continue;
    }
    registering.push(name);
    if (!found.busca && !EXCECOES[name]) offenders.push(name);
  }
  assert.deepEqual(offenders, [], "tela com endereço sem a busca de CEP: use CepField ou nomeie a exceção com o motivo");
  assert.ok(registering.length >= 12, `a detecção encolheu: ${registering.join(", ")}`);
});

test("a exceção nomeada continua existindo", () => {
  for (const name of Object.keys(EXCECOES)) assert.ok(existsSync(path.join(SRC, name)), name);
});

test("a trava acusa tela nova sem a busca e aceita a mesma tela com ela", () => {
  const nova = `export const Tela = () => <><Input label="Rua" value={street} onChange={(e) => setStreet(e.target.value)} /></>;`;
  assert.deepEqual(inspect("Nova.tsx", nova), { cadastra: true, busca: false });
  const nativa = `export const Tela = () => <label><span>Bairro</span><input value={x} onChange={(e) => set(e.target.value)} /></label>;`;
  assert.equal(inspect("Nova.tsx", nativa).cadastra, true);
  const comBusca = `export const Tela = () => <><CepField /><Input label="Rua" value={street} onChange={change} /></>;`;
  assert.deepEqual(inspect("Nova.tsx", comBusca), { cadastra: true, busca: true });
  assert.equal(inspect("Ler.tsx", `export const Tela = () => <Field label="Endereço">{address}</Field>;`).cadastra, false);
  assert.equal(inspect("Email.tsx", `export const Tela = () => <Input type="email" label="E-mail" value={emailAddress} onChange={x} />;`).cadastra, false);
});

test("portais: formulário com local ou endereço usa a busca de CEP", () => {
  for (const portal of readdirSync(PORTALS)) {
    const main = path.join(PORTALS, portal, "src", "main.ts");
    if (!existsSync(main)) continue;
    const source = readFileSync(main, "utf8");
    const registra = [...source.matchAll(/el\("(input|textarea)",\s*\{[^}]*\}/g)].some((match) => /address|location|street|cidade|city|bairro|cep|endere[cç]o/i.test(match[0]));
    if (registra) assert.match(source, /lookupCep\(/, portal);
  }
});
