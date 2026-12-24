import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { adaptAuctionView } from "../src/modules/patios/auction/auction.adapter";
import { AuctionStatePanel } from "../src/modules/patios/auction/components/AuctionStatePanel";
import { PainelPatiosView } from "../src/modules/patios/dashboard/components/PainelPatiosView";
import { adaptPatiosDashboardSummary } from "../src/modules/patios/dashboard/dashboard.adapter";
import { CascataTable } from "../src/modules/patios/settlement/components/CascataTable";
import { SaldoCiclo } from "../src/modules/patios/settlement/components/SaldoCiclo";
import { adaptSettlementView } from "../src/modules/patios/settlement/settlement.adapter";

// B-GRV-LEILAO-VALOR-SEM-PERMISSAO — quem não vê dinheiro recebe o corpo SEM as chaves de valor. A tela não pode ler a
// falta como R$ 0,00, deixar coluna vazia nem afirmar que não há saldo; quem vê continua com tudo.

const MONEY = /R\$|0,00/;
const settlement = { id: "s1", processId: "p1", soldRound: 1, currency: "BRL", status: "DISTRIBUTED", statusLabel: "Distribuído", ownerClaimExpiresAt: "2099-01-01T00:00:00.000Z" };
const tiers = [
  { id: "a1", orderSeq: 1, beneficiaryKind: "AUCTION_COST", beneficiaryLabel: "Custeio do leilão" },
  { id: "a2", orderSeq: 2, beneficiaryKind: "OWNER_BALANCE", beneficiaryLabel: "Saldo ao proprietário" },
];
const blind = adaptSettlementView({ data: { settlement, allocations: tiers } })!;
const full = adaptSettlementView({
  data: {
    settlement: { ...settlement, hammerAmount: "8500.00", ownerBalanceAmount: "6500.00", shortfallAmount: "0.00" },
    allocations: tiers.map((tier, index) => ({ ...tier, amount: ["2000.00", "6500.00"][index], claimAmount: index ? null : "2000.00" })),
  },
})!;
const cycle = (view: typeof blind) => renderToString(<SaldoCiclo settlement={view.settlement} canTransition busy={false} error={null} onClaim={() => {}} onRevert={() => {}} />);

test("cascata sem valores: a ordem fica; colunas, soma e R$ 0,00 não existem", () => {
  const html = renderToString(<CascataTable settlement={blind.settlement} allocations={blind.allocations} />);
  assert.match(html, /Custeio do leilão/);
  assert.match(html, /Valor não disponível para o seu perfil/);
  assert.doesNotMatch(html, MONEY);
  assert.doesNotMatch(html, /Reclamado|Alocado|Σ/);
  assert.equal(html.match(/<th[ >]/g)?.length, 2);

  const seen = renderToString(<CascataTable settlement={full.settlement} allocations={full.allocations} />);
  assert.match(seen, /Reclamado.*Alocado.*2\.000,00.*6\.500,00.*Σ das alocações.*8\.500,00/s);
  assert.doesNotMatch(seen, /Valor não disponível/);
});

test("saldo sem valores: o ato continua disponível e a tela não inventa que não há saldo", () => {
  const html = cycle(blind);
  assert.doesNotMatch(html, MONEY);
  assert.doesNotMatch(html, /Sem saldo ao proprietário|consumiu/);
  assert.match(html, /Valor não disponível para o seu perfil/);
  assert.doesNotMatch(/<button[^>]*aria-label="Registrar retirada do saldo pelo proprietário"[^>]*>/.exec(html)![0], /disabled/);
  assert.match(cycle(full), /Há saldo de R\$\s6\.500,00 a restituir/);
});

test("rodada arrematada: sem valor fica o arrematante, nunca um arremate vazio", () => {
  const panel = (extra: object) => {
    const view = adaptAuctionView({ data: { status: "AUCTION_CLOSED", strikeCount: 0, maxAttempts: 2 }, attempts: [{ id: "t1", processId: "p1", roundNumber: 1, outcome: "SOLD", outcomeLabel: "Arrematado", winnerRef: "AR…TE", ...extra }], edicts: [] })!;
    return renderToString(<AuctionStatePanel view={view} status="AUCTION_CLOSED" statusLabel="Leilão encerrado" canAppraise={false} />);
  };
  assert.match(panel({}), /arrematante AR…TE/);
  assert.doesNotMatch(panel({}), /Arremate:/);
  assert.match(panel({ soldAmount: "5000.00" }), /Arremate: R\$\s5\.000,00 · arrematante AR…TE/);
});

test("painel de pátios sem receita: sem o cartão e sem o quadro; com receita, os dois", () => {
  const body = { occupancy: [], totalProcesses: 3, processesByPhase: {}, openLots: 2, deadlineAlerts: [] };
  const render = (extra: object) => renderToString(
    <MemoryRouter>
      <PainelPatiosView summary={adaptPatiosDashboardSummary({ data: { ...body, ...extra } })} loading={false} error={null} denied={false} stale={false} updatedAt={null} onReload={() => {}} />
    </MemoryRouter>,
  );
  const html = render({});
  assert.match(html, /Lotes abertos/);
  assert.doesNotMatch(html, /[Aa]rrecadação/);
  assert.doesNotMatch(html, MONEY);
  const seen = render({ auctionRevenue: { currentMonthTotal: "0.00", grandTotal: "9000.00", byBeneficiary: [] } });
  assert.match(seen, /Arrecadação do mês.*9\.000,00.*Arrecadação de leilão por beneficiário/s);
});
