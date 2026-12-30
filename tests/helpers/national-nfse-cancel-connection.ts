import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

import express from "express";

import type { FiscalDocumentRepository } from "../../src/modules/fiscal/fiscal-document.repository.js";
import type { FiscalDocumentService } from "../../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../../src/modules/fiscal/fiscal-document.types.js";
import { createFiscalRouter } from "../../src/modules/fiscal/fiscal.routes.js";
import { NfseDispatchClosedError } from "../../src/modules/fiscal/nfse-issuer.port.js";
import { NationalNfseHttpClient } from "../../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import { NationalNfseIssuer } from "../../src/modules/fiscal/providers/national/national-nfse.issuer.js";
import { createNationalNfseMtlsTransport } from "../../src/modules/fiscal/providers/national/national-nfse.mtls.js";
import { eventoIssuer, signedCancelRequestXml } from "../fixtures/national-nfse-eventos-v102.js";
import { nationalNfseTlsCredential } from "../fixtures/national-nfse-tls-credential.js";

export const cancellationConnections = [
  { name: "fechamento na resolução da credencial", scenario: "resolve" },
  { name: "fechamento na carga mTLS", scenario: "load" },
  { name: "credencial mTLS revogada com canal aberto", scenario: "revoked" },
  { name: "falha antes de concluir a conexão TLS", scenario: "handshake" },
  { name: "conexão TLS aberta e resposta perdida", scenario: "lost" },
] as const;

export async function assertCancellationConnection(
  t: TestContext,
  scenario: typeof cancellationConnections[number]["scenario"],
  document: FiscalDocument,
  repository: FiscalDocumentRepository,
  makeService: (issuer: NationalNfseIssuer) => FiscalDocumentService,
  countActions?: () => Promise<number>,
) {
  t.mock.method(Date, "now", () => Date.parse("2030-01-01"));
  const reason = "Erro na emissao da NFS-e sintetica";
  let scenarioNow = scenario;
  let open = true;
  let resolutions = 0;
  const reconciliationMethods: string[] = [];
  let reconciling = false;
  let attempts = 0;
  let connections = 0;
  const client = new NationalNfseHttpClient(createNationalNfseMtlsTransport({
    enabled: true,
    certificates: {
      async getTlsCredential() {
        if (scenarioNow === "load") {
          open = false;
          return null;
        }
        return { ...nationalNfseTlsCredential, available: scenarioNow !== "revoked" };
      },
    },
    connect(options) {
      if (reconciling) reconciliationMethods.push(options.method ?? "GET");
      else attempts++;
      const request = new EventEmitter();
      const socket = new EventEmitter();
      return Object.assign(request, {
        end() {
          request.emit("socket", socket);
          if (scenarioNow !== "handshake") {
            if (!reconciling) connections++;
            socket.emit("secureConnect");
          }
          request.emit("error", new Error("resposta dublada perdida"));
        },
      });
    },
  }));
  const issuer = new NationalNfseIssuer({
    assertChannelOpen: async () => {
      if (!open) throw new NfseDispatchClosedError();
    },
    resolveDps: async () => undefined,
    resolveAction: async () => {
      resolutions++;
      if (scenarioNow === "resolve") {
        open = false;
        throw new Error("porta dublada indisponível durante resolução");
      }
      return {
        ...eventoIssuer, applicationVersion: "fixture", client,
        signCancellation: async () => signedCancelRequestXml({ reason }),
      };
    },
  });
  const service = makeService(issuer);
  const permissions = ["fiscal_documents:cancel"];
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.actor = { tenantId: document.tenantId, userId: document.actorId,
      email: "fiscal@example.invalid", authType: "jwt", roles: ["finance"], permissions };
    next();
  });
  app.use("/api/v1", createFiscalRouter(undefined, async () => service, async () => ({
    roles: ["finance"], permissions, source: "persistent_rbac",
  })));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const actionId = randomUUID();
  const cancel = async (id: string) => {
    const response = await fetch("http://127.0.0.1:" + port + "/api/v1/fiscal/documents/" + document.id + "/cancel", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_action_id: id, reason }),
    });
    return { status: response.status, body: await response.json() };
  };
  const readDocument = () => repository.findById(document.tenantId, document.id);

  const first = await cancel(actionId);
  assert.equal(resolutions, 1);
  assert.equal(attempts, scenario === "lost" || scenario === "handshake" ? 1 : 0);
  if (scenario !== "lost") {
    assert.equal(connections, 0);
    assert.equal(first.status, 503, JSON.stringify(first.body));
    assert.equal(first.body.error.reason, "nfse_dispatch_closed");
    assert.deepEqual(await readDocument(), document);
    if (countActions) assert.equal(await countActions(), 0);

    // A mesma chave pode ser reapresentada assim que a credencial voltar.
    scenarioNow = "lost";
    open = true;
    const retried = await cancel(actionId);
    assert.equal(retried.status, 202, JSON.stringify(retried.body));
    assert.equal(retried.body.data.status, "CANCELLING");
    assert.equal(resolutions, 2);
  } else {
    assert.equal(first.status, 202, JSON.stringify(first.body));
  }

  const pending = await readDocument();
  assert.equal(pending?.status, "CANCELLING");
  assert.equal(pending.cancelDispatchState, "UNKNOWN");
  assert.ok(pending.cancelActionId);
  const replayed = await cancel(actionId);
  assert.equal(replayed.status, 202, JSON.stringify(replayed.body));
  assert.equal(replayed.body.data.status, "CANCELLING");
  const duplicate = await cancel(randomUUID());
  assert.equal(duplicate.status, 422, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.error.reason, "cancel_invalid_state");
  assert.equal(connections, 1);
  assert.equal(attempts, scenario === "handshake" ? 2 : 1);
  assert.deepEqual(await readDocument(), pending);
  if (countActions) assert.equal(await countActions(), 1);

  // A perda da resposta também atravessa a reconciliação que roda depois do prazo do intento.
  assert.ok(pending.cancelLeaseUntil);
  reconciling = true;
  const result = await service.resolveStalledCancel(document.tenantId, {
    now: new Date(pending.cancelLeaseUntil.getTime() + 1),
    providerCode: "NATIONAL",
  });
  assert.deepEqual(reconciliationMethods, ["GET"]);
  assert.deepEqual(result, { documentId: document.id, outcome: "pending" });
  const reconciled = await readDocument();
  assert.equal(reconciled?.status, "CANCELLING");
  assert.equal(reconciled.cancelDispatchState, "UNKNOWN");
  assert.equal(reconciled.cancelActionId, pending.cancelActionId);
  reconciling = false;
  const afterReconciliation = await cancel(randomUUID());
  assert.equal(afterReconciliation.status, 422, JSON.stringify(afterReconciliation.body));
  assert.equal(afterReconciliation.body.error.reason, "cancel_invalid_state");
  assert.equal(connections, 1);
  if (countActions) assert.equal(await countActions(), 1);
}
