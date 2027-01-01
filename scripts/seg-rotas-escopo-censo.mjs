// B-SEG-ROTAS-ESCOPO-PATIO (F3; decisão do dono `decisoes-dono.md:1140`, ideia 6) — censo de rotas por escopo.
// Toda rota montada no app declara o escopo em `tests/fixtures/seg-rotas-escopo.json`:
//   {"escopo":"PATIO","prova":"<arquivo>#<símbolo>"}             recorte por pátio provado no código (símbolo no arquivo);
//   {"escopo":"ORGANIZACAO","motivo":"LEGADO"}                    ainda não revisada; só vale para chave da base congelada;
//   {"escopo":"ORGANIZACAO","motivo":"REVISADO: <20+>"}           dado da organização inteira, revisado com motivo;
//   {"escopo":"NA","motivo":"PLATAFORMA"}                         só caminho de plataforma (PLATFORM_PREFIX);
//   {"escopo":"NA","motivo":"PUBLICA: <20+>"} | "SESSAO_PROPRIA: <20+>"  sem organização como dono do dado.
// A base `tests/fixtures/seg-rotas-escopo-legado-base.json` é a catraca dos LEGADO: só diminui.
//
// Uso (raiz do repositório):
//   node --import tsx scripts/seg-rotas-escopo-censo.mjs              → --conferir (padrão): imprime as violações; rc 1 se houver
//   node --import tsx scripts/seg-rotas-escopo-censo.mjs --semear     → só se o instantâneo faltar: grava NA PLATAFORMA no
//        prefixo de plataforma e ORGANIZACAO LEGADO na rota que responde 401/403 sem ator; as rotas dos prefixos revisados
//        à mão ficam de fora; as demais com outro status vão para FORA_401_403 (rc 1); 2xx ou 5xx sem ator é PARE (rc 2).
// O --conferir não sonda (só estático); a sonda sem ator é do teste (tests/b-seg-rotas-escopo-censo.test.ts, T-C03/T-C07).
// Alcance, declarado: rota MONTADA no app. Nada aqui escreve no banco nem fora de 127.0.0.1.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PLATFORM_PREFIX, subirApp } from "./plat-perm-censo.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const INSTANTANEO = path.join(RAIZ, "tests", "fixtures", "seg-rotas-escopo.json");
export const BASE_LEGADO = path.join(RAIZ, "tests", "fixtures", "seg-rotas-escopo-legado-base.json");
export const PREFIXOS_REVISADOS = /^\/api\/v1\/(auth|health|webhooks|me|sessions|impound-qr|tenants|navigation)(\/|$)/i;
// As quatro moram em src/modules/core-saas/access-scope/user-access-scope.ts: são as que decidem o alcance por pátio.
export const SIMBOLOS_PROVA = ["canAccessScopedResource", "canAccessRequiredYard", "resolveActorAccessScope", "resolveEffectiveActorAccessScope", "readEffectiveReachInTx"];
const PROVA_ALCANCE_USUARIOS = "src/modules/core-saas/access-scope/user-target-reach.ts#resolveUsersReach";
// Provedor por pátio: a leitura do alcance é na própria transação (FOR SHARE em user_access_scopes) e fora dele é 404.
const PROVA_PROVEDOR_POR_PATIO = "src/modules/provider-connections/provider-assignments-prisma.repository.ts#scopeFromPersistedRows";
// R3-C: anexos delegam ao descriptor do dono; selos e signatários usam o alcance da filial.
const PROVAS_ANEXOS_E_CARTA = new Set([
  "src/modules/attachments/attachment.service.ts#assertOwnership",
  "src/modules/attachments/attachment.service.ts#loadOwnedAttachment",
  "src/modules/letter-cadastros/letter-cadastros.service.ts#canReadBranchResource",
  // Filiais em que a pessoa pode gravar o leiloeiro: predicado de escrita, mais estreito que o de leitura.
  "src/modules/letter-cadastros/letter-cadastros.service.ts#canWriteBranchResource",
  "src/modules/letter-cadastros/letter-cadastros.service.ts#requireLetterArtifactWrite",
  "src/modules/letter-cadastros/letter-cadastros.service.ts#requireReadableLetterArtifact",
]);
const PROVA_FILA_DE_LIBERACAO = "src/modules/impound/impound.service.ts#releaseQueueExportView";
const MOTIVO_LONGO = /^(REVISADO|PUBLICA|SESSAO_PROPRIA): (.{20,})$/s;

