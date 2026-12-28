import assert from "node:assert/strict";
import test from "node:test";

import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";
import {
  screenOperationPairErrors,
  type ResolvedScreenOperationCall,
  type ScreenOperationPairException,
} from "./helpers/screen-operation-pairs.js";

const inspection: ResolvedScreenOperationCall = {
  screenId: "patios.processDetail",
  method: "GET",
  routeTemplate: "/api/v1/impound-processes/:processId/inspection",
  sourceFile: "frontend/src/modules/patios/processes/processes.service.ts",
};

const freeOperation: ResolvedScreenOperationCall = {
  screenId: "platform.health",
  method: "GET",
  routeTemplate: "/api/v1/health/ready",
  sourceFile: "frontend/src/modules/platform/platform-health.service.ts",
};

const literalOperation: ResolvedScreenOperationCall = {
  ...inspection,
  routeTemplate: "/api/v1/impound-processes/branch-options",
};

const pairException: ScreenOperationPairException = {
  ...literalOperation,
  reason: "Motivo da exceção na fixture de teste.",
};

test("T-TOP-05 aceita a vistoria ligada ao dossiê no registro real", () => {
  assert.deepEqual(screenOperationPairErrors([inspection], []), []);
});

test("T-TOP-05 aponta tela, operação e arquivo da vistoria sem o par do dossiê", () => {
  const errors = screenOperationPairErrors([inspection], [], (method, routeTemplate) =>
    screensForOperation(method, routeTemplate, { routeTemplate: true })
      .filter((screen) => screen.id !== inspection.screenId),
  );

  assert.deepEqual(errors, [
    "Ligação de tela ausente: patios.processDetail · GET /api/v1/impound-processes/:processId/inspection · frontend/src/modules/patios/processes/processes.service.ts",
  ]);
});

test("T-TOP-05 aceita uma operação livre sem exceção", () => {
  assert.deepEqual(screenOperationPairErrors([freeOperation], []), []);
});

test("T-TOP-05 compara o molde literal e aceita apenas a exceção nominal com motivo", () => {
  assert.deepEqual(screenOperationPairErrors([literalOperation], []), [
    "Ligação de tela ausente: patios.processDetail · GET /api/v1/impound-processes/branch-options · frontend/src/modules/patios/processes/processes.service.ts",
  ]);
  assert.deepEqual(screenOperationPairErrors([literalOperation], [pairException]), []);

  const otherFile = { ...literalOperation, sourceFile: "frontend/src/outro-arquivo.ts" };
  assert.deepEqual(screenOperationPairErrors([otherFile], [pairException]), [
    "Ligação de tela ausente: patios.processDetail · GET /api/v1/impound-processes/branch-options · frontend/src/outro-arquivo.ts",
    "Exceção sem uso: patios.processDetail · GET /api/v1/impound-processes/branch-options · frontend/src/modules/patios/processes/processes.service.ts",
  ]);
});

test("T-TOP-05 rejeita exceção nominal com motivo em branco", () => {
  assert.deepEqual(screenOperationPairErrors([literalOperation], [{ ...pairException, reason: " " }]), [
    "Exceção sem motivo: patios.processDetail · GET /api/v1/impound-processes/branch-options · frontend/src/modules/patios/processes/processes.service.ts",
  ]);
});

test("T-TOP-05 aponta exceção vencida quando a ligação já existe", () => {
  const expiredException = { ...inspection, reason: pairException.reason };
  assert.deepEqual(screenOperationPairErrors([inspection], [expiredException]), [
    "Exceção sem uso: patios.processDetail · GET /api/v1/impound-processes/:processId/inspection · frontend/src/modules/patios/processes/processes.service.ts",
  ]);
});
