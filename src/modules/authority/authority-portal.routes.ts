import { Router, type Request, type Response } from "express";

import {
  AuthorityPortalController,
  type AuthorityPortalServiceResolver,
  type AuthorityRemovalServiceResolver,
} from "./authority-portal.controller.js";
import { createDefaultAuthorityPortalService } from "./authority-portal.runtime.js";
import { createDefaultAuthorityRemovalService } from "./authority-removal.runtime.js";
import {
  AuthorityReleaseApprovalController,
  type AuthorityReleaseApprovalServiceResolver,
} from "./authority-release-approval.controller.js";
import { createDefaultAuthorityReleaseApprovalService } from "./authority-release-approval.runtime.js";

// Ω5P PR-18a/b/19 — router do authority-portal, montado em /portal/v1/authority pelo portal-app (aditivo; o
// ownerRouter segue intacto). NUNCA sob /api/v1, NUNCA com attachAuthenticatedActor. Rotas: PoW + login (18a) +
// solicitar remoção (18b) + listar/decidir aprovações (19). Erro inesperado → 500 GENÉRICO (nunca vaza stack/PII).
// Wrapper de erro LOCAL (isolamento).
export function createAuthorityPortalRouter(
  resolveService: AuthorityPortalServiceResolver = createDefaultAuthorityPortalService,
  resolveRemovalService: AuthorityRemovalServiceResolver = createDefaultAuthorityRemovalService,
  resolveApprovalService: AuthorityReleaseApprovalServiceResolver = createDefaultAuthorityReleaseApprovalService,
): Router {
  const router = Router();
  const controller = new AuthorityPortalController(resolveService, resolveRemovalService);
  const approvalController = new AuthorityReleaseApprovalController(resolveApprovalService);

  // B-LEG-M14-03 — recusa uniforme ANTES de qualquer consulta ao arquivo. O portal nunca compartilha
  // o leitor tenant do ERP; este caminho existe apenas para tornar a negativa contratual explícita.
  router.use("/legacy-archive", (_request, response) => {
    response.status(403).json({ error: { code: "FORBIDDEN", reason: "legacy_archive_forbidden", message: "Acesso não permitido." } });
  });

  router.post(
    "/challenge",
    handle((request) => controller.challenge(request)),
  );
  router.post(
    "/login",
    handle((request) => controller.login(request)),
  );
  // Ω5P PR-18b — solicitar remoção → origina WorkOrder(open) → (na conclusão) custódia. Bearer JWE obrigatório.
  router.post(
    "/removals",
    handle((request) => controller.requestRemoval(request)),
  );
  // Ω5P PR-19 — fila de aprovações pendentes vinculadas à credencial da sessão (D-08). Bearer JWE obrigatório.
  router.get(
    "/approvals",
    handle((request) => approvalController.list(request)),
  );
  // Ω5P PR-19 — decidir (APPROVE|REJECT) a liberação de um processo que a PRÓPRIA credencial originou (D-08).
  router.post(
    "/approvals/:processId/decide",
    handle((request) => approvalController.decide(request)),
  );

  return router;
}

function handle(
  fn: (request: Request) => Promise<{ status: number; body: unknown }>,
): (request: Request, response: Response) => void {
  return (request, response) => {
    fn(request)
      .then((result) => {
        response.status(result.status).json(result.body);
      })
      .catch(() => {
        response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
      });
  };
}
