import { Router, type NextFunction, type Request, type Response } from "express";

import type { AuthorityMobileAuthService } from "./authority-mobile-auth.js";

// B-APP-AUTORIDADE-a — capacidades do PWA mobile da AUTORIDADE. M-16 (`AUTHORITY_MOBILE_CAPABILITIES`): a âncora do
// plano ordena EXATAMENTE 3 capacidades para a fatia a — request_removal, my_requests, profile. A negação estrutural
// de approve/reject/release NÃO é "ausência de rota crescente": os caminhos existem e FEcham em 403 FORBIDDEN (M-03).
export const AUTHORITY_MOBILE_CAPABILITIES = ["request_removal", "my_requests", "profile"] as const;

// M-03 (`AUTHORITY_MOBILE_FORBIDDEN_ACTIONS`): os verbos do outro papel (decidir liberação) são MOUNTADOS para
// responder 403 — negar POR PRESENÇA (não por omissão). Um atacante que adivinhe o caminho recebe 403, não 404.
export const AUTHORITY_MOBILE_FORBIDDEN_ACTIONS = ["approve", "reject", "release"] as const;

function readSessionToken(request: Request): string | undefined {
  const header = request.headers["x-authority-session"];
  if (typeof header === "string" && header.length > 0) return header;
  if (Array.isArray(header) && header.length > 0 && typeof header[0] === "string") return header[0];
  return undefined;
}

function readSocketIp(request: Request): string {
  if (typeof request.ip === "string" && request.ip.length > 0) return request.ip;
  if (typeof request.socket.remoteAddress === "string" && request.socket.remoteAddress.length > 0) {
    return request.socket.remoteAddress;
  }
  return "unknown";
}

function readUserAgent(request: Request): string | undefined {
  const header = request.headers["user-agent"];
  if (typeof header === "string" && header.length > 0) return header;
  return undefined;
}

// Monta as rotas da superfície MÓVEL da autoridade. O serviço é resolvido LAZYMENTE (injeção de app — o BFF móvel é
// um deploy separado; neste app o resolver pode ser undefined e as rotas de SESSÃO fecham em 503). As rotas
// FORBIDDEN e o fallback 404 NÃO dependem do serviço (falham fechado mesmo sem resolver configurado).
export function createAuthorityMobileRouter(
  getService: (() => Promise<AuthorityMobileAuthService>) | undefined,
): Router {
  const router = Router();

  async function resolveService(response: Response): Promise<AuthorityMobileAuthService | undefined> {
    if (!getService) {
      response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", message: "Mobile BFF not configured." } });
      return undefined;
    }
    try {
      return await getService();
    } catch {
      response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", message: "Mobile BFF not configured." } });
      return undefined;
    }
  }

  router.post("/challenge", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const result = await service.challenge({
      ip: readSocketIp(request),
      userAgent: readUserAgent(request),
    });
    if (result.kind === "rate_limited") {
      response.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many challenges. Try again later." } });
      return;
    }
    // Exatamente 3 chaves: challengeId, salt, difficulty — expiresAt NUNCA sai do BFF (janela efêmera é detalhe
    // interno; o 400 CHALLENGE_FAILED de um desafio vencido é a ÚNICA pista externa, sem oráculo).
    response.status(200).json({
      data: {
        challengeId: result.challenge.challengeId,
        salt: result.challenge.salt,
        difficulty: result.challenge.difficulty,
      },
    });
  });

  router.post("/bootstrap", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const result = await service.bootstrap(readSessionToken(request));
    if (result.kind === "session_invalid") {
      response.status(401).json({ error: { code: "SESSION_INVALID" } });
      return;
    }
    response.status(200).json({ data: result.value });
  });

  router.post("/logout", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const result = await service.logout(readSessionToken(request));
    response.status(200).json({ data: { revoked: result.kind === "revoked" } });
  });

  // M-03 — deny-by-PRESENCE: approve/reject/release respondem 403 FORBIDDEN COM ou SEM sessão (o papel de decidir
  // liberação NÃO existe no mobile da fatia a — mesmo um token válido não destrava). Não chama o serviço.
  for (const action of AUTHORITY_MOBILE_FORBIDDEN_ACTIONS) {
    router.post(`/${action}`, (_request: Request, response: Response) => {
      response.status(403).json({ error: { code: "FORBIDDEN" } });
    });
  }

  // Fallback 404 (método/verbo desconhecido na base /portal/v1/authority-mobile). Falha fechado — "não é desta casa".
  router.use((_request: Request, response: Response, _next: NextFunction) => {
    if (response.headersSent) return;
    response.status(404).json({ error: { code: "NOT_FOUND" } });
  });

  return router;
}