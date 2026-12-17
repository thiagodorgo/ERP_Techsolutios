// B-GRV-RELEASE-FAIL-CLOSED — CA-01: dependência de alçada ausente falha fechado (503) antes de qualquer repositório.
// Composição com dublês "fio de disparo": qualquer chamada a repositório, impound, livro de cobrança, pessoas ou leitores
// do termo é registrada. Na main de referência, o retorno anulável do resolvedor seguia sem recorte e chamava o impound.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ReleaseService } from "../src/modules/release/release.service.js";
import { ReleaseError } from "../src/modules/release/release.types.js";

type Calls = string[];

function tripwire(label: string, calls: Calls): never {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "then") return undefined;
        return (..._args: unknown[]) => {
          calls.push(`${label}.${String(property)}`);
          throw new Error(`${label}.${String(property)} não deveria ser chamado`);
        };
      },
    },
  ) as never;
}

function buildService(calls: Calls, termReaders: "absent" | "partial"): ReleaseService {
  const readers =
    termReaders === "absent"
      ? undefined
      : ({
          yards: tripwire("termReaders.yards", calls),
          branches: tripwire("termReaders.branches", calls),
          vehicleTypes: tripwire("termReaders.vehicleTypes", calls),
          processParties: tripwire("termReaders.processParties", calls),
          parties: tripwire("termReaders.parties", calls),
          events: tripwire("termReaders.events", calls),
          chargeTermItems: async () => {
            calls.push("termReaders.chargeTermItems");
            throw new Error("termReaders.chargeTermItems não deveria ser chamado");
          },
        } as never);
  return new ReleaseService(
    tripwire("repository", calls),
    tripwire("impound", calls),
    async () => {
      calls.push("chargeState");
      throw new Error("chargeState não deveria ser chamado");
    },
    async () => {
      calls.push("closeDailies");
      throw new Error("closeDailies não deveria ser chamado");
    },
    tripwire("parties", calls),
    readers,
    async () => {
      calls.push("yardExitProof");
      throw new Error("yardExitProof não deveria ser chamado");
    },
  );
}

const isScopeUnavailable = (error: unknown): boolean => {
  assert.ok(error instanceof ReleaseError, `esperado ReleaseError, veio ${String(error)}`);
  assert.equal(error.statusCode, 503);
  assert.equal(error.code, "RELEASE_SCOPE_UNAVAILABLE");
  assert.equal(error.reason, "access_scope_unavailable");
  assert.equal(error.message, "Release access scope is unavailable.");
  return true;
};

test("GRV-REL-01 termReaders/accessScopes ausentes recusam antes de qualquer repositório", async () => {
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const processId = randomUUID();
  const operations: Array<[string, (service: ReleaseService) => Promise<unknown>]> = [
    ["get", (service) => service.get(actor, processId)],
    ["start", (service) => service.start(actor, processId, {})],
    ["setRecipient", (service) => service.setRecipient(actor, processId, { recipient_name: "Fulano", recipient_document: "12345678901", recipient_relationship: "OWNER" })],
    ["setRequirement", (service) => service.setRequirement(actor, processId, { code: "OWNER_ID", satisfied: true })],
    ["approve", (service) => service.approve(actor, processId, { authority_reference: "OF-1" })],
    ["revert", (service) => service.revert(actor, processId, { reason: "Reanálise", reference: "OF-1" })],
    ["consume", (service) => service.consume(actor, processId)],
    ["startForRepair", (service) => service.startForRepair(actor, processId, {})],
    ["returnFromRepair", (service) => service.returnFromRepair(actor, processId)],
  ];

  for (const variant of ["absent", "partial"] as const) {
    for (const [name, run] of operations) {
      const calls: Calls = [];
      await assert.rejects(() => run(buildService(calls, variant)), isScopeUnavailable, `${variant}/${name}`);
      assert.deepEqual(calls, [], `${variant}/${name}: nenhum repositório pode ser chamado (veio ${JSON.stringify(calls)})`);
    }
  }

  // getTerm: sem termReaders o contrato antigo do termo (503 RELEASE_TERM_UNAVAILABLE) permanece; com termReaders
  // parcial (sem accessScopes) a recusa é a de alçada, sem ler o processo nem os leitores do termo.
  const termActor = { ...actor, permissions: ["impound:read", "release:process"] as const };
  const absentCalls: Calls = [];
  await assert.rejects(
    () => buildService(absentCalls, "absent").getTerm(termActor, processId),
    (error: unknown) => error instanceof ReleaseError && error.statusCode === 503 && error.code === "RELEASE_TERM_UNAVAILABLE",
  );
  assert.deepEqual(absentCalls, []);
  const partialCalls: Calls = [];
  await assert.rejects(() => buildService(partialCalls, "partial").getTerm(termActor, processId), isScopeUnavailable);
  assert.deepEqual(partialCalls, [], `getTerm parcial: nenhum repositório (veio ${JSON.stringify(partialCalls)})`);
});
