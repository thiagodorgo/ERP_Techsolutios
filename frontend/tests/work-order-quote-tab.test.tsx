import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { QuoteTab, QuoteCard } from "../src/modules/work-orders/components/tabs/QuoteTab";
import type { ServiceQuoteRow } from "../src/modules/registry/service-quotes/service-quotes.types";

// Ω3F-4c — aba Orçamento (front): estados §7 (cabeçalho + carregamento) e gating por permissão
// (Analisar exige service_quotes:approve; Compartilhar exige service_quotes:update).

const ctx = { tenantId: "t1", token: "tok" };

const draftQuote: ServiceQuoteRow = {
  id: "q-1",
  workOrderId: "wo-1",
  customerId: "c-1",
  serviceCatalogId: "svc-1",
  sourceTariffId: null,
  frozenUnitPrice: 250,
  frozenCurrency: "BRL",
  quantity: 2,
  frozenTotal: 500,
  frozenAt: "2026-07-13T00:00:00.000Z",
  priceSource: "tariff",
  status: "draft",
  isActive: true,
  createdAt: "2026-07-13T00:00:00.000Z",
  number: "ORC-000123",
  issuedAt: "2026-07-13T00:00:00.000Z",
  validUntil: "2026-08-13T00:00:00.000Z",
  createdWorkOrderId: null,
  notes: null, vehiclePlate: "ABC1D23", vehicleModel: "Modelo", vehicleColor: "Branca", ownerName: "Pessoa Sintética", yardId: "y-1",
  serviceAddress: "Rua A, 1", serviceCity: null, serviceState: null, serviceZipCode: null, serviceLatitude: null, serviceLongitude: null,
  destinationAddress: "Rua B, 2", destinationCity: null, destinationState: null, destinationZipCode: null, destinationLatitude: null, destinationLongitude: null,
  activationMode: null, version: 1, missingFields: [], rejectionReason: null, rejectedAt: null,
};

test("QuoteTab: cabeçalho + estado de carregamento (§7) no primeiro render (SSR)", () => {
  const html = renderToString(
    <QuoteTab workOrderId="wo-1" context={ctx} permissions={["service_quotes:read"]} />,
  );
  assert.match(html, /Orçamentos da OS/);
  assert.match(html, /Carregando orçamentos/);
});

test("QuoteCard: número, situação PT-BR, validade e total (do backend)", () => {
  const html = renderToString(
    <QuoteCard
      quote={draftQuote}
      items={{ items: [{ id: "i1", serviceQuoteId: "q-1", tariffId: null, priceTableId: null, description: "Guincho pesado", quantity: 2, unitAmount: 250, totalAmount: 500, currency: "BRL", source: "tariff", notes: null }], totalAmount: 500, currency: "BRL" }}
      canApprove={false}
      canUpdate={false}
      busy={false}
      approvedWorkOrderId={null}
      sharePath={null}
      onOpen={() => {}}
      onShare={() => {}}
    />,
  );
  assert.match(html, /ORC-000123/);
  assert.match(html, /Rascunho/);
  assert.match(html, /Validade:/);
  assert.match(html, /500,00/);
  assert.match(html, /Guincho pesado/);
});

test("QuoteCard: 'Analisar' só com service_quotes:approve (e orçamento em rascunho)", () => {
  const withApprove = renderToString(
    <QuoteCard quote={draftQuote} items={null} canApprove canUpdate={false} busy={false} approvedWorkOrderId={null} sharePath={null} onOpen={() => {}} onShare={() => {}} />,
  );
  assert.match(withApprove, /Analisar/);

  const withoutApprove = renderToString(
    <QuoteCard quote={draftQuote} items={null} canApprove={false} canUpdate={false} busy={false} approvedWorkOrderId={null} sharePath={null} onOpen={() => {}} onShare={() => {}} />,
  );
  assert.doesNotMatch(withoutApprove, /Analisar/);

  // Fora do rascunho não há o que decidir, mesmo com permissão: só se vê.
  const approved = renderToString(
    <QuoteCard quote={{ ...draftQuote, status: "approved" }} items={null} canApprove canUpdate={false} busy={false} approvedWorkOrderId={null} sharePath={null} onOpen={() => {}} onShare={() => {}} />,
  );
  assert.doesNotMatch(approved, /Analisar/);
  assert.match(approved, /Ver/);
});

test("QuoteCard: 'Compartilhar' só com service_quotes:update", () => {
  const withShare = renderToString(
    <QuoteCard quote={draftQuote} items={null} canApprove={false} canUpdate busy={false} approvedWorkOrderId={null} sharePath={null} onOpen={() => {}} onShare={() => {}} />,
  );
  assert.match(withShare, /Compartilhar/);

  const withoutShare = renderToString(
    <QuoteCard quote={draftQuote} items={null} canApprove={false} canUpdate={false} busy={false} approvedWorkOrderId={null} sharePath={null} onOpen={() => {}} onShare={() => {}} />,
  );
  assert.doesNotMatch(withoutShare, /Compartilhar/);
});

test("QuoteCard: OS gerada e link de compartilhamento aparecem quando presentes", () => {
  const html = renderToString(
    <QuoteCard quote={draftQuote} items={null} canApprove={false} canUpdate busy={false} approvedWorkOrderId="wo-new-9" sharePath="/orcamentos/compartilhado/abc" onOpen={() => {}} onShare={() => {}} />,
  );
  assert.match(html, /OS gerada/);
  assert.match(html, /wo-new-9/);
  assert.match(html, /\/orcamentos\/compartilhado\/abc/);
  assert.match(html, /Copiar link/);
});

test("QuoteCard: rascunho com falta de dados mostra o selo, e 'Completar dados' só para quem edita", () => {
  const card = (canUpdate: boolean, missingFields: string[]) =>
    renderToString(<QuoteCard quote={{ ...draftQuote, missingFields }} items={null} canApprove canUpdate={canUpdate} busy={false} approvedWorkOrderId={null} sharePath={null} onOpen={() => {}} onShare={() => {}} />);
  assert.match(card(true, ["vehicle_plate"]), /Faltam dados[\s\S]*Completar dados/);
  assert.match(card(false, ["vehicle_plate"]), /Faltam dados/);
  assert.doesNotMatch(card(false, ["vehicle_plate"]), /Completar dados/);
  assert.doesNotMatch(card(true, []), /Faltam dados|Completar dados/);
});

test("[§7] janela da decisão: enquanto relê o orçamento, mostra carregando e nenhum botão de decisão", async () => {
  const { ServiceQuoteApproveDialog } = await import("../src/modules/registry/service-quotes/components/ServiceQuoteApproveDialog");
  const html = renderToString(
    <ServiceQuoteApproveDialog context={ctx} quote={draftQuote} canDecide canEdit onApproved={() => {}} onRejected={() => {}} onComplete={() => {}} onStale={() => {}} onClose={() => {}} />,
  );
  assert.match(html, /Aprovar orçamento/);
  assert.match(html, /Carregando o orçamento/);
  assert.doesNotMatch(html, />Aprovar<|>Recusar</);
  assert.doesNotMatch(html, /\btenant\b/i);
});
