import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { VehicleConnectPanel } from "../src/modules/platform/billing-operations/components/VehicleConnectPanel";
import { VehicleMarginalReport } from "../src/modules/platform/billing-operations/components/VehicleMarginalReport";
import type { VehicleConfiguration, VehicleMarginReport } from "../src/modules/platform/billing-operations/vehicle-collection.service";

Object.assign(globalThis, { React });

test("T-GFIMPROV-STRIPE-TELA · mostra os totais Stripe calculados no servidor", () => {
  const report: VehicleMarginReport = {
    rows: [],
    directRows: [{ receiptRef: "r1", month: "2026-01", yardId: "p1", yardName: "Pátio",
      serviceCents: 10000, processingFeeCents: 100, ratePercent: "2.500000",
      originalMarginCents: 250, adjustmentCents: 0, receivedMarginCents: 0, state: "reconciling" }],
    directScopeTotals: [{ month: null, yardId: null, originalMarginCents: 12345,
      netMarginCents: 12000, receivedMarginCents: 3000, pendingMarginCents: 8000, disputedMarginCents: 1000 }],
  };
  const html = renderToStaticMarkup(<VehicleMarginalReport report={report} organization="Empresa Exemplo" showValues />);
  assert.match(html, /Margem líquida/);
  assert.match(html, /R\$\s120,00/);
  assert.match(html, /R\$\s80,00/);
  assert.match(html, /R\$\s10,00/);
  const hidden = renderToStaticMarkup(<VehicleMarginalReport report={report} organization="Empresa Exemplo" showValues={false} />);
  assert.doesNotMatch(hidden, /Margem líquida|R\$/);
});

test("T-GFIMPROV-CLIENTE · cartões exibem os totais recebidos sem somar linhas no navegador", () => {
  const report: VehicleMarginReport = {
    rows: [{ month: "2026-12", yardId: "p1", count: 1, receivedCents: 10000,
      estimatedMarginCents: 250, charged: false }],
    scopeTotals: [{ month: null, yardId: null, receivedCents: 23456, estimatedMarginCents: 789 }],
  };
  const html = renderToStaticMarkup(<VehicleMarginalReport report={report}
    organization="Empresa Exemplo" showValues />);
  // Linhas e total são deliberadamente diferentes: o cartão tem de consumir o contrato do servidor.
  assert.match(html, /R\$\s234,56/);
  assert.match(html, /R\$\s7,89/);
});

const configuration: VehicleConfiguration = {
  environment: "test", active_rate: null, rate_versions: [], credential: null, binding: null,
  owner_release: false, connection_test_available: false,
  methods: [
    { method: "pix", capable: false, enabled: false }, { method: "boleto", capable: false, enabled: false },
    { method: "credit", capable: false, enabled: false }, { method: "debit", capable: false, enabled: false },
  ],
};

test("T-11 · sem chave, o cadastro do percentual aparece e a cobrança fica desligada", () => {
  const html = renderToStaticMarkup(<VehicleConnectPanel configuration={configuration} tenantId="empresa-a"
    organization="Empresa Exemplo" onEnvironment={() => {}} onReread={() => {}} />);
  assert.match(html, />Novo percentual</);
  assert.match(html, />Desligada</);
  assert.doesNotMatch(html, />Testar conexão<|>Ligar<|[Ss]ócios|[Rr]ateio interno/);
});

test("T-11 · relatório read-only oculta dinheiro sem a permissão correspondente", () => {
  const report: VehicleMarginReport = {
    rows: [{ month: "2026-12", yardId: "p1", yardName: "Pátio Centro", count: 5,
      receivedCents: 12345, estimatedMarginCents: 308, charged: false }],
    directRows: [{ receiptRef: "recibo-1", month: "2026-12", yardId: "p1", yardName: "Pátio Centro",
      serviceCents: 10000, processingFeeCents: 100, ratePercent: "2.500000", originalMarginCents: 250, adjustmentCents: -50, receivedMarginCents: 200, state: "received" }],
  };
  const view = (showValues: boolean) => renderToStaticMarkup(<VehicleMarginalReport report={report}
    organization="Empresa Exemplo" showValues={showValues} />);
  assert.match(view(true), /R\$\s123,45/);
  assert.match(view(true), /Não cobrada/);
  assert.match(view(true), /Margem Stripe/);
  assert.match(view(true), /R\$\s2,00/);
  assert.match(view(false), /Pátio Centro/);
  assert.doesNotMatch(view(false), /R\$|Margem estimada|Margem Stripe|Novo percentual/);
});
