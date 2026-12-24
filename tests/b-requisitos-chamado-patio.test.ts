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

// B-REQUISITOS-DE-CRIACAO, emenda J1154-G1 — a recusa por falta de pátio chega ao órgão como recusa: na rota do portal e no
// cliente do portal. A gravação e o aviso são provados com banco em b-requisitos-chamado-patio-db.

const FRASE = "Sua unidade está sem pátio de atendimento. Ligue para a empresa responsável pelo guincho.";
const FRASE_DO_SERVICO = "Não foi possível abrir o atendimento. Ligue para a empresa responsável pelo guincho.";
const SEGREDO = "segredo-sintetico-do-portal";

test("T-16 o portal diz que o pedido não foi registrado", async () => {
  const tenantId = randomUUID();
  const credentials = new InMemoryAuthorityCredentialRepository();
  const credencial = await credentials.create({ tenantId, authorityName: "Órgão sintético", username: "orgao", passwordHash: "sintetico", createdBy: null });
  const accessLog = new InMemoryPortalAccessLogRepository();
  const fetchReal = globalThis.fetch;

  for (const [rejected, frase] of [["yard_unavailable", FRASE], ["invalid_yard", FRASE], ["service_unavailable", FRASE_DO_SERVICO]] as const) {
    const avisados: unknown[] = [];
    const service = new AuthorityRemovalService({
      tenantId,
      consumption: new AuthorityRemovalConsumptionAdapter(credentials, async () => null),
      removals: { createRemoval: async () => ({ created: false, originated: false, rejected }) },
      accessLog,
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: "segredo-sintetico-do-registro",
      sessionSecret: SEGREDO,
      minLatencyMs: 0,
      refusalNotice: async (recusa: unknown) => void avisados.push(recusa),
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
      assert.deepEqual([status, desfecho], [422, { kind: "not_registered", message: frase }], rejected);
      assert.equal(avisados.length, 1);
    } finally {
      globalThis.fetch = fetchReal;
      await new Promise((resolve) => server.close(resolve));
    }
  }
  const registros = accessLog.readForTests();
  assert.deepEqual(registros.map((registro) => registro.outcome), ["YARD_UNAVAILABLE", "YARD_UNAVAILABLE", "REMOVAL_UNAVAILABLE"]);
  assert.doesNotMatch(JSON.stringify(registros), /ABC1D23/, "a placa não vai para o registro de acesso");

  // A recusa volta ao formulário com o que foi digitado, e nunca passa pela tela de confirmação.
  const tela = readFileSync(new URL("../portals/authority-portal/src/main.ts", import.meta.url), "utf8");
  const envio = tela.slice(tela.indexOf("function runRemoval("), tela.indexOf("function renderRemovalConfirmed("));
  assert.match(envio, /outcome\.kind === "not_registered"\) \{\s*renderRemovalForm\("", input, outcome\.message\);\s*return;/);
  assert.match(tela, /role: "alert" \}, \[title/, "quadro de alerta, lido na hora");
  assert.match(tela, /\["Pedido NÃO registrado"\]/);
  assert.match(tela, /refusalNode\?\.focus\(\)/);
});
