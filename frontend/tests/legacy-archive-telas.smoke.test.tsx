import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { LegacyArchiveDetail } from "../src/modules/legacy-archive/components/LegacyArchiveDetail";
import { LegacyHoldsTable } from "../src/modules/legacy-archive/components/LegacyHoldsTable";
import type { LegacyArchiveRecord, LegacyImportIssue } from "../src/modules/legacy-archive/legacy-archive.types";

// B-LEG-M14-08 — T6 (área de espera) e detalhe da T1/T4/T8, renderizados (SSR, padrão de `b-san3-24-cheques.smoke`).
// A T6 abre o detalhe logo abaixo da linha e só nele ficam as ações de decisão; sem o detalhe renderizado a decisão
// não existe na tela. Os rótulos são PT-BR (nunca o código interno) e o instante do ERP sai na hora de São Paulo.

function issue(over: Partial<LegacyImportIssue> = {}): LegacyImportIssue {
  return {
    id: "iss-1",
    importBatchId: "lote-1",
    sourceTable: "veiculos",
    issueCode: "DATE_IMPOSSIBLE",
    severity: "blocking",
    state: "open",
    reason: "placa_fora_do_formato",
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: "2026-11-01T12:00:00.000Z",
    ...over,
  };
}

function holdsHtml(expandedId: string | null, canResolve: boolean, issues: readonly LegacyImportIssue[] = [issue()]): string {
  return renderToStaticMarkup(
    <LegacyHoldsTable issues={issues} expandedId={expandedId} onToggle={() => undefined} canResolve={canResolve} onDecide={() => undefined} />,
  );
}

test("T6: linha aberta mostra o detalhe embaixo com as ações para quem pode decidir", () => {
  const html = holdsHtml("iss-1", true);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /Placa fora do formato/);
  assert.doesNotMatch(html, /Referência de origem/);
  assert.match(html, /Data impossível/);
  assert.doesNotMatch(html, /DATE_IMPOSSIBLE/);
  assert.match(html, />Aceitar no arquivo</);
  assert.match(html, />Resolver</);
  assert.match(html, /01\/11\/2026,? 09:00:00/); // 12:00 UTC = 09:00 em São Paulo
});

test("T6: sem a permissão de decidir, o detalhe abre mas sem ações", () => {
  const html = holdsHtml("iss-1", false);
  assert.match(html, /Placa fora do formato/);
  assert.doesNotMatch(html, />Resolver</);
  assert.doesNotMatch(html, />Aceitar no arquivo</);
});

test("T6: pendência já decidida não oferece decisão de novo", () => {
  const html = holdsHtml("iss-1", true, [issue({ state: "resolved", resolutionNote: "Corrigida na origem", resolvedAt: "2026-11-02T15:30:00.000Z" })]);
  assert.match(html, /Corrigida na origem/);
  assert.match(html, />Resolvida</);
  assert.doesNotMatch(html, />Resolver</);
});

test("T6: linha fechada não renderiza detalhe; um detalhe por vez", () => {
  const closed = holdsHtml(null, true);
  assert.doesNotMatch(closed, /Criada em/);
  assert.doesNotMatch(closed, /aria-expanded="true"/);
  const two = holdsHtml("iss-2", true, [issue(), issue({ id: "iss-2", createdAt: "2026-11-03T18:00:00.000Z" })]);
  assert.equal(two.match(/Criada em/g)?.length, 1);
  assert.equal(two.match(/aria-expanded="true"/g)?.length, 1);
  assert.match(two, /03\/11\/2026,? 15:00:00/);
});

test("T1/T4/T8: o detalhe mostra rótulos PT-BR, nunca o código interno", () => {
  const record: LegacyArchiveRecord = {
    id: "rec-1",
    sourceTable: "log",
    recordClass: "work",
    periodState: "closed",
    businessDate: "2019-05-10T00:00:00.000Z",
    payloadSchemaVersion: "1",
    payload: { campo: "valor" },
    importedAt: "2026-11-01T12:00:00.000Z",
  };
  const html = renderToStaticMarkup(<LegacyArchiveDetail record={record} />);
  assert.match(html, /Em trabalho/);
  assert.match(html, /Fechado/);
  assert.doesNotMatch(html, />work</);
  assert.doesNotMatch(html, />closed</);
  assert.doesNotMatch(html, /esquema/);
  assert.doesNotMatch(html, /rec-1/); // identificador interno fora da tela
  assert.match(html, /01\/11\/2026,? 09:00:00/);
});

test("T-15: motivos da carga conhecidos e desconhecidos aparecem em português na lista e no detalhe", () => {
  const known = holdsHtml("iss-1", true, [issue({ reason: "marca_exclusao_indefinida" })]);
  assert.match(known, /title="Marca de exclusão a conferir"/);
  assert.match(known, />Marca de exclusão a conferir</);
  assert.doesNotMatch(known, /marca_exclusao_indefinida/);
  const unknown = holdsHtml("iss-1", true, [issue({ reason: "codigo_interno_desconhecido" })]);
  assert.match(unknown, /title="Motivo a conferir"/);
  assert.match(unknown, />Motivo a conferir</);
  assert.doesNotMatch(unknown, /codigo_interno_desconhecido/);
  const excluded = holdsHtml("iss-1", true, [issue({ reason: "excluido_no_antigo;dinheiro_recebido;cobranca_aberta" })]);
  assert.match(excluded, /Excluído no sistema antigo/);
  assert.match(excluded, /Dinheiro recebido/);
  assert.match(excluded, /Cobrança em aberto/);
  assert.doesNotMatch(excluded, /excluido_no_antigo|dinheiro_recebido|cobranca_aberta/);
});

test("continuação: motivo legível de outra origem continua disponível", () => {
  const html = holdsHtml("iss-1", true, [issue({ sourceTable: "cidades", reason: "Confira a grafia no catálogo oficial." })]);
  assert.match(html, /Confira a grafia no catálogo oficial\./);
});

test("continuação: registro de veículo excluído apresenta situação no arquivo", () => {
  const record: LegacyArchiveRecord = { id: "rec-2", sourceTable: "veiculos", recordClass: "historical", periodState: "historical", businessDate: null, payloadSchemaVersion: "1", payload: { ve_apagado: "S" }, importedAt: "2026-11-01T12:00:00.000Z" };
  const html = renderToStaticMarkup(<LegacyArchiveDetail record={record} />);
  assert.match(html, /Excluído no sistema antigo/);
});