export function chaveDaRota(rota) {
  return rota.method + " " + rota.path;
}

export function chavesVivas(percurso) {
  return [...new Set(percurso.rotas.map(chaveDaRota))].sort();
}

/** Forma da declaração (a ordem das chaves faz parte da forma: `escopo` e depois `prova` ou `motivo`). Devolve o erro ou null. */
export function erroDeForma(valor) {
  if (valor === null || typeof valor !== "object" || Array.isArray(valor)) return "não é objeto";
  const chaves = Object.keys(valor).join(",");
  if (valor.escopo === "PATIO") {
    if (chaves !== "escopo,prova") return "PATIO exige só escopo,prova";
    const [arquivo, simbolo, ...resto] = String(valor.prova).split("#");
    if (!arquivo || !simbolo || resto.length) return "prova fora de <arquivo>#<símbolo>";
    if (!SIMBOLOS_PROVA.includes(simbolo) && valor.prova !== PROVA_ALCANCE_USUARIOS && valor.prova !== PROVA_PROVEDOR_POR_PATIO && valor.prova !== PROVA_FILA_DE_LIBERACAO && !PROVAS_ANEXOS_E_CARTA.has(valor.prova)) return "símbolo de prova não aceito";
    return null;
  }
  if (chaves !== "escopo,motivo" || typeof valor.motivo !== "string") return "exige só escopo,motivo";
  if (valor.escopo === "ORGANIZACAO") {
    if (valor.motivo === "LEGADO") return null;
    const m = MOTIVO_LONGO.exec(valor.motivo);
    return m && m[1] === "REVISADO" ? null : "ORGANIZACAO exige LEGADO ou REVISADO: <20+>";
  }
  if (valor.escopo === "NA") {
    if (valor.motivo === "PLATAFORMA") return null;
    const m = MOTIVO_LONGO.exec(valor.motivo);
    return m && (m[1] === "PUBLICA" || m[1] === "SESSAO_PROPRIA") ? null : "NA exige PLATAFORMA, PUBLICA: <20+> ou SESSAO_PROPRIA: <20+>";
  }
  return "escopo fora da lista fechada";
}

export function provaConfere(prova) {
  const [arquivo, simbolo] = String(prova).split("#");
  const caminho = path.join(RAIZ, arquivo);
  return fs.existsSync(caminho) && fs.readFileSync(caminho, "utf8").includes(simbolo);
}

/**
 * O censo. `vivas`: chaves "MÉTODO /caminho" montadas; `instantaneo`: o mapa de declarações; `base`: a lista LEGADO congelada;
 * `sondas` (opcional): {rota: {status, reason}} da resposta sem ator. Devolve uma linha por violação (vazio = censo limpo).
 */
export function conferirCenso(vivas, instantaneo, base, sondas) {
  const violacoes = [];
  const vivasSet = new Set(vivas);
  const baseSet = new Set(base);
  for (const rota of vivas) {
    if (!Object.hasOwn(instantaneo, rota)) violacoes.push("sem-declaracao " + rota);
  }
  for (const rota of Object.keys(instantaneo).sort()) {
    if (!vivasSet.has(rota)) violacoes.push("declaracao-morta " + rota);
    const valor = instantaneo[rota];
    const erro = erroDeForma(valor);
    if (erro) {
      violacoes.push("forma-invalida " + rota + " (" + erro + ")");
      continue;
    }
    const caminho = rota.slice(rota.indexOf(" ") + 1);
    const plataforma = valor.escopo === "NA" && valor.motivo === "PLATAFORMA";
    if (plataforma !== PLATFORM_PREFIX.test(caminho)) violacoes.push("plataforma-divergente " + rota);
    if (valor.escopo === "PATIO" && !provaConfere(valor.prova)) violacoes.push("prova-invalida " + rota + " (" + valor.prova + ")");
    const legado = valor.escopo === "ORGANIZACAO" && valor.motivo === "LEGADO";
    if (legado && !baseSet.has(rota)) violacoes.push("legado-fora-da-base " + rota);
    if (sondas && (valor.escopo === "PATIO" || valor.escopo === "ORGANIZACAO") && Object.hasOwn(sondas, rota)) {
      const { status, reason } = sondas[rota];
      if (status !== 401 && status !== 403) violacoes.push("sem-ator-fora-401-403 " + rota + " " + status + " " + reason);
    }
  }
  for (const rota of base) {
    const valor = instantaneo[rota];
    if (!valor || valor.escopo !== "ORGANIZACAO" || valor.motivo !== "LEGADO") violacoes.push("base-sem-legado " + rota);
  }
  if ([...base].sort().join("\n") !== base.join("\n") || baseSet.size !== base.length) violacoes.push("base-fora-de-ordem-ou-repetida");
  return violacoes;
}

