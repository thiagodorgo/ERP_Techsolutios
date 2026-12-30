import type { RequestHandler, Response } from "express";
import { env } from "../../config/env.js";
import type { CutoverAdmissionEdge } from "./cutover-admission.js";

export interface CutoverAdmission {
  begin(tenantId: string, edge: CutoverAdmissionEdge): Promise<string | null | undefined>;
  complete(tenantId: string, id: string): Promise<void>;
}

export class CutoverInProgress extends Error {
  readonly reason = "cutover_in_progress";
  constructor() { super("cutover_in_progress"); }
}

async function runtimeAdmission(): Promise<CutoverAdmission | undefined> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined;
  const [{ prisma }, { createPrismaCutoverAdmission }] = await Promise.all([
    import("../../database/prisma.js"), import("./cutover-admission-prisma.js"),
  ]);
  return createPrismaCutoverAdmission(prisma);
}

/** Sem confirmação de conclusão, o recibo permanece para conferência. */
export async function beginCutoverWork(tenantId: string, edge: CutoverAdmissionEdge, port?: CutoverAdmission) {
  const admission = port ?? await runtimeAdmission();
  const id = admission ? await admission.begin(tenantId, edge) : null;
  if (id === undefined) throw new CutoverInProgress();
  return id === null ? undefined : () => admission!.complete(tenantId, id);
}

export async function runCutoverWork<T>(
  tenantId: string, edge: CutoverAdmissionEdge, work: () => Promise<T>,
  known: (result: T) => boolean, port?: CutoverAdmission,
): Promise<T> {
  const complete = await beginCutoverWork(tenantId, edge, port);
  const result = await work();
  if (known(result)) await complete?.();
  return result;
}

/** Para portais que já resolveram a organização pela sua própria autenticação. */
export function runPublicCutoverWork<T>(
  tenantId: string, work: () => Promise<T>, port?: CutoverAdmission,
): Promise<T> {
  return tenantId ? runCutoverWork(tenantId, "http", work, () => true, port) : work();
}

export function sendCutoverConflict(response: Response): void {
  response.status(409).json({ error: { code: "CONFLICT", reason: "cutover_in_progress", message: "Virada em andamento." } });
}

// Somente caminhos de leitura verificados. GET que grava ou emite URL passa pela admissão.
const reads = new Set(["/roles", "/navigation/menu"]);
const rollbackReadPath = /^\/legacy-import\/(?:rollback\/current|batches\/[^/]+\/rollback\/[^/]+)\/?$/i;
const rollbackActionPath = /^\/legacy-import\/batches\/[^/]+\/rollback\/(requests|[^/]+\/(approvals|execute-before-open|authorize-legacy-reopen|confirm-legacy-reopen|finalize-before-open|freeze-after-open|capture-after-open|events\/[^/]+\/confirm-reentry|finalize-after-open))\/?$/i;
const loadPath = /^\/legacy-import\/run\/?$/i;

function usesCutoverUnit(method: string, path: string): boolean {
  // Estas rotas consultam ou executam o corte na unidade própria. A carga
  // continua sujeita à comparação de identidade, lote, fase e dreno no alvo.
  return (method === "GET" && rollbackReadPath.test(path))
    || (method === "POST" && (rollbackActionPath.test(path) || loadPath.test(path)));
}

export function createCutoverHttpGuard(port?: CutoverAdmission): RequestHandler {
  return async (request, response, next) => {
    const tenantId = request.actor?.tenantId;
    if (!tenantId || tenantId === "platform" ||
        (request.method === "GET" && reads.has(request.path)) ||
        usesCutoverUnit(request.method, request.path)) {
      next();
      return;
    }
    try {
      const complete = await beginCutoverWork(tenantId, "http", port);
      if (complete) {
        response.once("finish", () => {
          if (response.statusCode < 500) void complete().catch(() => {
            // Sem confirmação de baixa, o dreno continua bloqueado.
          });
        });
      }
      next();
    } catch (error) {
      if (!(error instanceof CutoverInProgress)) return next(error);
      sendCutoverConflict(response);
    }
  };
}
