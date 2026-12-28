import assert from "node:assert/strict";
import test from "node:test";
import { classifyConfirmedCteTransportRoute } from "../src/modules/fiscal/fiscal-document.types.js";
import { parseCteIssueBody } from "../src/modules/fiscal/fiscal-document.validators.js";

const valid = {
  recipientRole: "OWNER",
  client_action_id: "action-123",
  origin: { city: "Campinas", uf: "SP", ibge: "3509502" },
  destination: { city: "Curitiba", uf: "PR", ibge: "4106902" },
};

test("T-03 classifica pelo IBGE confirmado, não pela grafia da cidade", () => {
  const sameMunicipality = parseCteIssueBody({
    ...valid,
    destination: { city: "CAMPINAS", uf: "SP", ibge: valid.origin.ibge },
  });
  assert.equal(classifyConfirmedCteTransportRoute(sameMunicipality.origin, sameMunicipality.destination), "NFSE");

  const namesakes = parseCteIssueBody({
    ...valid,
    origin: { city: "Bom Jesus", uf: "PI", ibge: "2201908" },
    destination: { city: "Bom Jesus", uf: "RS", ibge: "4302502" },
  });
  assert.equal(classifyConfirmedCteTransportRoute(namesakes.origin, namesakes.destination), "CTE");
});

test("T-03 preserva trajeto e ignora valores e identidade externos", () => {
  assert.deepEqual(parseCteIssueBody({ ...valid, amount: 10, totalAmount: 10, tenantId: "externo", issuer: "externo" }), {
    recipientRole: "OWNER", clientActionId: "action-123", origin: valid.origin, destination: valid.destination,
  });
});

test("T-03 rejeita campos de trajeto incompletos ou inválidos sem eco", () => {
  for (const endpoint of ["origin", "destination"] as const) {
    for (const [field, value] of [["city", ""], ["uf", "XX"], ["ibge", "123456"]] as const) {
      const body = { ...valid, [endpoint]: { ...valid[endpoint], [field]: value } };
      assert.throws(() => parseCteIssueBody(body), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(`${endpoint}\\.${field}`));
        if (value) assert.ok(!error.message.includes(value));
        assert.equal((error as Error & { statusCode: number }).statusCode, 422);
        return true;
      });
    }
  }
});

test("T-03 valida papel e chave da ação", () => {
  assert.throws(() => parseCteIssueBody({ ...valid, recipientRole: "OTHER" }), /recipientRole/);
  assert.throws(() => parseCteIssueBody({ ...valid, client_action_id: "short" }), /client_action_id/);
});
