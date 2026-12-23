import type { NextFunction, Request, RequestHandler, Response } from "express";

import { env } from "../../config/env.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { classifyYardArea } from "./yard-areas.js";

// B-DEPLOY-ACESSOS-INICIAIS, fatia F6 — quem não vê a empresa inteira não entra em área que ainda não separa por pátio.
//
// Irmã da `createModuleGate`, montada em dois pontos de `src/app.ts`: em `/api/v1`, logo depois dela, e em
// `/api/v1/auth/users`, porque a redefinição de senha passa antes da trava de módulo. A classe de cada rota está em
// `yard-areas.ts`; rota sem linha conta como FECHADA.
//   1. sem ator de token: segue. O 401 do roteador fica como está, e o acesso por cabeçalho é recusado em produção;
//   2. a classe sai do caminho COMPLETO (`baseUrl` + `path`): dentro de uma montagem o `path` chega sem o começo;
//   3. só a FECHADA lê o banco. Empresa inteira segue; qualquer outro alcance, inclusive nenhum, recebe 403 antes de o
//      recurso ser lido, e por isso a recusa não diz se ele existe;
//      o administrador da organização sem alcance gravado vale como empresa inteira (`resolveActorReach`);
//   4. falha na leitura do alcance: 503. Nunca passa por falha.
// Com o servidor em memória (só teste e desenvolvimento; `src/config/env.ts` recusa em produção) não há alcance gravado.
export function createYardAreaGate(): RequestHandler {
  return async function yardAreaGate(request: Request, response: Response, next: NextFunction): Promise<void> {
    const actor = request.actor;
    if (!actor || env.CORE_SAAS_PERSISTENCE !== "prisma") {
      next();
      return;
    }

    if (classifyYardArea(request.method, `${request.baseUrl}${request.path}`).class !== "FECHADA") {
      next();
      return;
    }

    let scope: EffectiveUserAccessScope;
    try {
      scope = await resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId });
    } catch {
      response.status(503).json({
        error: { code: "SERVICE_UNAVAILABLE", reason: "access_scope_unavailable", message: "Não foi possível conferir o seu acesso agora. Tente de novo." },
      });
      return;
    }

    if (!scope.organizationWide) return denyArea(response);
    next();
  };
}

function denyArea(response: Response): void {
  response.status(403).json({
    error: {
      code: "FORBIDDEN",
      reason: "area_needs_whole_company",
      message: "Esta área ainda não separa por pátio. Só quem vê a empresa inteira entra.",
    },
  });
}
