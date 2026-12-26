import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import * as portal from "../portals/authority-portal/src/api.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityRemovalConsumptionAdapter } from "../src/modules/authority/authority-removal.repository.js";
import { AuthorityRemovalService } from "../src/modules/authority/authority-removal.service.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { createPortalApp } from "../src/portal-app.js";

// decisoes-dono.md:3034 — sem pátio ou sem serviço o pedido entra do mesmo jeito: o órgão lê "recebido", a empresa é avisada e
// completa. A gravação e o aviso são provados com banco em b-triagem-entrada-db e b-triagem-alcance-db.

const SEGREDO = "segredo-sintetico-do-portal";

test("T-16 o portal diz que o pedido foi recebido, com pátio e serviço ou sem eles", async () => {
  const tenantId = randomUUID();
  const credentials = new InMemoryAuthorityCredentialRepository();
  const credencial = await credentials.create({ tenantId, authorityName: "Órgão sintético", username: "orgao", passwordHash: "sintetico", createdBy: null });
  const accessLog = new InMemoryPortalAccessLogRepository();
  const fetchReal = globalThis.fetch;

  for (const [created, joined, avisosEsperados] of [[true, false, 1], [false, true, 1], [false, false, 0]] as const) {
    const avisados: Array<{ kind: string }> = [];
    const service = new AuthorityRemovalService({
      tenantId,
      consumption: new AuthorityRemovalConsumptionAdapter(credentials, async () => null),
      removals: { createRemoval: async () => ({ requestId: randomUUID(), principalId: randomUUID(), created, changed: created || joined, joined, yardIds: [] }) },
      accessLog,
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: "segredo-sintetico-do-registro",
      sessionSecret: SEGREDO,
      minLatencyMs: 0,
      triageNotice: async (aviso: { kind: string }) => void avisados.push(aviso),
    } as never);
    const server = createPortalApp({ authorityRouter: createAuthorityPortalRouter(undefined, async () => service) }).listen(0);
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      // O cliente do portal fala com a rota de verdade: só o endereço é completado aqui.
      let status = 0;
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        const resposta = await fetchReal(`${base}${url}`, init);
        status = resposta.status;
        return resposta;
      }) as typeof fetch;
      const sessao = await signAuthoritySession({ credentialId: credencial.id }, { secret: SEGREDO });
      const desfecho = await portal.requestRemoval(sessao, { plate: "ABC1D23", location: "Rua do Fato, 10" });
      assert.deepEqual([status, desfecho], [200, { kind: "received" }]);
      assert.deepEqual(avisados.map((aviso) => aviso.kind), avisosEsperados ? [created ? "created" : "joined"] : [], "reenvio igual não avisa de novo");
    } finally {
      globalThis.fetch = fetchReal;
      await new Promise((resolve) => server.close(resolve));
    }
  }
  const registros = accessLog.readForTests();
  assert.deepEqual(registros.map((registro) => registro.outcome), ["AUTHORIZED", "AUTHORIZED", "AUTHORIZED"]);
  assert.doesNotMatch(JSON.stringify(registros), /ABC1D23/, "a placa não vai para o registro de acesso");

  // O que não foi enviado volta ao formulário com o que foi digitado, e nunca passa pela tela de confirmação.
  const tela = readFileSync(new URL("../portals/authority-portal/src/main.ts", import.meta.url), "utf8");
  const envio = tela.slice(tela.indexOf("function runRemoval("), tela.indexOf("function renderRemovalConfirmed("));
  assert.match(envio, /outcome\.kind === "not_registered"\) \{\s*renderRemovalForm\("", input, outcome\.message\);\s*return;/);
  assert.match(tela, /role: "alert" \}, \[title/, "quadro de alerta, lido na hora");
  assert.match(tela, /\["Pedido NÃO registrado"\]/);
  assert.match(tela, /refusalNode\?\.focus\(\)/);
});
