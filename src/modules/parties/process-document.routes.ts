import { Router, type Response } from "express";

import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { ProcessDocumentController, type ProcessDocumentServiceResolver } from "./process-document.controller.js";
import { createDefaultProcessDocumentService } from "./process-document.service.js";

// B-LEG-M08-06 — documentos de saída (Autorização de Transporte, Termo do Condutor, Termo da Oficina).
// Emitir exige release:process (a mesma permissão que os perfis legados de operação de pátio, liberação
// e supervisor já têm — paridade com a posição 3 do perfil no sistema velho); listar as impressões
// registradas exige só impound:read. ZERO permissão nova. A máscara de dado pessoal é decidida no
// servidor por parties:read_personal (§2.8 / D5).
export function createProcessDocumentRouter(
  resolve: ProcessDocumentServiceResolver = createDefaultProcessDocumentService,
  resolveAuthorization?: PersistentAuthorizationResolver,
) {
  const r = Router(), c = new ProcessDocumentController(resolve);
  const routeContext = [
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware({ resolveAuthorization }),
  ] as const;

  // A lista vem ANTES de :documentType: o segmento literal "prints" tem de casar primeiro, senão o
  // Express o entregaria ao parâmetro (e cairia no 400 de document_type inválido).
  r.get("/impound-processes/:processId/exit-documents/prints", ...routeContext, requirePermission("impound:read"), handleAsyncRoute(async (q, s) => send(s, await c.listPrints(q))));
  r.get("/impound-processes/:processId/exit-documents/:documentType", ...routeContext, requirePermission("release:process"), handleAsyncRoute(async (q, s) => send(s, await c.issue(q))));
  // Fail-closed: a tela chama ESTA rota antes de window.print(); sem 201 o documento não imprime.
  r.post("/impound-processes/:processId/exit-documents/:documentType/prints", ...routeContext, requirePermission("release:process"), handleAsyncRoute(async (q, s) => send(s, await c.registerPrint(q))));
  return r;
}

function send(res: Response, result: { status?: number; data?: unknown; meta?: unknown; snapshot?: unknown }) {
  res.status(result.status ?? 200).json({
    data: result.data,
    ...(result.meta === undefined ? {} : { meta: result.meta }),
    ...(result.snapshot === undefined ? {} : { snapshot: result.snapshot }),
  });
}
