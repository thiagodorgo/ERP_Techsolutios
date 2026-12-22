import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { adaptProcessDetailResponse } from "../src/modules/patios/processes/processes.adapter";
import { toProcessBody } from "../src/modules/patios/processes/processes.service";
import { EditarProcessoModal } from "../src/modules/patios/processes/components/EditarProcessoModal";
import { NovoProcessoModal } from "../src/modules/patios/processes/components/NovoProcessoModal";
import type { ProcessDetail } from "../src/modules/patios/processes/processes.types";

// O campo da entrada usa o fuso do computador: fixo em São Paulo, o resultado é o mesmo em qualquer máquina.
process.env.TZ = "America/Sao_Paulo";

const PROCESS: ProcessDetail = {
  id: "550e8400-e29b-41d4-a716-446655440000",
  vehiclePlate: "ABC1D23",
  vehicleChassis: "9BWZZZ374VT004251",
  vehicleRenavam: "00123456789",
  vehicleBrand: "Marca exemplo",
  vehicleModel: "Modelo exemplo",
  vehicleColor: "Azul",
  vehicleYear: 2020,
  vehicleTypeId: "5f1d6ec1-f734-4db6-8165-1588bfece797",
  removalDocumentNumber: "REM-0042",
  driverName: "Motorista de teste",
  ownerName: "Proprietário de teste",
  ownerAddress: { postalCode: "01001000", street: "Praça da Sé", number: "100", complement: null, neighborhood: "Sé", city: "São Paulo", state: "SP", ibge: "3550308" },
  vehicleUnidentified: false,
  unidentifiedReason: null,
  yardId: null,
  profileId: "f1ce8944-1511-4264-b81d-deab75301f89",
  status: "RECEPTION",
  statusLabel: "Recepção",
  enteredAt: "2026-12-01T12:00:00.000Z",
  frozenAt: null,
  originAuthority: "Autoridade Municipal",
  originAgentName: null,
  authorityCaseNumber: "PROC-42",
  incidentReportNumber: null,
  legalBasis: null,
  serviceOrderId: null,
  custodySeqHead: 2,
  custodyHashHead: "hash",
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
};

test("B-LEG-M01-03: adaptador preserva tipo e documento de remoção do contrato REST", () => {
  const adapted = adaptProcessDetailResponse({ data: PROCESS });
  assert.equal(adapted?.vehicleTypeId, PROCESS.vehicleTypeId);
  assert.equal(adapted?.removalDocumentNumber, "REM-0042");
});

test("B-LEG-M01-03 (A4): adaptador preserva motorista, proprietário e endereço do DTO do detalhe", () => {
  const dto = {
    ...PROCESS,
    driverName: "Motorista de teste",
    owner: {
      name: "Proprietário de teste",
      address: { postalCode: "01001000", street: "Praça da Sé", number: "100", complement: null, neighborhood: "Sé", city: "São Paulo", state: "SP", ibge: "3550308" },
    },
  };
  const adapted = adaptProcessDetailResponse({ data: dto });
  assert.equal(adapted?.driverName, "Motorista de teste");
  assert.equal(adapted?.ownerName, "Proprietário de teste");
  assert.equal(adapted?.ownerAddress?.street, "Praça da Sé");
  assert.equal(adapted?.ownerAddress?.ibge, "3550308");
});

test("B-LEG-M01-03: entrada guiada oferece todos os identificadores, tipo e documento", () => {
  const html = renderToString(
    <NovoProcessoModal context={{}} onClose={() => undefined} onCreated={() => undefined} />,
  );
  for (const label of ["Placa", "Chassi", "RENAVAM", "Tipo de veículo", "Documento de remoção", "Motorista", "Nome do proprietário", "CEP", "Logradouro", "Número", "Complemento", "Bairro", "Cidade", "UF", "IBGE", "Fabricante", "Modelo", "Cor", "Ano"]) {
    assert.match(html, new RegExp(label), `${label} está no formulário`);
  }
  assert.match(html, /Buscar CEP/);
});

test("B-LEG-M01-03: correção parte do dossiê e pré-carrega os dados confirmados", () => {
  const html = renderToString(
    <EditarProcessoModal process={PROCESS} context={{}} onClose={() => undefined} onSaved={() => undefined} />,
  );
  assert.match(html, /Corrigir dados do processo/);
  assert.match(html, /value="Azul"/);
  assert.match(html, /value="REM-0042"/);
  assert.match(html, /Motorista/);
  assert.match(html, /value="Motorista de teste"/);
  assert.match(html, /Nome do proprietário/);
  assert.match(html, /value="Proprietário de teste"/);
  assert.match(html, /value="Praça da Sé"/);
  assert.match(html, /Entrada no pátio/);
  assert.match(html, /value="2026-12-01T09:00"/);
  assert.match(html, /Motivo da correção da data/);
  assert.match(html, /Salvar correção/);
});

test("B-LEG-M01-03 (A2): limpar campo de endereço envia string vazia ao servidor", () => {
  const body = toProcessBody({
    ownerName: null,
    ownerAddress: { postalCode: "", complement: "", ibge: "" },
  });
  assert.equal(body.owner_name, null);
  assert.equal(body.owner_postal_code, "");
  assert.equal(body.owner_complement, "");
  assert.equal(body.owner_ibge, "");
});

test("B-LEG-M01-03 (A3): correção não exibe chave técnica de permissão", () => {
  const html = renderToString(
    <EditarProcessoModal process={PROCESS} context={{}} onClose={() => undefined} onSaved={() => undefined} />,
  );
  assert.doesNotMatch(html, /impound:correct_entry_date/);
  assert.match(html, /permissão específica do seu perfil/);
});
