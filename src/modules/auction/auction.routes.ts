import { createDefaultAuctionLotNoticeService } from "./auction-lot-notice.service.js";
import { createDefaultAuctionAccountingService } from "./auction-accounting.service.js";
import type { ChargeActorContext } from "../charging/charge.types.js";
import { Router, type NextFunction, type Request, type Response } from "express";

import { env } from "../../config/env.js";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import { handleAsyncRoute, readRouteParam, sendRouteError } from "../core-saas/routes/http.js";
import { createDefaultAuctionReceiptImportService } from "./auction-receipt-import.service.js";
import { AuctionPickupReportController, type AuctionPickupReportServiceResolver } from "./auction-pickup-report.controller.js";
import { AUCTION_PICKUP_EXPORT_PERMISSION, type AuctionPickupExportJobs } from "./auction-pickup-report.jobs.js";
import { AuctionController, AuctionEventController, type AuctionServiceResolver } from "./auction.controller.js";
import type { AuctionEventService } from "./auction.service.js";
import { createDefaultAuctionEventService } from "./auction.service.js";
import { AuctionSettlementController, type AuctionSettlementServiceResolver } from "./auction.settlement.controller.js";
import { createDefaultAuctionService } from "./auction.service.js";
import { createDefaultAuctionSettlementService } from "./auction.settlement.service.js";
import { withoutAuctionMoney } from "./auction.money.js";
import { AuctionLotDispatchController, type AuctionLotDispatchServiceResolver } from "./auction-lot-dispatch.controller.js";
import { AuctionReturnController, type AuctionReturnServiceResolver } from "./auction-return.controller.js";
import { createDefaultAuctionLotDispatchService } from "./auction.runtime.js";
import { parseNewEdictRequirements } from "./auction.validators.js";
import { AuctionError } from "./auction.types.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// Ω5P PR-12 (D-Ω5P-AUC-*) — Elegibilidade ao leilão + regra dos 2-strikes (I8). ZERO permissão nova: os 2 endpoints
// de escrita dirigem a FSM (elegibilidade + reclassificação) e REUSAM impound:transition (eixo jurídico já existente);
// a leitura reusa impound:read. O auction.service resolve o gate (6 pré-condições + 2 PISOS) e dispara a transição
// via resolveTransition (guardas PURAS SOMADAS em impound.transitions).
export const AUCTION_PERMISSIONS = {
  read: "impound:read",
  transition: "impound:transition",
  manage: "auction:manage",
  recordResult: "auction:record_result",
  // Ω5P PR-13b — SIGILO da avaliação (art. 28): registrar/ler avaliação+min_bid. Mais estreita que impound:read
  // (gestão+admins = impound:transition; NÃO finance/inventory/support/campo). As transições da FSM reusam transition.
  appraise: "auction:appraise",
  reclaim: "auction:reclaim",
  // B-LEG-M06-09 (F1) — envio de lote ao leiloeiro. Identidade BORN-BLOCKED (E5): existe no
  // catálogo mas sem grão por papel até Q10, então a rota responde 403 permission_required.
  sendLot: "auction:send_lot",
  // B-LEG-M06-07 — retorno do leilão: lançar o valor e conferir o lançamento de outra pessoa.
  recordReturn: "auction:record_return",
  // B-LEG-M06-05a — retirada física pelo arrematante: autorização e saída (com impound:transition nas duas camadas) e
  // a correção da autorização, que exige ainda a chave individual (nenhum papel a recebe por padrão).
  pickup: "auction:pickup",
  pickupAuthorizationRevoke: "auction:pickup_authorization_revoke",
} as const;

