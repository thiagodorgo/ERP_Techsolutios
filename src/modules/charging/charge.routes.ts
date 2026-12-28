import { Router, type RequestHandler, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { UserNameResolver } from "../core-saas/users/user-name-resolver.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { ChargeController, type ChargeServiceResolver } from "./charge.controller.js";
import { createDefaultChargeService } from "./charge.service.js";
import { SettlementBlockedByStuckNfseError } from "./charge.types.js";
import { LOGO_MAX_BYTES } from "../branches/branch.service.js";
import { sendVerifiedLogoFile } from "../evidence/serve-verified-file.js";
import { M03_POWER_PERMISSIONS, M03_SCREEN_PERMISSIONS } from "./m03-access.contract.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// Ω5P PR-07 (D-Ω5P-CHG) — charging:read (ver ledger + memória de cálculo; distribuição ampla = impound:read) e
// charging:create (registrar REMOVAL/ADDITIONAL/ADJUSTMENT manual; gestão+admins). SEM charging:update/:delete
// (ledger AMOUNT-IMUTÁVEL — correção = ADJUSTMENT) e SEM charging:manage (permissão morta). A acumulação de DIÁRIA
// roda como SISTEMA (job, fora do RBAC HTTP).
// Ω5P PR-10a (D-Ω5P-07) — charging:settle: registrar a QUITAÇÃO (settled_* — ATO DE DINHEIRO; reconcilia por
// estorno + emite SETTLEMENT). Distribuição gestão+admins (= charging:create); NUNCA altera amount.
export const CHARGING_PERMISSIONS = {
  read: "charging:read",
  create: "charging:create",
  entryItems: "charging:entry_items",
  settle: "charging:settle",
} as const;

// R-9: o portão da simulação só vale quando a query traz asOf (presente, mesmo vazio ou repetido).
const requireProjection = requirePermission(M03_POWER_PERMISSIONS.project);
const requireProjectionPermissionWhenAsOf: RequestHandler = (request, response, next) => {
  if (request.query?.asOf === undefined) {
    next();
    return;
  }
  requireProjection(request, response, next).catch(next);
};

export function createChargeRouter(
  resolveService: ChargeServiceResolver = createDefaultChargeService,
  resolveUserName?: UserNameResolver,
): Router {
  const router = Router();
  const controller = new ChargeController(resolveService, resolveUserName);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/impound-processes/:processId/entry-charges",
    requireAnyPermission([CHARGING_PERMISSIONS.read, CHARGING_PERMISSIONS.entryItems]), // B-J5-PERM-OPERADOR recibo
    requirePermission(M03_SCREEN_PERMISSIONS.charges),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getEntryComposition(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/entry-charges",
    requirePermission(CHARGING_PERMISSIONS.entryItems), // M03-03c entry create
    requirePermission(M03_SCREEN_PERMISSIONS.charges), // M03-03c entry screen
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.registerEntryComposition(request));
    }),
  );

  router.get(
    "/impound-processes/:processId/entry-charge-options",
    requirePermission(CHARGING_PERMISSIONS.entryItems), // M03-03e options create
    requirePermission(M03_SCREEN_PERMISSIONS.charges), // M03-03e options screen
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.entryOptions(request));
    }),
  );

  router.get(
    "/impound-processes/:processId/charge-comments",
    requirePermission(CHARGING_PERMISSIONS.read),
    requirePermission(M03_SCREEN_PERMISSIONS.charges),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listComments(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/charge-comments",
    requirePermission(CHARGING_PERMISSIONS.create),
    requirePermission(M03_SCREEN_PERMISSIONS.charges),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createComment(request));
    }),
  );

  // Ledger de encargos (read-only via HTTP; DIÁRIA só pelo motor). Paths de 3 segmentos — sem colisão com o
  // router de impound (/impound-processes, /impound-processes/:id, .../events, .../verify, .../inspection, .../spot).
  router.get(
    "/impound-processes/:processId/charges",
    requirePermission(CHARGING_PERMISSIONS.read),
    requirePermission(M03_SCREEN_PERMISSIONS.charges),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );
  // Memória de cálculo (RN-DIA-06) — a base fiel da guia PDF client-side (PR-08). Path de 4 segmentos.
  // B-LEG-M03-03b (R-9): com ?asOf → simulação da retirada, que exige TAMBÉM charging:project (terceiro portão).
  // Sem asOf, comportamento e portões de hoje.
  router.get(
    "/impound-processes/:processId/charges/statement",
    requirePermission(CHARGING_PERMISSIONS.read),
    requirePermission(M03_SCREEN_PERMISSIONS.charges),
    requireProjectionPermissionWhenAsOf,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.statement(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/charges/removal",
    requirePermission(CHARGING_PERMISSIONS.create),
    requirePermission(M03_SCREEN_PERMISSIONS.charges),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createRemoval(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/charges",
    requirePermission(CHARGING_PERMISSIONS.create),
    requirePermission(M03_SCREEN_PERMISSIONS.charges),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );
  // B-FECHA-BALCAO-QUITACAO-TELA — PRÉVIA da quitação: os MESMOS dois portões do ato, nenhuma chave nova. Só leitura.
  router.get(
    "/impound-processes/:processId/charges/settlement-preview",
    requirePermission(CHARGING_PERMISSIONS.settle), // SETTLEMENT_PREVIEW_POWER
    requirePermission(M03_SCREEN_PERMISSIONS.settlement), // SETTLEMENT_PREVIEW_SCREEN
    handleAsyncRoute(async (request, response) => {
      await sendCounterSettlementResult(response, controller.settlementPreview(request));
    }),
  );
  // Ω5P PR-10a — QUITAÇÃO manual (charging:settle). Path de 4 segmentos — sem colisão com /charges (POST create),
  // /charges/statement (GET) nem com o router de release.
  router.post(
    "/impound-processes/:processId/charges/settle",
    requirePermission(CHARGING_PERMISSIONS.settle),
    requirePermission(M03_SCREEN_PERMISSIONS.settlement),
    handleAsyncRoute(async (request, response) => {
      await sendCounterSettlementResult(response, controller.settle(request));
    }),
  );
  // B-LEG-M03-04d — lista de recibos de quitação do processo: os MESMOS dois guards da leitura por id.
  router.get(
    "/impound-processes/:processId/settlement-receipts",
    requirePermission("impound:read"),
    requirePermission(M03_SCREEN_PERMISSIONS.financialReceipt), // SETTLEMENT_LIST_SCREEN
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listSettlementReceipts(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/settlement-receipt/:id",
    requirePermission("impound:read"),
    requirePermission(M03_SCREEN_PERMISSIONS.financialReceipt),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getSettlementReceipt(request));
    }),
  );
  // B-LEG-M03-08a — estorno da quitação lançada errada: a chave do estorno E a tela da quitação (nenhuma chave nova).
  router.post(
    "/impound-processes/:processId/settlement-receipt/:id/reverse",
    requirePermission(M03_POWER_PERMISSIONS.reverseSettlement),
    requirePermission(M03_SCREEN_PERMISSIONS.settlement),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reverseSettlement(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/settlement-receipt/:id/reverse/spots",
    requirePermission(M03_POWER_PERMISSIONS.reverseSettlement),
    requirePermission(M03_SCREEN_PERMISSIONS.settlement),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listSettlementReversalSpots(request));
    }),
  );
  // B-LEG-M03-04b (F2b) — logo CONGELADO do recibo: os mesmos dois guards de leitura, sem permissão nova; entrega
  // pelo egresso endurecido do logo (stream verificado, sem URL assinada nem storage key).
  router.get(
    "/impound-processes/:processId/settlement-receipt/:id/logo",
    requirePermission("impound:read"),
    requirePermission(M03_SCREEN_PERMISSIONS.financialReceipt),
    handleAsyncRoute(async (request, response) => {
      const { file } = await controller.getSettlementReceiptLogo(request);
      response.status(200);
      void sendVerifiedLogoFile(response, file, LOGO_MAX_BYTES);
    }),
  );

  return router;
}

async function sendCounterSettlementResult(response: Response, result: Promise<ControllerResult>): Promise<void> {
  try {
    sendResult(response, await result);
  } catch (error) {
    if (!(error instanceof SettlementBlockedByStuckNfseError)) throw error;
    const { statusCode, code, reason, message, count } = error;
    response.status(statusCode).json({ error: { code, reason, message, count } });
  }
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