export function serializarInstantaneo(mapa) {
  const chaves = Object.keys(mapa).sort();
  return "{\n" + chaves.map((chave) => "  " + JSON.stringify(chave) + ": " + JSON.stringify(normalizar(mapa[chave]))).join(",\n") + "\n}\n";
}

export function serializarBase(rotas) {
  return JSON.stringify([...rotas].sort(), null, 2) + "\n";
}

function normalizar(valor) {
  return valor.escopo === "PATIO" ? { escopo: valor.escopo, prova: valor.prova } : { escopo: valor.escopo, motivo: valor.motivo };
}

export function lerJson(arquivo) {
  return JSON.parse(fs.readFileSync(arquivo, "utf8"));
}

/** Resposta sem ator de cada rota fora da plataforma: {rota: {status, reason, temData}}. */
export async function sondarSemAtor(amb, vivas) {
  const sondas = {};
  for (const rota of vivas) {
    const espaco = rota.indexOf(" ");
    const caminho = rota.slice(espaco + 1);
    if (PLATFORM_PREFIX.test(caminho)) continue;
    const r = await amb.bate(rota.slice(0, espaco), caminho, {});
    sondas[rota] = { status: r.status, reason: r.reason };
  }
  return sondas;
}

async function semear() {
  if (fs.existsSync(INSTANTANEO)) {
    console.log("# o instantâneo já existe: o --semear recusa (edite à mão no formato de serializarInstantaneo)");
    process.exit(1);
  }
  const amb = await subirApp();
  const vivas = chavesVivas(amb.percurso);
  const sondas = await sondarSemAtor(amb, vivas);
  await amb.fechar();
  const mapa = {};
  const foraDe401403 = [];
  const pare = [];
  for (const rota of vivas) {
    const caminho = rota.slice(rota.indexOf(" ") + 1);
    if (PLATFORM_PREFIX.test(caminho)) {
      mapa[rota] = { escopo: "NA", motivo: "PLATAFORMA" };
      continue;
    }
    const { status, reason } = sondas[rota];
    if (PREFIXOS_REVISADOS.test(caminho)) continue;
    if ((status >= 200 && status < 300) || status >= 500) pare.push(rota + " " + status + " " + reason);
    if (status === 401 || status === 403) mapa[rota] = { escopo: "ORGANIZACAO", motivo: "LEGADO" };
    else foraDe401403.push(rota + " " + status + " " + reason);
  }
  fs.writeFileSync(INSTANTANEO, serializarInstantaneo(mapa));
  console.log("# rotas vivas: " + vivas.length + " · semeadas: " + Object.keys(mapa).length + " · para declarar à mão: " + (vivas.length - Object.keys(mapa).length));
  for (const linha of foraDe401403) console.log("  FORA_401_403 " + linha);
  for (const linha of pare) console.log("  PARE " + linha);
  if (pare.length) process.exit(2);
  if (foraDe401403.length) process.exit(1);
}

async function conferir() {
  const amb = await subirApp();
  const vivas = chavesVivas(amb.percurso);
  await amb.fechar();
  const violacoes = conferirCenso(vivas, lerJson(INSTANTANEO), lerJson(BASE_LEGADO));
  console.log("# rotas vivas: " + vivas.length + " · violações: " + violacoes.length);
  for (const v of violacoes) console.log("  " + v);
  if (violacoes.length) process.exit(1);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  (process.argv.includes("--semear") ? semear() : conferir()).then(
    () => process.exit(0),
    (erro) => {
      console.error(erro);
      process.exit(2);
    },
  );
}
