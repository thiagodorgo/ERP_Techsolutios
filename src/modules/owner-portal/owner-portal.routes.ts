import { Router, urlencoded, type Request, type RequestHandler, type Response } from "express";

import { OwnerPortalController, PORTAL_ERROR_BODY, type ControllerResult, type OwnerPortalServiceResolver } from "./owner-portal.controller.js";
import { OwnerPortalPaymentController, type OwnerPortalPaymentOptions } from "./owner-portal.payment.js";
import { env } from "../../config/env.js";
import type { CutoverAdmission } from "../legacy-import/cutover-work.js";
import { PORTAL_PAUSED, runPortalWrite } from "../portal-shared/portal-cutover.js";
import { createDefaultOwnerPortalPaymentOptions, createDefaultOwnerPortalService } from "./owner-portal.runtime.js";

// Ω5P PR-16 — router do owner-portal, montado em /portal/v1/owner pelo portal-app (D-Ω5P-PORTAL-01). NUNCA sob
// /api/v1, NUNCA com attachAuthenticatedActor. Erro inesperado → 500 GENÉRICO (nunca
// vaza stack/PII). Wrapper de erro LOCAL (não importa o middleware do core → isolamento).
export function createOwnerPortalRouter(
  resolveService: OwnerPortalServiceResolver = createDefaultOwnerPortalService,
  paymentOptions: OwnerPortalPaymentOptions | null | undefined = createDefaultOwnerPortalPaymentOptions(),
  cutoverAdmission?: CutoverAdmission,
): Router {
  const router = Router();
  const write = (fn: (request: Request) => Promise<ControllerResult>) =>
    handle((request) => runPortalWrite(env.PORTAL_TENANT_ID, () => fn(request), () => PORTAL_PAUSED,
      (result) => result.status < 500, cutoverAdmission));
  const controller = new OwnerPortalController(resolveService);

  router.post(
    "/challenge",
    handle((request) => controller.challenge(request)),
  );
  router.post(
    "/lookup",
    handle((request) => controller.lookup(request)),
  );
  // Ω5P PR-17 — rotas AUTORIZADAS POR SESSÃO (Authorization: Bearer <jwe>). O processId vem da sessão, nunca do
  // corpo/query. GET dossiê detalhado + POST intenção de liberação. Mesmo isolamento (sem /api/v1, sem RBAC do ERP).
  router.get(
    "/dossier",
    handle((request) => controller.dossier(request)),
  );
  // Ω5P PR-17b (D1, OBRIGATÓRIO) — foto MINIMIZADA. Vive SÓ neste router (owner-portal, isolado, montado em
  // /portal/v1/owner pelo portal-app). NUNCA sob /api/v1, NUNCA com attachAuthenticatedActor (o RBAC/sessão do
  // ERP é uma superfície DIFERENTE — o owner-portal usa SÓ a sessão JWE própria, resolveOwnerSession).
  router.get(
    "/photos/:opaqueRef",
    handle((request) => controller.photo(request)),
  );
  router.post(
    "/release-request",
    write((request) => controller.releaseRequest(request)),
  );

  router.get(
    "/payer/cep/:cep",
    handle((request) => controller.payerCep(request)),
  );

  router.post(
    "/payer",
    write((request) => controller.payer(request)),
  );

  if (paymentOptions) {
    const payment = new OwnerPortalPaymentController(paymentOptions);
    const noStore: RequestHandler = (_request, response, next) => {
      response.set("Cache-Control", "private, no-store");
      next();
    };
    const writePayment = (work: (request: Request, response: Response) => Promise<unknown>) =>
      (request: Request, response: Response): void => {
        runPortalWrite<unknown>(paymentOptions.tenantId, () => work(request, response),
          () => response.status(PORTAL_PAUSED.status).json(PORTAL_PAUSED.body),
          () => response.statusCode < 500, cutoverAdmission)
          .catch(() => { if (!response.headersSent) response.status(500).json(PORTAL_ERROR_BODY); });
      };
    router.use("/payment-intent", noStore);
    router.use("/payment-projection", noStore);
    router.use("/qr-session", noStore);
    router.get("/payment-projection", (request, response) => payment.project(request, response));
    router.get("/payment-intent", (request, response) => payment.read(request, response));
    router.post("/payment-intent", writePayment((request, response) => payment.create(request, response)));
    router.post("/payment-intent/requery", writePayment((request, response) => payment.requery(request, response)));
    router.post("/payment-intent/checkout-handoff", writePayment((request, response) => payment.handoff(request, response)));
    const checkoutForm = urlencoded({ extended: false, limit: "8kb", parameterLimit: 2 });
    router.post("/payment-intent/checkout", (request, response) => {
      checkoutForm(request, response, (error?: unknown) => {
        if (error) { response.status(400).end(); return; }
        writePayment((form, reply) => payment.checkout(form, reply))(request, response);
      });
    });
    router.post("/qr-session", (request, response) => payment.qr(request, response));
  }

  return router;
}

function handle(
  fn: (request: Request) => Promise<ControllerResult>,
): (request: Request, response: Response) => void {
  return (request, response) => {
    fn(request)
      .then((result) => {
        // Ω5P PR-17b — resposta BINÁRIA (foto) quando `contentType` vem preenchido; todas as demais rotas
        // continuam JSON (default). Nunca ambos no mesmo resultado.
        if (result.contentType) {
          response.status(result.status).type(result.contentType).send(result.body as Buffer);
          return;
        }
        response.status(result.status).json(result.body);
      })
      .catch(() => {
        response.status(500).json(PORTAL_ERROR_BODY);
      });
  };
}
