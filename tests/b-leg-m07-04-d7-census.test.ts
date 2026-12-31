import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// B-LEG-M07-04 (04c-D7) — T04C-15: censo de "todo escritor de estorno do ledger passa pela guarda D7".
//
// Lê o TEXTO de `git ls-files src scripts` no HEAD e confere C-1..C-6 (plano, Emenda 3/R3 + Emenda 4 V2/V3).
// Sem a R3/Emenda 4, C-4 fica vermelho (marcadores ausentes) — a guarda D7 existe mas nenhum escritor a chama.
// Um escritor novo de `process_charges` deixa C-1 vermelho (a M47 prova: 7 → 8 no charge-prisma repository).
// O guard Prisma único (C-6) só pode morar em `fiscal-reversal.guard.ts`; `fiscalRito?` em `src/modules/charging`
// tem de ser zero (a guarda é obrigatória — chamador algum pode passá-la ou opcionalizá-la).
//
// FAIL-CLOSED: o conjunto de arquivos lido tem um piso (abaixo); zero arquivo achado é vermelho, não verde vazio.
//
// Sem banco: roda no job `backend` junto da suíte de memória.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type Files = ReadonlyMap<string, string>;

/** Arquivos RASTREADOS em `src` e `scripts`, como `{ caminho -> texto }`, em caminho relativo com "/". */
function loadFiles(): Files {
  const names = execFileSync("git", ["-C", ROOT, "ls-files", "-z", "src", "scripts"], { maxBuffer: 1 << 28 })
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  assert.ok(names.length >= 200, `censo D7: só ${names.length} arquivos rastreados em src/scripts — leitura não confiável`);
  const map = new Map<string, string>();
  for (const name of names) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(ROOT, name));
    } catch {
      continue; // rastreado mas ausente do disco
    }
    if (bytes.subarray(0, 8000).includes(0)) continue; // binário
    map.set(name.replaceAll("\\", "/"), bytes.toString("utf8"));
  }
  return map;
}

const FILES: Files = loadFiles();

/** Contagem de ocorrências de `re` (precisa ser global) no texto de um arquivo. */
function count(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length;
}

/** `{ arquivo: n }` para todos os arquivos com n > 0 de `re`. */
function tally(re: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [file, text] of FILES) {
    const n = count(text, re);
    if (n > 0) out[file] = n;
  }
  return out;
}

/** Como `tally`, mas ignorando os arquivos listados (wrappers passthrough `new PrismaChargeRepository(tx).m(...)`). */
function tallyOutside(re: RegExp, excluded: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [file, text] of FILES) {
    if (excluded.includes(file)) continue;
    const n = count(text, re);
    if (n > 0) out[file] = n;
  }
  return out;
}

const CH_PRISMA = "src/modules/charging/charge-prisma.repository.ts";
const CH_MEMORY = "src/modules/charging/charge.repository.ts";
const CH_SERVICE = "src/modules/charging/charge.service.ts";
const IMP_PRISMA = "src/modules/impound/impound-prisma.repository.ts";
const IMP_SERVICE = "src/modules/impound/impound.service.ts";
const GUARD = "src/modules/fiscal/fiscal-reversal.guard.ts";

// ------------------------------------------------------------------------------------------------- C-1

