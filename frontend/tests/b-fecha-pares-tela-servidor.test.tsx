import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { newActionId } from "../src/lib/action-id";
import type { FinancialAccount } from "../src/modules/finance/accounts/financial-accounts.types";
import { EditTitleForm } from "../src/modules/finance/entries/components/EditTitleForm";
import type { FinancialTitle } from "../src/modules/finance/titles/financial-titles.types";

// B-FECHA-PARES-TELA-SERVIDOR — o que a tela manda é o que o servidor aceita.

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? sources(file) : /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

test("a chave de reenvio é UUID também onde o navegador não tem randomUUID", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
  const real = globalThis.crypto;
  try {
    for (const value of [{ getRandomValues: real.getRandomValues.bind(real) }, undefined]) {
      Object.defineProperty(globalThis, "crypto", { value, configurable: true });
      const keys = Array.from({ length: 50 }, () => newActionId());
      for (const key of keys) assert.match(key, UUID_V4);
      assert.equal(new Set(keys).size, keys.length);
    }
  } finally {
    Object.defineProperty(globalThis, "crypto", original);
  }
  assert.match(newActionId(), UUID_V4);
});

test("nenhuma tela monta a chave de reenvio com relógio e sorteio", () => {
  const found = sources(SRC)
    .filter((file) => /Date\.now\(\)[^\n]*Math\.random\(\)/.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(SRC, file));
  assert.deepEqual(found, []);
});

const ACCOUNTS = [{ id: "acc-1", name: "Conta principal", active: true }] as unknown as FinancialAccount[];

function form(accountId: string | null): string {
  const title = {
    id: "t-1", direction: "receivable", partyName: "Cliente", document: null, category: null, description: null,
    amount: 10, dueDate: "2026-10-10", accountId,
  } as unknown as FinancialTitle;
  return renderToStaticMarkup(
    <EditTitleForm title={title} accounts={ACCOUNTS} updateTitle={async () => title} onDone={() => undefined} onClose={() => undefined} />,
  );
}

test("título com conta não oferece Sem conta, que o servidor recusa; o antigo sem conta oferece", () => {
  assert.doesNotMatch(form("acc-1"), /Sem conta/);
  assert.match(form("acc-1"), /Conta principal/);
  assert.match(form(null), /Sem conta/);
});
