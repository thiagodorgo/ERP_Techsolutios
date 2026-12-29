import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-MAPA-AWS-00 (F1) — guarda G-SEM-PRECO do pacote de mapa AWS (D-MAPA-100-AWS / PD-008).
//
// O repositório é PÚBLICO: preço, cota em dólar e valor de teto do pacote de mapa vivem SÓ fora
// dele (estudo + cofre). Esta guarda exige que as seções novas de governança existam e não
// tragam "US$" seguido de número:
//   (a) `## PD-008` em `docs/omega-pd.md` (registro da decisão, com fontes datadas);
//   (b) a seção nova "Amazon Location" em `docs/maps/kb-mapas.md` (regra de ouro reescrita).
// O item (a)/(b) é também o vermelho-controle real contra a base sem o bloco (seção ausente).
//
// G-TERCEIROS (zero terceiro no caminho operacional de mapa) nasce na F4 (B-MAPA-AWS-03), quando
// o código de mapa troca de provedor (§7 do plano).

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, "..");

/** `US$` seguido de número (com ou sem espaço) — preço nunca entra em arquivo rastreado. */
const PRECO_USD = /US\$\s*[0-9]/;

function lerArquivoRepo(...rel: string[]): string {
  return fs.readFileSync(path.join(REPO_ROOT, ...rel), "utf8");
}

/**
 * Extrai uma seção `## ` pelo prefixo do título: da linha do cabeçalho até a próxima linha que
 * começa com `## ` (ou o fim do arquivo). Devolve null se a seção não existe.
 */
function extrairSecao(texto: string, prefixoTitulo: string): string | null {
  const linhas = texto.split(/\r?\n/);
  const inicio = linhas.findIndex(
    (linha) => linha.startsWith("## ") && linha.includes(prefixoTitulo),
  );
  if (inicio === -1) return null;
  let fim = linhas.length;
  for (let i = inicio + 1; i < linhas.length; i += 1) {
    if (linhas[i].startsWith("## ")) {
      fim = i;
      break;
    }
  }
  return linhas.slice(inicio, fim).join("\n");
}

test("G-SEM-PRECO — PD-008 e seções novas da KB sem preço", () => {
  const omegaPd = lerArquivoRepo("docs", "omega-pd.md");
  const kbMapas = lerArquivoRepo("docs", "maps", "kb-mapas.md");

  const pd008 = extrairSecao(omegaPd, "PD-008");
  assert.ok(pd008 !== null, "seção PD-008 ausente em docs/omega-pd.md (registro da D-MAPA-100-AWS)");

  const amazonLocation = extrairSecao(kbMapas, "Amazon Location");
  assert.ok(
    amazonLocation !== null,
    'seção nova "Amazon Location" ausente em docs/maps/kb-mapas.md (regra de ouro reescrita)',
  );

  assert.ok(
    !PRECO_USD.test(pd008),
    "seção PD-008 traz preço (US$ + número) — o repo é público; valor vive só fora dele (A-D1)",
  );
  assert.ok(
    !PRECO_USD.test(amazonLocation),
    'seção "Amazon Location" da KB traz preço (US$ + número) — o repo é público; valor vive só fora dele (A-D1)',
  );
});

test("G-TERCEIROS — zero openfreemap/maps.googleapis/nominatim em frontend/src e src", () => {
  const TERCEIROS = /openfreemap|maps\.googleapis|nominatim\.openstreetmap/;
  const files = execFileSync("git", ["ls-files", "frontend/src", "src"], { cwd: REPO_ROOT, encoding: "utf8" })
    .split(/\r?\n/)
    .filter((linha) => linha.length > 0);
  const ofensores: string[] = [];
  for (const arquivo of files) {
    const conteudo = fs.readFileSync(path.join(REPO_ROOT, arquivo), "utf8");
    if (TERCEIROS.test(conteudo)) ofensores.push(arquivo);
  }
  assert.deepEqual(
    ofensores,
    [],
    "arquivos de produto com terceiro no caminho de mapa (a F4 é a última fatia a tirar terceiro)",
  );
});
