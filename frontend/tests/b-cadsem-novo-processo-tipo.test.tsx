import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

// F21 (CA-F21-1) — o processo aberto pela tela nasce com tipo de veículo: sem "Definir depois", envio barrado com a
// mensagem no campo, e a recusa do servidor (`vehicle_type_required`) volta ao passo do campo.

import { NovoProcessoModal } from "../src/modules/patios/processes/components/NovoProcessoModal";
import {
  describeProcessCreateFailure,
  firstStepWithError,
  validateProcessCreate,
} from "../src/modules/patios/processes/processes.adapter";
import { buildProcessCreateBody } from "../src/modules/patios/processes/processes.service";

const complete = {
  profileId: "11111111-1111-4111-8111-111111111111",
  originAuthority: "Autoridade Municipal",
  yardId: "22222222-2222-4222-8222-222222222222",
  ownerName: "Proprietário Sintético",
  vehiclePlate: "ABC1D23",
  vehicleTypeId: "55555555-5555-4555-8555-555555555555",
  vehicleBrand: "Fabricante",
  vehicleModel: "Modelo",
  vehicleColor: "Cor",
  removalDocumentNumber: "REM-001",
} as const;

test("F21: sem tipo de veículo a tela não envia e aponta o campo no passo 1", () => {
  const errors = validateProcessCreate({ ...complete, vehicleTypeId: undefined });
  assert.deepEqual(errors, [{ field: "vehicleTypeId", message: "Informe o tipo de veículo." }]);
  assert.equal(firstStepWithError(errors), 0);
  assert.deepEqual(validateProcessCreate(complete), []);
  assert.equal(buildProcessCreateBody(complete).vehicle_type_id, complete.vehicleTypeId);
});

test("F21: o campo é obrigatório e não oferece deixar para depois", () => {
  const html = renderToString(<NovoProcessoModal context={{}} onClose={() => undefined} onCreated={() => undefined} />);
  assert.match(html, /Tipo de veículo \*/);
  assert.match(html, /Escolha o tipo/);
  assert.doesNotMatch(html, /Definir depois/);
});

test("F21: a recusa do servidor marca o campo e diz que nada foi gravado", () => {
  const failure = describeProcessCreateFailure({ status: 422, reason: "vehicle_type_required", field: "vehicleTypeId" });
  assert.equal(failure.field, "vehicleTypeId");
  assert.equal(failure.step, 0);
  assert.match(failure.message, /Falta o tipo de veículo\..*Nada foi gravado\./);
});
