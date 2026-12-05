// B-LEG-M08-04 — rotas da fila de duplicadas, do aviso de pessoa parecida e da fusão/desfusão.
// Registradas ANTES de `/parties/:partyId` (senão `duplicates` e `merges` cairiam no parâmetro).
// A tela só molda; quem decide é a permissão checada aqui e a organização do ator no serviço.
import type { Request, Response, Router } from "express";
import { requirePermission, requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../../core-saas/routes/http.js";
import { toPartyDto } from "../party.dto.js";
import type { PartyDuplicatePair } from "./party-dedup.js";
import type { PartyMergeService } from "./party-merge.service.js";
import type { ActiveMerge, PartyMergeEventRecord } from "./party-merge.types.js";

export type PartyMergeServiceResolver = () => Promise<PartyMergeService>;

// A fila e o aviso mostram SEMPRE o cadastro mascarado (como a lista de Pessoas): o dado completo só se
// abre por `GET /parties/:partyId/personal-data`, que exige finalidade e fica registrado.
function pairDto(pair: PartyDuplicatePair) {
  return { target: toPartyDto(pair.target, false), merged: toPartyDto(pair.merged, false), signals: pair.signals };
}

function eventDto(event: PartyMergeEventRecord) {
  return {
    id: event.id,
    action: event.action,
    targetPartyId: event.targetPartyId,
    mergedPartyId: event.mergedPartyId,
    reason: event.reason,
    actorId: event.actorId ?? null,
    movedRoles: event.movedRoleIds.length,
    createdAt: event.createdAt.toISOString(),
  };
}

function activeDto(item: ActiveMerge) {
  return {
    event: eventDto(item.event),
    target: item.target ? toPartyDto(item.target, false) : null,
    merged: item.merged ? toPartyDto(item.merged, false) : null,
  };
}

function send(res: Response, status: number, data: unknown): void {
  res.status(status).json({ data });
}

export function registerPartyMergeRoutes(router: Router, resolve: PartyMergeServiceResolver): void {
  const actor = (req: Request) => requireTenantContext(req);
  router.get(
    "/parties/duplicates",
    requirePermission("parties:merge"),
    handleAsyncRoute(async (req, res) => {
      const queue = await (await resolve()).duplicates(actor(req), req.query as Record<string, unknown>);
      send(res, 200, { ...queue, rows: queue.rows.map(pairDto) });
    }),
  );
  router.post(
    "/parties/similar",
    requirePermission("parties:create"),
    handleAsyncRoute(async (req, res) => {
      const rows = await (await resolve()).similar(actor(req), (req.body ?? {}) as Record<string, unknown>);
      send(res, 200, rows.map((row) => ({ party: toPartyDto(row.party, false), signals: row.signals })));
    }),
  );
  router.get(
    "/parties/merges",
    requirePermission("parties:merge"),
    handleAsyncRoute(async (req, res) => {
      const rows = await (await resolve()).activeMerges(actor(req), req.query as Record<string, unknown>);
      send(res, 200, rows.map(activeDto));
    }),
  );
  router.post(
    "/parties/merges",
    requirePermission("parties:merge"),
    handleAsyncRoute(async (req, res) => {
      const event = await (await resolve()).merge(actor(req), (req.body ?? {}) as Record<string, unknown>);
      send(res, 201, eventDto(event));
    }),
  );
  router.post(
    "/parties/:partyId/unmerge",
    requirePermission("parties:merge"),
    handleAsyncRoute(async (req, res) => {
      const event = await (await resolve()).unmerge(actor(req), readRouteParam(req.params.partyId), (req.body ?? {}) as Record<string, unknown>);
      send(res, 201, eventDto(event));
    }),
  );
}
