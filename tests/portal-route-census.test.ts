import assert from "node:assert/strict";
import test, { before } from "node:test";

import { instalarRegistroDeCaminhos, percorrerApp } from "./helpers/route-walk.js";

instalarRegistroDeCaminhos();

const CLOSED_PORTAL_ROTAS = [
  "GET /portal/v1/authority-mobile/removals",
  "GET /portal/v1/authority/approvals",
  "GET /portal/v1/authority/custodies/:processId/documents",
  "GET /portal/v1/authority/custodies/:processId/documents/:attachmentId/download",
  "GET /portal/v1/authority/dashboard",
  "GET /portal/v1/authority/impound-queue",
  "GET /portal/v1/authority/location-notice",
  "GET /portal/v1/authority/notification-edicts",
  "GET /portal/v1/authority/official-justice",
  "GET /portal/v1/authority/other-destinations",
  "GET /portal/v1/authority/presentations",
  "GET /portal/v1/authority/presentations/:processId/:presentationId",
  "GET /portal/v1/authority/presentations/:processId/:presentationId/history",
  "GET /portal/v1/authority/presentations/:processId/:presentationId/print",
  "GET /portal/v1/authority/presentations/:processId/:presentationId/repair-photos",
  "GET /portal/v1/authority/presentations/:processId/:presentationId/repair-photos/:opaqueRef",
  "GET /portal/v1/authority/queues",
  "GET /portal/v1/authority/released",
  "GET /portal/v1/authority/reports/notification-edicts",
  "GET /portal/v1/authority/reports/notification-edicts/print",
  "GET /portal/v1/authority/removals/:id/tracking",
  "GET /portal/v1/owner/dossier",
  "GET /portal/v1/owner/photos/:opaqueRef",
  "POST /portal/v1/authority/access-link/redeem",
  "POST /portal/v1/authority/approvals/:processId/decide",
  "POST /portal/v1/authority/challenge",
  "POST /portal/v1/authority/custodies/:processId/documents",
  "POST /portal/v1/authority/login",
  "POST /portal/v1/authority/location-notice/accept",
  "POST /portal/v1/authority/presentations/:processId/:presentationId/repair-photos",
  "POST /portal/v1/authority/removals",
  "POST /portal/v1/authority-mobile/approve",
  "POST /portal/v1/authority-mobile/bootstrap",
  "POST /portal/v1/authority-mobile/challenge",
  "POST /portal/v1/authority-mobile/logout",
  "POST /portal/v1/authority-mobile/reject",
  "POST /portal/v1/authority-mobile/release",
  "POST /portal/v1/authority-mobile/removals",
  "POST /portal/v1/external/vehicle-status",
  "POST /portal/v1/owner/challenge",
  "POST /portal/v1/owner/lookup",
  // A sessão do proprietário fornece o processo; o serviço grava na organização do portal.
  "POST /portal/v1/owner/payer",
  "POST /portal/v1/owner/release-request",
  // B-CEP-EM-TODO-ENDERECO: busca de CEP da tela "Solicitar remoção"; exige a sessão do portal e não lê a organização.
  "GET /portal/v1/authority/cep/:cep",
  // Fotos do pedido de remoção (envio pelo app; leitura pelo app e pelo portal): exigem a sessão de quem abriu o pedido.
  "POST /portal/v1/authority-mobile/removals/:photoTargetRef/photos",
  "GET /portal/v1/authority-mobile/removals/:photoTargetRef/photos",
  "GET /portal/v1/authority-mobile/removals/:photoTargetRef/photos/:photoRef",
  "GET /portal/v1/authority/removals/:photoTargetRef/photos",
  "GET /portal/v1/authority/removals/:photoTargetRef/photos/:photoRef",
  // B-LEG-M05-07: PDF da prévia mensal, com o mesmo leitor e a mesma sessão da lista.
  "GET /portal/v1/authority/notification-edicts/pdf",
  // B-LEG-M10-02a: chamados do órgão (unidade da credencial e subordinadas) e a chegada confirmada por ele; sessão do portal.
  "GET /portal/v1/authority/removals",
  "POST /portal/v1/authority/removals/:callId/arrival-confirmation",
  // M13-05: prestação mensal e exportação da credencial.
  "GET /portal/v1/authority/reports/monthly-information",
  "GET /portal/v1/authority/reports/monthly-information/export",
  "GET /portal/v1/authority/reports/monthly-information/exports/:exportJobId",
  // d5cred4: pátios disponíveis no recorte da credencial.
  "GET /portal/v1/authority/yards",
  // d5mapa2: consulta de endereço com sessão móvel e aviso aceito.
  "POST /portal/v1/authority-mobile/location/address",
].sort();

const CLOSED_SET = new Set(CLOSED_PORTAL_ROTAS);
let rotas: string[] = [];

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET;
  const { createPortalApp } = await import("../src/portal-app.js");
  const percurso = percorrerApp(createPortalApp());
  assert.deepEqual(percurso.semCaminho, []);
  rotas = [...new Set(percurso.rotas.map((route) => `${route.method} ${route.path}`))].sort();
});

test("B-M2: o portal monta exatamente as 57 rotas fechadas", () => {
  assert.equal(rotas.length, 57, `rotas enumeradas: ${rotas.length}`);
  assert.deepEqual(rotas, CLOSED_PORTAL_ROTAS);
});

test("B-M2: /legacy-archive é middleware, nunca rota", async () => {
  const { createPortalApp } = await import("../src/portal-app.js");
  const percurso = percorrerApp(createPortalApp());
  const legacy = percurso.mwComCaminho.filter((item) => item.path === "/portal/v1/authority/legacy-archive");
  assert.equal(legacy.length, 1);
  assert.ok(!rotas.some((route) => route.endsWith("/legacy-archive")));
});

test("B-M2 controle: rota anônima nova sai do censo fechado", async () => {
  const { createPortalApp } = await import("../src/portal-app.js");
  const { createAuthorityMobileRouter } = await import("../src/modules/authority/index.js");
  const router = createAuthorityMobileRouter(undefined);
  router.post("/zz-anonima", (_request: unknown, response: { status: (code: number) => unknown }) =>
    response.status(200),
  );
  const percurso = percorrerApp(createPortalApp({ authorityMobileRouter: router }));
  const vivas = [...new Set(percurso.rotas.map((route) => `${route.method} ${route.path}`))].sort();
  assert.deepEqual(vivas.filter((route) => !CLOSED_SET.has(route)), ["POST /portal/v1/authority-mobile/zz-anonima"]);
});