test("T04C-15 C-1 — todo sítio que escreve process_charges está nos dois repositórios, contagem exata", () => {
  const writes = /\.processCharge\.(create|createMany|upsert|update|updateMany|delete|deleteMany)\(/g;
  const sql = /(?:INSERT INTO|UPDATE|DELETE FROM)\s+"?process_charges/g;
  const out: Record<string, number> = {};
  for (const [file, text] of FILES) {
    const n = count(text, writes) + count(text, sql);
    if (n > 0) out[file] = n;
  }
  // 8 → 9 em B-LEG-M03-CONFERENCIA-PERIODO F1: `stampReversedDailies`. Não é escritor de estorno: o UPDATE só carimba
  // `settled_*` em diária já zerada por `reverseDailyCharges` (que passa pela guarda D7); não cria linha nem muda valor.
  // 10º sítio de CH_PRISMA (B-LEG-M03-08a): `reopenSettledCharges`, que tira o carimbo das cobranças da quitação
  // estornada. A guarda D7 dele está no ato (charge.settlement-reversal.ts) e entra no ORDER do C-4.
  // 11º e 12º sítios de CH_PRISMA (B-DIARIA-SERVICO-DO-PERFIL N4): `accrueDailyChargesInTransaction` grava em lote, na
  // quitação, as diárias atrasadas e o ajuste mantido de cada dia. O lote de ajuste passa antes por `assertFiscalRitoInTx`.
  // 13º sítio de CH_PRISMA: o crédito da prestação de contas do leiloeiro em `settleProcess`. Não é estorno: soma só em
  // `paid_amount` de cobrança em aberto, com o valor lido na condição; não cria linha nem muda o valor cobrado.
  assert.deepEqual(out, { [CH_PRISMA]: 13, [IMP_PRISMA]: 1 });
  assert.match(FILES.get(CH_PRISMA)!, /UPDATE process_charges SET paid_amount=\$\{update\.after\}::numeric, updated_at=clock_timestamp\(\), updated_by=\$\{input\.actorId \?\? null\}::uuid\s+WHERE tenant_id=[^;]*AND paid_amount=\$\{update\.before\}::numeric AND settled_at IS NULL RETURNING id`/);
});

// ------------------------------------------------------------------------------------------------- C-2

const SETTLEMENT_CORE = "src/modules/charging/charge.settlement-core.ts";

function isReceiptProjection(file: string, adjustment: ts.PropertyAssignment): boolean {
  const line = adjustment.parent;
  const push = line.parent;
  if (file !== SETTLEMENT_CORE || !ts.isCallExpression(push) || !ts.isPropertyAccessExpression(push.expression)) {
    return false;
  }
  const { expression: receiver, name } = push.expression;
  return ts.isIdentifier(receiver) && receiver.text === "receiptLines" && name.text === "push" &&
    line.properties.some((property) =>
      ts.isPropertyAssignment(property) && property.name.getText() === "chargeId" && property.initializer.getText() === "charge.id"
    );
}

function adjustmentSites(file: string, source: string): number {
  if (!source.includes("ADJUSTMENT")) return 0;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let sites = 0;
  function visit(node: ts.Node): void {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === "kind" &&
      ts.isStringLiteralLike(node.initializer) && node.initializer.text === "ADJUSTMENT" &&
      !isReceiptProjection(file, node)
    ) sites++;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return sites;
}

test("T04C-15 C-2 — kind ADJUSTMENT nasce exatamente nos dois repositórios de cobrança (5 e 4)", () => {
  // Sem exceção para arquivo inteiro: uma projeção de charge.id em receiptLines não cria ProcessCharge.
  // Qualquer literal em contexto desconhecido entra no censo. Os filtros do faturamento ficam sob guarda de somente leitura.
  const billing = "src/modules/reports/billing/billing.repository.ts";
  const out: Record<string, number> = {};
  for (const [file, source] of FILES) {
    if (file === billing) continue;
    const sites = adjustmentSites(file, source);
    if (sites > 0) out[file] = sites;
  }
  // 5º do CH_PRISMA (N4): o ajuste mantido do lote de diárias da quitação, sob a mesma guarda fiscal do lançamento avulso.
  // O classificador da carga antiga só devolve o tipo do item; não importa repositório nem grava.
  const classifier = "src/modules/legacy-import/importers/m04-vehicle-items.ts";
  assert.deepEqual(out, { [CH_PRISMA]: 5, [CH_MEMORY]: 4, [classifier]: 1 });
  assert.equal(count(FILES.get(classifier)!, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$(executeRaw|queryRaw)|INSERT INTO|Repository/g), 0, "o classificador de itens só lê a linha recebida");
  assert.equal(adjustmentSites(billing, FILES.get(billing)!), 2);
  assert.equal(count(FILES.get(billing)!, /(?<!auditLog)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|INSERT INTO|UPDATE "/g), 0, "o faturamento só lê (a única gravação é a auditoria da consulta)");

  // Controle negativo local: o mesmo literal numa chamada de escrita do ledger volta a contar.
  const core = FILES.get(SETTLEMENT_CORE)!;
  const writer = core.replace(/receiptLines\.push(?=\(\{\s*chargeId: charge\.id,\s*kind: "ADJUSTMENT")/, "unit.charges.createManualCharge");
  assert.notEqual(writer, core);
  assert.equal(adjustmentSites(SETTLEMENT_CORE, writer), 1);
});

// ------------------------------------------------------------------------------------------------- C-3

test("T04C-15 C-3 — forma de chamada fecha os três pontos (Emenda 4 V2)", () => {
  // createManualCharge({ : 2 na memória + 1 no serviço + 2 no impound-memória (entrada e anulação de repetido) + 1 no
  // impound-banco (B-GRV-PROCESSO-ENTRADA-REENVIO F2). O repetido passa pela guarda fiscal do próprio createManualCharge.
  // B-GRV-DESCONTO-PARCIAL F2: o ajuste mantido chama createManualCharge também no accrueDailyCharge dos dois repos
  // (memória 2 → 3; prisma 0 → 1).
  assert.deepEqual(tally(/createManualCharge\(\{/g), {
    [CH_MEMORY]: 3,
    [CH_PRISMA]: 1,
    [CH_SERVICE]: 1,
    "src/modules/impound/impound.repository.ts": 2,
    [IMP_PRISMA]: 1,
  });
  // A reconciliação zero fica no serviço; balcão e on-line dividem a escrita monetária no miolo.
  assert.deepEqual(tallyOutside(/\.settleProcess\(/g, [CH_PRISMA, CH_MEMORY]), {
    [CH_SERVICE]: 1,
    "src/modules/charging/charge.settlement-core.ts": 1,
    "src/modules/auction/auction-accounting.service.ts": 1,
  });
  // A prestação do leiloeiro quita pelo mesmo ato, sem estornar diária: a lista de estornos nasce vazia.
  assert.match(FILES.get("src/modules/auction/auction-accounting.service.ts")!, /\.settleProcess\(\{[^}]*origin: "auctioneer"[^}]*estornos: \[\]/);
  // .reverseDailyCharges( fora de charge*.repository.ts: o chamador reconcileDailyAccrual e, desde
  // B-LEG-M03-CONFERENCIA-PERIODO F2, a correção da conferência do sistema antigo. Ela não grava estorno próprio: passa pela
  // mesma função, que confere o rito fiscal (D7_ENTRY_CORRECTION) antes da 1ª escrita.
  // L0A também estorna as diárias posteriores ao leilão, após a guarda fiscal de reverseAuctionDailies.
  assert.deepEqual(tallyOutside(/\.reverseDailyCharges\(/g, [CH_PRISMA, CH_MEMORY]), {
    "src/modules/auction/auction.repository.ts": 1,
    [CH_SERVICE]: 1,
    "src/modules/release/legacy-billed-period-check-prisma.repository.ts": 1,
  });
});

// ------------------------------------------------------------------------------------------------- C-4

// No corpo de cada método, o marcador D7 aparece ANTES da 1ª escrita. A âncora de escrita de cada método é
// específica: remove o marcador (M41/M44/M46) e a contagem cai a zero; movê-lo para depois da escrita inverte
// a ordem e deixa o censo vermelho.
const ORDER = [
  { file: CH_PRISMA, method: "async createManualCharge(", marker: "D7_MANUAL_NEGATIVE_ADJUSTMENT", write: ".processCharge.create({" },
  { file: CH_PRISMA, method: "async reverseDailyCharges(", marker: "D7_ENTRY_CORRECTION", write: ".processCharge.create({" },
  { file: CH_MEMORY, method: "async createManualCharge(", marker: "D7_MEMORY_NEGATIVE_ADJUSTMENT", write: "this.charges.push(charge)" },
  { file: "src/modules/release/release-prisma.repository.ts", method: "async revertReleaseAtomic(", marker: "D7_RELEASE_REVERT", write: "INSERT INTO release_authority_reversals" },
  { file: "src/modules/release/release.repository.ts", method: "async revertReleaseAtomic(", marker: "D7_RELEASE_REVERT", write: "this.reversals.push({" },
  // B-LEG-M03-08a — estorno da quitação. A âncora é a PRIMEIRA escrita do ato: o contra-lançamento no caixa, com a
  // devolução ao título na mesma chamada. Cancelar o título, reabrir as cobranças e gravar o estorno vêm depois dela.
  { file: "src/modules/charging/charge.settlement-reversal.ts", method: "async function runSettlementReversalInUnit(", marker: "D7_SETTLEMENT_UNDO", write: "reverseSettlementEntry(unit.fin, {" },
] as const;

test("T04C-15 C-4 — cada marcador D7 aparece exatamente uma vez no seu arquivo", () => {
  for (const item of ORDER) {
    const text = FILES.get(item.file);
    assert.ok(text, `censo D7: ${item.file} não rastreado em src/scripts`);
    assert.equal(
      count(text, new RegExp(item.marker, "g")),
      1,
      `O marcador ${item.marker} tem de aparecer exatamente 1 vez em ${item.file}; ` +
        "escritor de estorno sem guarda (guard removido/inócua) deixa o censo vermelho.",
    );
  }
});

test("T04C-15 C-4 — o marcador fica antes da 1ª escrita do método (guarda efetiva, não depois)", () => {
  for (const item of ORDER) {
    const text = FILES.get(item.file)!;
    const start = text.indexOf(item.method);
    assert.notEqual(start, -1, `método ${item.method} não achado em ${item.file}`);
    const body = text.slice(start);
    const markerAt = body.indexOf(item.marker);
    assert.notEqual(markerAt, -1, `marcador ${item.marker} fora do ser do método ${item.method} em ${item.file}`);
    const writeAt = body.indexOf(item.write);
    assert.notEqual(writeAt, -1, `âncora de escrita ${item.write} não achada após ${item.method} em ${item.file}`);
    assert.ok(
      markerAt < writeAt,
      `A guarda ${item.marker} tem de vir ANTES de ${item.write} em ${item.file} (hoje: ${markerAt} vs ${writeAt}).`,
    );
  }
});

test("T04C-15 C-4 — balcão e on-line verificam o rito na preparação compartilhada antes do ato", () => {
  const charging = FILES.get(CH_SERVICE)!;
  const online = FILES.get("src/modules/impound-payments/impound-payment.online-apply.ts")!;
  const preparationStart = charging.indexOf("export async function prepareSettlementInUnit(");
  const manualStart = charging.indexOf("async function runManualSettlementInUnit(");
  const onlineStart = online.indexOf("async function applyUnderLocks(");
  assert.ok(preparationStart >= 0 && manualStart > preparationStart && onlineStart >= 0);
  const preparation = charging.slice(preparationStart, manualStart);
  const manual = charging.slice(manualStart);
  const automatic = online.slice(onlineStart);
  assert.equal(count(charging, /D7_SETTLE_REVERSAL/g), 1);
  assert.match(preparation, /if \(estornosLiquidos\.length > 0\) await unit\.assertFiscalRitoBeforeReversal\(tenantId, processId\); \/\/ D7_SETTLE_REVERSAL/);
  for (const { body, write } of [
    { body: manual, write: "settleProcess({" },
    { body: manual, write: "postSettlementMoneyInUnit(unit, {" },
    { body: automatic, write: "recordOnlineSettlementInUnit(unit, {" },
  ]) {
    const prepare = body.indexOf("await prepareSettlementInUnit(");
    assert.ok(prepare >= 0 && body.indexOf(write) > prepare, write);
  }
});

test("T04C-15 — os três marcadores de cobrança aparecem uma única vez em todo o src (A04C-16)", () => {
  for (const marker of ["D7_MANUAL_NEGATIVE_ADJUSTMENT", "D7_ENTRY_CORRECTION", "D7_MEMORY_NEGATIVE_ADJUSTMENT"]) {
    const total = [...FILES.values()].reduce((sum, text) => sum + count(text, new RegExp(marker, "g")), 0);
    assert.equal(total, 1, `o marcador ${marker} tem de aparecer exatamente 1 vez em src; achou ${total}`);
  }
});

// ------------------------------------------------------------------------------------------------- C-5

test("T04C-15 C-5 — as recusas de ADJUSTMENT que sustentam 'não grava negativo' seguem presentes", () => {
  assert.deepEqual(tally(/adjustment_not_allowed_on_create/g), { [IMP_SERVICE]: 1 });
  const entry = tally(/Entry items must be REMOVAL or ADDITIONAL\./g);
  assert.deepEqual(entry, { [CH_SERVICE]: 2 });
  const catalog = tally(/A charge with a catalog item must be REMOVAL or ADDITIONAL\./g);
  assert.deepEqual(catalog, { [CH_SERVICE]: 1 });
});

// ------------------------------------------------------------------------------------------------- C-6

test("T04C-15 C-6 — um só texto de consulta D7 em src (o guard) e guarda obrigatória na cobrança", () => {
  const liveOnly: string[] = [];
  for (const [file, text] of FILES) {
    if (file.startsWith("src/") && text.includes("// D7_LIVE_ONLY")) liveOnly.push(file);
  }
  assert.deepEqual(liveOnly, [GUARD]);
  // `fiscalRito?` (chamada opcional de guarda) tem de ser zero em charging: a guarda é obrigatória.
  const optional: string[] = [];
  for (const [file, text] of FILES) {
    if (file.startsWith("src/modules/charging/") && text.includes("fiscalRito?")) optional.push(file);
  }
  assert.deepEqual(optional, [], "censo D7: chamador opcionaliza a guarda fiscal (`fiscalRito?`) em src/modules/charging");
});
