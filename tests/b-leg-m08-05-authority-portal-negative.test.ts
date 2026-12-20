import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import test from "node:test";

import ts from "typescript";

import { createPortalApp } from "../src/portal-app.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { toPortalDashboardDto, toPortalQueuePageDto } from "../src/modules/authority/authority-portal.dto.js";

function compileAuthorityPortalBundle(): string {
  const entrypoint = fileURLToPath(new URL("../portals/authority-portal/src/main.ts", import.meta.url));
  let bundle = "";
  const host = ts.createCompilerHost({});
  host.writeFile = (_fileName, contents) => {
    bundle = contents;
  };
  const program = ts.createProgram(
    [entrypoint],
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.System,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.webworker.d.ts"],
      outFile: "authority-portal.bundle.js",
      removeComments: true,
      skipLibCheck: true,
      strict: true,
      noEmit: false,
      noEmitOnError: false,
    },
    host,
  );
  const emitted = program.emit();
  assert.equal(emitted.emitSkipped, false, "o entrypoint do portal deve produzir JavaScript compilado");
  assert.ok(bundle.length > 0, "o censo deve receber o bundle compilado, não as fontes TypeScript");
  return bundle;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test("T-1912-02 portal da autoridade omite notificações no request real, nos DTOs e no bundle compilado", async () => {
  const allowedDtos = [
    toPortalDashboardDto([]),
    toPortalQueuePageDto({ items: [], total: 0, limit: 20, offset: 0 }),
  ];
  assert.equal(JSON.stringify(allowedDtos).includes("notifications"), false);

  const authorityService = { evaluateLocationNoticeGate: async () => "pass" as const };
  const queueService = { dashboard: async () => ({ kind: "ok" as const, value: { queues: [] } }) };
  const router = createAuthorityPortalRouter(
    async () => authorityService as never,
    undefined,
    undefined,
    undefined,
    undefined,
    async () => queueService as never,
  );
  const server: Server = createPortalApp({ authorityRouter: router }).listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/portal/v1/authority/dashboard`);
    const body = await response.text();
    assert.equal(response.status, 200, body);
    assert.equal(body.includes("notifications"), false, "a resposta HTTP real do router não expõe o campo proibido");
  } finally {
    await closeServer(server);
  }

  const bundle = compileAuthorityPortalBundle();
  assert.doesNotMatch(bundle, /\bnotifications\b/i, "o campo proibido não entra no JavaScript compilado do portal");
});
