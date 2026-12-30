import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DossiePrintDocument } from "../src/modules/patios/processes/components/DossiePrintDocument";
import { adaptInspectionResponse } from "../src/modules/patios/processes/processes.adapter";
import type { ProcessDetail } from "../src/modules/patios/processes/processes.types";

test("T-FICHA-07: seis campos da ficha ficam fora do dossiê impresso, mesmo para quem pode vê-los na tela", () => {
  const process: ProcessDetail = {
    id: "00000000-0000-4000-8000-000000000713", vehiclePlate: "SYN7A13", vehicleUnidentified: false,
    yardId: "patio-ficticio", profileId: "perfil-ficticio", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa",
    enteredAt: "2026-12-20T12:00:00Z", frozenAt: null, originAuthority: "Autoridade fictícia",
    custodySeqHead: 1, custodyHashHead: "selo-ficticio", createdAt: "2026-12-20T12:00:00Z", updatedAt: "2026-12-20T12:00:00Z",
  };
  const inspection = adaptInspectionResponse({
    inspection: {
      id: "vistoria-ficticia", processId: process.id, inspectedAt: "2026-12-20T12:00:00Z", completedAt: "2026-12-20T13:00:00Z",
      signatureStatus: "ABSENT", bodyworkState: "lataria-sentinela", doorCount: 9, manufactureYear: 1987,
      plateCondition: "placa-sentinela", fuelType: "combustivel-historico-sentinela", fuelQuantity: "13.7", hasKey: true,
    },
    requiredSets: [], photos: [], complete: true, positions: [], stages: [],
  });
  assert.ok(inspection);
  assert.equal(inspection.inspection.fuelType, "combustivel-historico-sentinela", "o adapter preservou o dado antes da impressão");
  const html = renderToStaticMarkup(<DossiePrintDocument
    context={{ tenantId: "organizacao-ficticia", permissions: ["impound:read", "impound:inspect", "screen:patios:processo:ficha-avaliacao"] }}
    process={process} issuedAt="2026-12-20T14:00:00Z" orgName="Organização fictícia" yardName="Pátio fictício" currentSpot={null}
    inspection={inspection} verify={null} events={[]} statement={null} chargesDenied canReadChecklist={false} checklistRuns={[]} historyItems={[]}
  />);
  assert.match(html, /lataria-sentinela/, "a vistoria corrente está de fato no dossiê");
  assert.doesNotMatch(html, /Ficha de Avaliação|Quantidade de portas|Ano de fabricação|Estado da placa|Tipo de combustível|Quantidade de combustível|Tem chave/);
  assert.doesNotMatch(html, /placa-sentinela|combustivel-historico-sentinela|13[,.]7 litros/);
});
