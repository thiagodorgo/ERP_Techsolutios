import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { AuctionLotDispatchService } from "./auction-lot-dispatch.service.js";
import { createDefaultAuctionLotDispatchService } from "./auction.runtime.js";

export type AuctionLotDispatchServiceResolver = () => Promise<AuctionLotDispatchService>;

// B-LEG-M06-09 (F1) — controller do envio de lote ao leiloeiro. PII ausente das respostas: só o id
// (POST 201) e a listagem mínima (GET), nunca token/email além do email congelado do destinatário.
export class AuctionLotDispatchController {
  constructor(
    private readonly resolveService: AuctionLotDispatchServiceResolver = createDefaultAuctionLotDispatchService,
  ) {}

  async create(request: Request) {
    const actor = requireTenantContext(request);
    const result = await (await this.resolveService()).create(actor, readRouteParam(request.params.eventId), request.body ?? {});
    return { status: 201, body: { id: result.id } };
  }

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const items = await (await this.resolveService()).list(actor, readRouteParam(request.params.eventId));
    return { body: { items } };
  }

  async send(request: Request) {
    const actor = requireTenantContext(request);
    const result = await (await this.resolveService()).send(
      actor,
      readRouteParam(request.params.eventId),
      readRouteParam(request.params.dispatchId),
      request.body ?? {},
      false,
    );
    return { status: 202, body: { attempt_id: result.attemptId, status: "queued" } };
  }

  async resend(request: Request) {
    const actor = requireTenantContext(request);
    const result = await (await this.resolveService()).send(
      actor,
      readRouteParam(request.params.eventId),
      readRouteParam(request.params.dispatchId),
      request.body ?? {},
      true,
    );
    return { status: 202, body: { attempt_id: result.attemptId, status: "queued" } };
  }
}
