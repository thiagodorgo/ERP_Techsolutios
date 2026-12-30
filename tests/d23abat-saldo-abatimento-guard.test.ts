import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// GUARDA DE FONTE — d23abat bloco 1: saldo em aberto SEM abatimento.
//
// Fecha o bloco: todo saldo em aberto (amount − paid) no servidor tem de descontar abatement_amount, idealmente
// pela função partilhada titleOpenBalanceCents (recorte) / projectionTitleOpenCents (projeção). Uma soma nova que
// volte a escrever `amount − paidAmount`/`amount − paid_amount` SEM abatimento é dinheiro errado: título quitado
// com abatimento reaparece como saldo em aberto. A guarda varre `src/**/*.ts` (incluindo SQL cru dentro de
// `Prisma.sql`) e reprova toda subexpressão `amount − paid` cuja LINHA não cita abatimento.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");

// O fechamento do período (`sumOpen`) pertence ao bloco irmão feat/d20grave (371614a77), que desconta
// abatement_amount no ramo dele. Enquanto o conserto dele não chega a este ramo, a linha fica allowlistada.
const ALLOWLIST: readonly string[] = [
  "src/modules/financial-period-closes/financial-period-close.snapshot.ts:45",
];

function relative(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...sourceFiles(full));
    else if (entry.endsWith(".ts")) files.push(full);
  }
  return files;
}

// Remove comentários preservando as quebras de linha (a linha reportada continua sendo a linha real).
function withoutComments(content: string): string {
  let out = "";
  let index = 0;
  let state: "code" | "line" | "block" | "quote" | "template" = "code";
  let quoteChar = "";
  while (index < content.length) {
    const ch = content[index]!;
    const next = content[index + 1] ?? "";
    if (state === "code") {
      if (ch === "/" && next === "/") { state = "line"; out += "  "; index += 2; continue; }
      if (ch === "/" && next === "*") { state = "block"; out += "  "; index += 2; continue; }
      if (ch === '"' || ch === "'") { state = "quote"; quoteChar = ch; out += ch; index += 1; continue; }
      if (ch === "`") { state = "template"; out += ch; index += 1; continue; }
      out += ch; index += 1; continue;
    }
    if (state === "line") {
      if (ch === "\n") { state = "code"; out += "\n"; } else out += " ";
      index += 1; continue;
    }
    if (state === "block") {
      if (ch === "*" && next === "/") { state = "code"; out += "  "; index += 2; continue; }
      out += ch === "\n" ? "\n" : " "; index += 1; continue;
    }
    out += ch;
    if (ch === "\\") { out += next; index += 2; continue; }
    if ((state === "quote" && ch === quoteChar) || (state === "template" && ch === "`")) state = "code";
    index += 1;
  }
  return out;
}

// `amount − paid`, com prefixo de membro opcional no paid (row.paidAmount) ou snake (paid_amount). O LHS
// `\bamount\b` NÃO casa o estorno `paid_amount − X` (o "amount" dentro de "paid_amount" não tem fronteira de
// palavra); também não casa `toCents(title.amount) - toCents(title.paidAmount)` porque há `)` entre amount e −.
const OPEN_BALANCE_WITHOUT_ABATEMENT = /\bamount\b\s*-\s*(?:[A-Za-z_][\w$]*\.)?(?:paidAmount|paid_amount)\b/;

test("guarda: nenhuma soma de saldo em aberto (amount − paid) sem abatement_amount fora da allowlist", () => {
  const violations: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const content = withoutComments(readFileSync(file, "utf8"));
    content.split("\n").forEach((line, index) => {
      if (/abatement/i.test(line)) return;
      if (OPEN_BALANCE_WITHOUT_ABATEMENT.test(line)) violations.push(`${relative(file)}:${index + 1}`);
    });
  }
  assert.deepEqual(violations.sort(), [...ALLOWLIST].sort(), "saldo em aberto (amount − paid) sem abatement_amount");
});