export function createAuctionRouter(
  resolveService: AuctionServiceResolver = createDefaultAuctionService,
  resolveSettlementService: AuctionSettlementServiceResolver = createDefaultAuctionSettlementService,
  resolveEventService: () => Promise<AuctionEventService> = createDefaultAuctionEventService,
  // B-LEG-M06-09 (F1): default preserva `createAuctionRouter()` sem argumentos (src/app.ts) intocado.
  resolveDispatchService: AuctionLotDispatchServiceResolver = createDefaultAuctionLotDispatchService,
  resolvePickupReportService?: AuctionPickupReportServiceResolver,
  resolvePickupExportJobs?: () => Promise<AuctionPickupExportJobs>,
  resolveReturnService?: AuctionReturnServiceResolver,
): Router {
  const router = Router();
  const controller = new AuctionController(resolveService);
  // B-LEG-M06-04: passa resolveService para o eventController para os novos endpoints de resultado/retirada
  const eventController = new AuctionEventController(resolveEventService, resolveService);
  const settlementController = new AuctionSettlementController(resolveSettlementService);
  const dispatchController = new AuctionLotDispatchController(resolveDispatchService);
  const returnController = new AuctionReturnController(resolveReturnService);
  const pickupReportController = new AuctionPickupReportController(resolvePickupReportService, resolvePickupExportJobs);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  const accountingActor = (request: Request): ChargeActorContext => {
    const actor = requireTenantContext(request);
    if (!actor.userId) throw new AuctionError(403, "AUCTION_PERMISSION_DENIED", "permission_required", "Identifique o responsavel pela prestacao.");
    return { tenantId: actor.tenantId, userId: actor.userId, roles: actor.roles ?? [], permissions: actor.permissions ?? [] };
  };
  const accountingRead = requirePermission("charging:read"), accountingMoney = requirePermission("charging:settle");
  router.get("/impound-processes/:processId/auction/accounting", requirePermission(AUCTION_PERMISSIONS.read), accountingRead, accountingMoney,
    handleAsyncRoute(async (request, response) => {
      const data = await (await createDefaultAuctionAccountingService()).get(accountingActor(request), readRouteParam(request.params.processId));
      response.setHeader("Cache-Control", "private, no-store");
      sendResult(response, { body: { data } });
    }));
  router.post("/impound-processes/:processId/auction/accounting", requirePermission(AUCTION_PERMISSIONS.read), requirePermission(AUCTION_PERMISSIONS.transition), accountingRead, accountingMoney,
    handleAsyncRoute(async (request, response) => {
      const result = await (await createDefaultAuctionAccountingService()).receive(accountingActor(request), readRouteParam(request.params.processId), request.body ?? {});
      response.setHeader("Cache-Control", "private, no-store");
      sendResult(response, { status: result.created ? 201 : 200, body: { data: result.receipt } });
    }));

  const receiptPermission = requirePermission("impound:notify");
  const receiptRead = requirePermission(AUCTION_PERMISSIONS.read);
  router.post("/auction-receipt-imports", receiptRead, receiptPermission, handleAsyncRoute(async (request, response) => {
    const data = await (await createDefaultAuctionReceiptImportService()).submit(requireTenantContext(request), request.body ?? {});
    response.setHeader("Cache-Control", "private, no-store");
    sendResult(response, { body: { data } });
  }));
  router.get("/auction-receipt-imports", receiptRead, receiptPermission, handleAsyncRoute(async (request, response) => {
    const data = await (await createDefaultAuctionReceiptImportService()).list(requireTenantContext(request));
    response.setHeader("Cache-Control", "private, no-store");
    sendResult(response, { body: { data } });
  }));
  router.get("/auction-receipt-imports/:importId", receiptRead, receiptPermission, handleAsyncRoute(async (request, response) => {
    const data = await (await createDefaultAuctionReceiptImportService()).get(requireTenantContext(request), readRouteParam(request.params.importId));
    response.setHeader("Cache-Control", "private, no-store");
    sendResult(response, { body: { data } });
  }));

  const legacyEventScreen = requirePermission("screen:patios.auctions");
  const eventScreen = (request: Request, response: Response, next: NextFunction) =>
    (request.tenantContext?.roles ?? []).some((role) => role.startsWith("legacy_"))
      ? legacyEventScreen(request, response, next)
      : next();
  const eventRead = requirePermission(AUCTION_PERMISSIONS.read);
  const eventManage = requirePermission(AUCTION_PERMISSIONS.manage);
  const sendLot = requirePermission(AUCTION_PERMISSIONS.sendLot);
  router.get("/auction-events/writable-branches", eventScreen, eventRead, eventManage, handleAsyncRoute(async (request, response) => {
    sendResult(response, { body: { items: await (await resolveEventService()).writableBranches(accountingActor(request)) } });
  }));
  const internalConduct = (_request: Request, response: Response, next: NextFunction) => {
    if (env.AUCTION_INTERNAL_CONDUCT_ENABLED) return next();
    sendResult(response, {
      status: 409,
      body: {
        error: {
          code: "AUCTION_GUARD_FAILED",
          reason: "auction_conduct_external",
          message: "A condução do leilão é externa.",
        },
      },
    });
  };
  // A relação aplica reports:money:read na própria projeção e preserva sold_amount: null sem a chave.
  router.get("/auction-pickups", legacyEventScreen, eventRead, handleAsyncRoute(async (request, response) => {
    sendResult(response, await pickupReportController.list(request));
  }));
  const pickupExport = requirePermission(AUCTION_PICKUP_EXPORT_PERMISSION);
  router.get("/auction-pickups/export", legacyEventScreen, eventRead, pickupExport, handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    sendResult(response, await pickupReportController.requestExport(request));
  }));
  router.get("/auction-pickups/exports/:exportJobId", legacyEventScreen, eventRead, pickupExport, handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    const result = await pickupReportController.getExport(request);
    if (result.status !== "ready") {
      sendResult(response, { status: result.status === "queued" ? 202 : 200, data: { status: result.status } });
      return;
    }
    const { file } = result;
    response.setHeader("Content-Type", file.contentType);
    response.setHeader("Content-Disposition", `attachment; filename="${file.fileName}"`);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.send(file.body);
  }));
  router.post("/auction-events", eventScreen, eventManage, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.create(request))));
  router.get("/auction-events", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.list(request))));
  router.get("/auction-events/summary", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.summary(request))));
  router.get("/auction-events/:eventId", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.get(request))));
  router.patch("/auction-events/:eventId", eventScreen, eventManage, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.update(request))));
  router.post("/auction-events/:eventId/cancel", eventScreen, eventManage, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.cancel(request))));
  // Plano §8: vínculo de lote exige tela + manage; impound:transition só no que move a FSM (o lote PLANNED não move).
  // B-LEG-M06-02: o mesmo POST /lots aceita tanto body {process_id} (legado/single) quanto {process_ids:[]} (batch).
  router.post("/auction-events/:eventId/lots", eventScreen, eventManage, handleAsyncRoute(async (request, response) => {
    const body = request.body ?? {};
    if (Array.isArray(body.process_ids)) {
      sendResult(response, await eventController.addLots(request));
    } else {
      sendResult(response, await eventController.addLot(request));
    }
  }));
  router.get("/auction-events/:eventId/lots", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.listLots(request))));
  // B-LEG-M06-09 (F1) — envio de lote ao leiloeiro. POST: tela + `auction:send_lot` (born-blocked E5).
  // GET: tela + impound:read (listagem mínima; sem PII além do email congelado do destinatário).
  router.post("/auction-events/:eventId/lot-dispatches", eventScreen, sendLot, handleAsyncRoute(async (request, response) =>
    sendResult(response, await dispatchController.create(request))));
  router.get("/auction-events/:eventId/lot-dispatches", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await dispatchController.list(request))));
  router.post("/auction-events/:eventId/lot-dispatches/:dispatchId/send", eventScreen, sendLot, handleAsyncRoute(async (request, response) =>
    sendResult(response, await dispatchController.send(request))));
  router.post("/auction-events/:eventId/lot-dispatches/:dispatchId/resend", eventScreen, sendLot, handleAsyncRoute(async (request, response) =>
    sendResult(response, await dispatchController.resend(request))));
  router.post("/auction-events/:eventId/payments/confirm", eventScreen, eventRead,
    requirePermission(AUCTION_PERMISSIONS.recordResult), requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      const data = await (await resolveService()).confirmPayments(requireTenantContext(request), readRouteParam(request.params.eventId), request.body ?? {});
      // A resposta leva só o veículo, a situação e o motivo; nenhum valor passa por aqui.
      sendResult(response, { body: {
        rows: (data.rows ?? []).map(({ processId, status, reason }) => ({ processId, status, ...(reason ? { reason } : {}) })),
        interrupted: data.interrupted === true,
      } });
    }));
  router.get("/auction-events/:eventId/lot-notices", eventScreen, eventRead,
    handleAsyncRoute(async (request, response) => {
      const data = await (await createDefaultAuctionLotNoticeService()).list(requireTenantContext(request), readRouteParam(request.params.eventId), request.query.page ?? 1);
      response.setHeader("Cache-Control", "private, no-store"); sendResult(response, { body: data });
    }));
  router.post("/auction-events/:eventId/lot-notices/:noticeId/retry", eventScreen, eventRead, sendLot,
    handleAsyncRoute(async (request, response) => {
      const result = await (await createDefaultAuctionLotNoticeService()).retryNotice(requireTenantContext(request), readRouteParam(request.params.eventId), readRouteParam(request.params.noticeId), request.body ?? {});
      sendResult(response, { status: result.created ? 201 : 200, body: { id: result.id } });
    }));
  // B-LEG-M06-07 — retorno do leilão. Ler: tela + impound:read. Lançar, conferir e devolver: tela + record_return + transition.
  const recordReturn = requirePermission(AUCTION_PERMISSIONS.recordReturn);
  router.get("/auction-events/:eventId/return", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await returnController.list(request))));
  router.post("/auction-events/:eventId/return/entries", eventScreen, recordReturn, requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await returnController.launch(request))));
  router.post("/auction-events/:eventId/return/entries/:entryId/confirm", eventScreen, recordReturn, requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await returnController.confirm(request))));
  router.post("/auction-events/:eventId/return/entries/:entryId/send-back", eventScreen, recordReturn, requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await returnController.sendBack(request))));
  // D-DONO-3012-ENVIADO-POR-FORA — marca o lote entregue ao leiloeiro fora do sistema. Nada é enviado.
  router.get("/auction-events/:eventId/lots/:lotId/sent-outside", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await returnController.sentOutsideStatus(request))));
  router.post("/auction-events/:eventId/lots/:lotId/sent-outside", eventScreen, sendLot, handleAsyncRoute(async (request, response) =>
    sendResult(response, await returnController.markSentOutside(request))));
  // B-LEG-M06-02: elegibilidade ao evento — GET /auction-events/:eventId/eligible (impound:read)
  router.get("/auction-events/:eventId/eligible", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.listEligible(request))));
  router.post("/auction-events/:eventId/lots/preview", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.previewLots(request))));
  router.post("/auction-events/:eventId/publish", eventScreen, eventManage, internalConduct, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.publish(request))));
  // B-LEG-M06-04 — resultado em lote (tela + record_result + transition)
  router.post("/auction-events/:eventId/results",
    eventScreen, requirePermission(AUCTION_PERMISSIONS.recordResult), requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await eventController.recordResults(request))));
  // Histórico do mesmo ato: mesma autoridade, sem conceder permissão nova.
  router.get("/auction-events/:eventId/result-imports",
    eventScreen, requirePermission(AUCTION_PERMISSIONS.recordResult), requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await eventController.listResultImports(request))));
  // B-LEG-M06-04 — importação de arquivo (tela + record_result + transition)
  router.post("/auction-events/:eventId/result-import",
    eventScreen, requirePermission(AUCTION_PERMISSIONS.recordResult), requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await eventController.importResults(request))));
  // B-LEILAO-ENVIO-E-RETORNO (V2) — diferenças de resultado: leitura (tela + impound:read, só os pátios da pessoa) e
  // decisão do conjunto (tela + record_result + transition, as mesmas do lançamento; quem enviou não confirma).
  router.get("/auction-events/:eventId/result-differences", eventScreen, eventRead, handleAsyncRoute(async (request, response) =>
    sendResult(response, await eventController.listResultDifferences(request))));
  router.post("/auction-events/:eventId/result-differences",
    eventScreen, requirePermission(AUCTION_PERMISSIONS.recordResult), requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await eventController.proposeResultDifference(request))));
  router.post("/auction-events/:eventId/result-differences/decide",
    eventScreen, requirePermission(AUCTION_PERMISSIONS.recordResult), requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await eventController.decideResultDifferences(request))));
  // B-LEG-M06-04 — retirada de lote (tela + manage + transition)
  router.post("/auction-events/:eventId/lots/:lotId/withdraw",
    eventScreen, requirePermission(AUCTION_PERMISSIONS.manage), requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => sendResult(response, await eventController.withdrawLot(request))));

  // Leitura das tentativas + strikeCount derivado (impound:read). Paths de 3/4 segmentos — sem colisão com o router de
  // impound (.../events, .../verify, .../inspection, .../spot, .../notifications), de charging (.../charges*) nem de
  // release (.../release*).
  router.get(
    "/impound-processes/:processId/auction",
    requirePermission(AUCTION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );
  // GATE de elegibilidade (impound:transition dirige a FSM; o gate é resolvido pelo auction.service).
  router.post(
    "/impound-processes/:processId/auction/eligibility",
    requirePermission(AUCTION_PERMISSIONS.manage),
    requirePermission(AUCTION_PERMISSIONS.transition),
    internalConduct,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.markEligible(request));
    }),
  );
  // Fecho de rodada deserta + regra dos 2-strikes (impound:transition).
  router.post(
    "/impound-processes/:processId/auction/attempts",
    requirePermission(AUCTION_PERMISSIONS.recordResult),
    requirePermission(AUCTION_PERMISSIONS.transition),
    internalConduct,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.recordAttempt(request));
    }),
  );
  // Ω5P PR-13a — REGISTRO do edital da rodada (impound:transition). Path de 4 segmentos, sem colisão com os demais.
  router.post(
    "/impound-processes/:processId/auction/edicts",
    requirePermission(AUCTION_PERMISSIONS.manage),
    requirePermission(AUCTION_PERMISSIONS.transition),
    (request: Request, response: Response, next: NextFunction) => {
      if (!env.AUCTION_INTERNAL_CONDUCT_ENABLED) {
        // Preserve a resposta de completude do edital antes da recusa de condução.
        try {
          parseNewEdictRequirements(request.body ?? {});
        } catch (error) {
          return sendRouteError(response, error);
        }
      }
      internalConduct(request, response, next);
    },
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.registerEdict(request));
    }),
  );
  // Ω5P PR-13a — RECICLAGEM por 2 strikes edict-backed (impound:transition; sucata IRREVERSÍVEL — I8).
  router.post(
    "/impound-processes/:processId/auction/reclassify-scrap",
    requirePermission(AUCTION_PERMISSIONS.manage),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reclassifyScrap(request));
    }),
  );
  // Ω5P PR-13a — RECICLAGEM por INSERVIBILIDADE (impound:transition, §§16-18).
  router.post(
    "/impound-processes/:processId/auction/reclassify-unrecoverable",
    requirePermission(AUCTION_PERMISSIONS.manage),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reclassifyUnrecoverable(request));
    }),
  );
  // Ω5P PR-13b — AVALIAÇÃO SIGILOSA (auction:appraise, art. 28): registra appraisal_amount + min_bid_amount na
  // designação da rodada (UPDATE do edital; NUNCA na cadeia). Permissão NOVA, mais estreita que impound:read.
  router.post(
    "/impound-processes/:processId/auction/appraisal",
    requirePermission(AUCTION_PERMISSIONS.appraise),
    requirePermission(AUCTION_PERMISSIONS.transition),
    internalConduct,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.setAppraisal(request));
    }),
  );
  // Ω5P PR-13b — máquina de VENDA (impound:transition; o auction.service resolve o gate + dispara a transição via
  // resolveTransition, guardas PURAS em impound.transitions). PREPARO → LOTE → ARREMATE → CONSUMAÇÃO.
  router.post(
    "/impound-processes/:processId/auction/prep",
    requirePermission(AUCTION_PERMISSIONS.manage),
    requirePermission(AUCTION_PERMISSIONS.transition),
    internalConduct,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.prepareForAuction(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/lot",
    requirePermission(AUCTION_PERMISSIONS.manage),
    requirePermission(AUCTION_PERMISSIONS.transition),
    internalConduct,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.lotForAuction(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/sale",
    requirePermission(AUCTION_PERMISSIONS.recordResult),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.recordSale(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/winner",
    requirePermission(AUCTION_PERMISSIONS.recordResult),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => { sendResult(response, await controller.recordWinner(request)); }),
  );
  // B-LEG-M06-05a — retirada física pelo arrematante (o GET .../auction projeta a versão vigente e a saída).
  router.post(
    "/impound-processes/:processId/auction/pickup-authorization",
    requirePermission(AUCTION_PERMISSIONS.pickup),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.authorizePickup(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace",
    requirePermission(AUCTION_PERMISSIONS.pickup),
    requirePermission(AUCTION_PERMISSIONS.transition),
    requirePermission(AUCTION_PERMISSIONS.pickupAuthorizationRevoke),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.replacePickupAuthorization(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/pickup",
    requirePermission(AUCTION_PERMISSIONS.pickup),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.recordPickup(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/close",
    requirePermission(AUCTION_PERMISSIONS.recordResult),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.closeAuction(request));
    }),
  );
  // Ω5P PR-13b — INADIMPLÊNCIA (art. 42; reintegra o lote) + RECLAMADO antes da venda (art. 26 §1º; reabre a liberação).
  router.post(
    "/impound-processes/:processId/auction/default",
    requirePermission(AUCTION_PERMISSIONS.recordResult),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.defaultAuction(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/reclaim",
    requirePermission(AUCTION_PERMISSIONS.reclaim),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reclaim(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/deserted",
    requirePermission(AUCTION_PERMISSIONS.recordResult),
    requirePermission(AUCTION_PERMISSIONS.reclaim),
    requirePermission(AUCTION_PERMISSIONS.transition),
    // O retorno de um veículo já loteado continua disponível na condução externa.
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.recordDesertedAfterLot(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/relot",
    requirePermission(AUCTION_PERMISSIONS.manage),
    requirePermission(AUCTION_PERMISSIONS.transition),
    internalConduct,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.relotForResale(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/withdraw-settled",
    requirePermission(AUCTION_PERMISSIONS.reclaim),
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.withdrawSettled(request));
    }),
  );
  // Ω5P PR-14a — LIQUIDAÇÃO em cascata §6º (I7). ZERO permissão nova: a distribuição é a consumação financeira do
  // AUCTION_CLOSED (mesmo cohort da máquina de leilão) → reusa impound:transition (escrita) / impound:read (leitura).
  // Path de 4 segmentos, sem colisão com os demais .../auction/*.
  router.get(
    "/impound-processes/:processId/auction/settlement",
    requirePermission(AUCTION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await settlementController.get(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/settlement",
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await settlementController.distribute(request));
    }),
  );
  // Ω5P PR-14b — CICLO do saldo ao ex-proprietário (§12; completa o I7). ZERO permissão nova (reusa impound:transition).
  // Paths de 5 segmentos — sub-rotas de .../settlement, sem colisão (Express casa exato). NÃO redistribui (state-change).
  router.post(
    "/impound-processes/:processId/auction/settlement/claim-balance",
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await settlementController.claimBalance(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/auction/settlement/revert-funset",
    requirePermission(AUCTION_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await settlementController.revertToFunset(request));
    }),
  );

  return router;
}

// ÚNICA saída do roteador: aqui o dinheiro some para quem não vê valores. Rota nova responde por aqui e já nasce coberta.
function sendResult(response: Response, result: ControllerResult): void {
  const body = result.body ?? { data: result.data };
  const readsMoney = canReadNonDebtMoney(response.req.tenantContext?.permissions ?? []);
  response.status(result.status ?? 200).json(readsMoney ? body : withoutAuctionMoney(body));
}
