import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// d15marg · etapa 3 · D-DONO-2912-TAXA-DA-PLATAFORMA-SO-PELO-STRIPE. Prova que a baixa no BALCAO
// (quitacao manual) nunca soma margem nem exige percentual cadastrado, mesmo com taxa ATIVA:
//   (a) o gatilho payout_charge_facts so le impound_payment_intents (internet) e usa margem 0 sem taxa ativa;
//   (b) a quitacao manual (charge/settle) nao referencia fonte de margem nenhuma;
//   (c) impound_manual_settlements nao tem coluna de margem (o recebido e exatamente a divida).

const marginTriggerSql = readFileSync(new URL(
  "../prisma/migrations/20270111000000_leg_m05_02_payout_charge_facts_margin_share_rate/migration.sql",
  import.meta.url,
), "utf8").replaceAll("\r\n", "\n");

const settleSources = [
  "src/modules/charging/charge.service.ts",
  "src/modules/charging/charge.settlement-core.ts",
  "src/modules/charging/charge.validators.ts",
  "src/modules/charging/charge.settlement-reversal.ts",
].map((p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8")).join("\n");

const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("T-3 · gatilho de fatos le a fonte unica e devolve margem 0 sem taxa vigente", () => {
  const facts = marginTriggerSql.match(/CREATE OR REPLACE FUNCTION "payout_charge_facts"\([\s\S]*?\$\$;/)?.[0];
  assert.ok(facts, "gatilho payout_charge_facts presente");
  // Fonte unica = platform_payout_share_rates (d15din), nunca a tabela antiga de regras de margem.
  assert.ok(facts.includes('FROM "platform_payout_share_rates" s'), "le a taxa ativa da fonte unica");
  assert.ok(facts.includes('platform_margin_amount'), "devolve platform_margin_amount");
  assert.ok(facts.includes('ROUND(source_intent."amount" * COALESCE(margin_rate, 0) / 100, 2)'), "margem 0 sem taxa vigente (COALESCE 0)");
  // Recusa cobranca inventada: taxa ausente => 0; nunca inventa centavos.
  assert.ok(facts.includes("platform_margin_ambiguous"), "duas taxas elegiveis recusam");
});

test("T-3 · quitacao manual no balcao nao referencia margem nem a fonte de taxa", () => {
  for (const token of ["platform_payout_share_rates", "payout_charge_facts", "platformMargin", "calculatePlatformMarginCents", "platform_margin"]) {
    assert.ok(!settleSources.includes(token), "settle nao pode referencear: " + token);
  }
});

test("T-3 · recibo da baixa manual nao tem linha de margem (o recebido e exatamente a divida)", () => {
  const model = schema.match(/^model ImpoundManualSettlement \{([\s\S]*?)\n\}/m)?.[1];
  assert.ok(model, "modelo ImpoundManualSettlement presente");
  assert.doesNotMatch(model, /\bmargin\w*\s+/, "sem coluna de margem no recibo manual");
  assert.match(model, /payment_method\s+String/);
  assert.match(model, /amount\s+Decimal[^\n]*valor REALMENTE recebido/, "amount = valor recebido");
});

test("T-3 · o gatilho de fatos le so intencoes de internet, nunca a quitacao de balcao", () => {
  assert.ok(marginTriggerSql.includes('FROM "impound_payment_intents" i'), "le impound_payment_intents");
  assert.doesNotMatch(marginTriggerSql, /impound_manual_settlements/, "nao le a quitacao de balcao");
});