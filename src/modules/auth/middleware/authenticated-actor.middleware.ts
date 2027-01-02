import type { NextFunction, Request, Response } from "express";

import { verifyAccessToken } from "../services/jwt.service.js";
import { personalDataAccess } from "../services/personal-data-access.service.js";
import { sessionLiveness, type SessionLivenessVerdict } from "../services/session-liveness.service.js";
import type {
  AuthenticatedActor,
  AuthenticatedTokenPayload,
  RequestActor,
} from "../types/auth.types.js";

declare module "express-serve-static-core" {
  interface Request {
    actor?: AuthenticatedActor;
  }
}

// Leitura não é recusada: a tela recomeça sozinha na organização nova.
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function permitsPersonalDataCompletion(method: string, path: string): boolean {
  return method === 'PATCH' && path === '/users/me/personal-data';
}

export type AttachAuthenticatedActorOptions = {
  readonly acceptPasswordChangeSession?: boolean;
};

// B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA) — o portão é o ÚNICO verificador do access token e está em todas as
// montagens; aqui ele também confere, a cada requisição, se a sessão do token está viva e o usuário ativo
// (`session-liveness.service.ts`). As conferências rodam UMA vez por requisição (memo): uma requisição atravessa dezenas
// de montagens do portão, e a primeira confere enquanto as outras reaproveitam o mesmo veredito (T14). WeakMap: o
// veredito some com a requisição. Ele vale só para o MESMO texto de token: cabeçalho trocado no meio confere tudo de novo.
// O que fica guardado é a promessa, então recusa continua recusa. Escopo e organização da tela seguem em cada portão.
type TokenChecks = {
  readonly token: string;
  readonly payload: Promise<AuthenticatedTokenPayload>;
  liveness?: Promise<SessionLivenessVerdict>;
  personalData?: Promise<boolean>;
};

const checksByRequest = new WeakMap<Request, TokenChecks>();

function checksFor(request: Request, token: string): TokenChecks {
  const cached = checksByRequest.get(request);

  if (cached?.token === token) {
    return cached;
  }

  const checks: TokenChecks = { token, payload: verifyAccessToken(token) };

  checksByRequest.set(request, checks);

  return checks;
}

// A validade continua conferida em cada portão, com a mesma régua da assinatura (segundo inteiro, limite excluído).
function assertNotExpired(payload: AuthenticatedTokenPayload): void {
  if (payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error("Expired access token.");
  }
}

function checkSessionLivenessOnce(
  checks: TokenChecks,
  payload: AuthenticatedTokenPayload,
): Promise<SessionLivenessVerdict> {
  return (checks.liveness ??= sessionLiveness.check({
    userId: payload.sub,
    tenantId: payload.tenant_id,
    ...(payload.sid ? { sessionId: payload.sid } : {}),
  }));
}

export function attachAuthenticatedActor(options: AttachAuthenticatedActorOptions = {}) {
  return async (
    request: Request,
    response: Response,
    next: NextFunction,
  ): Promise<void> => {
    const authorizationHeader = readHeader(request, "authorization");

    if (!authorizationHeader) {
      next();
      return;
    }

    const token = parseBearerToken(authorizationHeader);

    if (!token) {
      sendInvalidToken(response);
      return;
    }

    try {
      const checks = checksFor(request, token);
      const payload = await checks.payload;
      assertNotExpired(payload);
      let verdict: SessionLivenessVerdict;

      // A sessão é conferida ANTES do escopo restrito: a provisória com sessão viva segue no 403 dela (R8 do plano).
      // Falha da conferência (banco fora, tempo esgotado) é 503 e NUNCA 401: 401 desloga os clientes, e banco
      // instável não pode derrubar a sessão de todo mundo.
      try {
        verdict = await checkSessionLivenessOnce(checks, payload);
      } catch {
        sendSessionCheckUnavailable(response);
        return;
      }

      if (verdict === "inactive") {
        sendSessionInactive(response);
        return;
      }

      let personalRestricted = payload.scope === "personal_data_restricted";
      if (payload.scope !== "password_change" && !personalRestricted) {
        try {
          checks.personalData ??= personalDataAccess.check({ tenantId: payload.tenant_id, userId: payload.sub });
          personalRestricted = await checks.personalData;
        } catch {
          sendSessionCheckUnavailable(response);
          return;
        }
      }
      if (personalRestricted && !(request.originalUrl.split("?")[0] === "/api/v1/users/me/personal-data" && permitsPersonalDataCompletion(request.method, "/users/me/personal-data"))) {
        response.status(403).json({ error: { code: "personal_data_restricted" } });
        return;
      }

      if (payload.scope === "password_change" && options.acceptPasswordChangeSession !== true) {
        sendPasswordChangeRequired(response);
        return;
      }

      // O cabeçalho diz de qual organização é a TELA que pediu, e SÓ recusa: nunca escolhe nem concede organização, que
      // continua sendo a da sessão. Sem ele (aplicativo, portais, integrações) nada muda. 409, e não 401, que derruba a sessão.
      const screenOrganization = readHeader(request, "x-screen-organization");

      if (screenOrganization && !READ_METHODS.has(request.method) && screenOrganization !== payload.tenant_id) {
        sendScreenOrganizationMismatch(response);
        return;
      }

      request.actor = {
        userId: payload.sub,
        tenantId: payload.tenant_id,
        email: payload.email,
        roles: [...payload.roles],
        ...(payload.scope ? { sessionScope: payload.scope } : {}),
        ...(payload.sid ? { sessionId: payload.sid } : {}),
        authType: "jwt",
      };

      next();
    } catch {
      sendInvalidToken(response);
    }
  };
}

export function getAuthenticatedActor(request: Request): AuthenticatedActor | undefined {
  return request.actor;
}

export function hasAuthenticatedActor(request: Request): boolean {
  return request.actor !== undefined;
}

export function resolveRequestActor(request: Request): RequestActor | null {
  if (request.actor) {
    return request.actor;
  }

  const tenantId = readHeader(request, "x-tenant-id");
  const userId =
    readHeader(request, "x-user-id") ?? readHeader(request, "x-actor-user-id");
  const roles = parseHeaderList(
    readHeader(request, "x-role") ?? readHeader(request, "x-roles"),
  );
  const permissions = parseHeaderList(readHeader(request, "x-permissions"));

  if (!tenantId && !userId && roles.length === 0 && permissions.length === 0) {
    return null;
  }

  return {
    ...(userId ? { userId } : {}),
    ...(tenantId ? { tenantId } : {}),
    roles,
    permissions,
    authType: "legacy_headers",
  };
}

function parseBearerToken(authorizationHeader: string): string | null {
  const [scheme, token, ...extraParts] = authorizationHeader.split(/\s+/);

  if (scheme?.toLowerCase() !== "bearer" || !token || extraParts.length > 0) {
    return null;
  }

  return token;
}

function parseHeaderList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function readHeader(request: Request, headerName: string): string | undefined {
  const value = request.header(headerName);

  return value?.trim() || undefined;
}

function sendInvalidToken(response: Response): void {
  response.status(401).json({
    error: {
      code: "INVALID_TOKEN",
      message: "Invalid or expired access token.",
    },
  });
}

// Sessão revogada, vencida ou alheia, ou usuário desativado: o MESMO 401 do token inválido (código e mensagem
// fixos), com o `reason` que diz qual recusa foi.
function sendSessionInactive(response: Response): void {
  response.status(401).json({
    error: {
      code: "INVALID_TOKEN",
      reason: "session_inactive",
      message: "Invalid or expired access token.",
    },
  });
}

function sendSessionCheckUnavailable(response: Response): void {
  response.status(503).json({
    error: {
      code: "SERVICE_UNAVAILABLE",
      reason: "session_check_unavailable",
      message: "Unable to verify the session right now. Try again.",
    },
  });
}

function sendScreenOrganizationMismatch(response: Response): void {
  response.status(409).json({
    error: {
      code: "ORGANIZATION_CHANGED",
      reason: "screen_organization_mismatch",
      message: "The screen belongs to another organization. Nothing was saved.",
    },
  });
}

function sendPasswordChangeRequired(response: Response): void {
  response.status(403).json({
    error: {
      code: "FORBIDDEN",
      reason: "password_change_required",
      message: "Password change is required before this action.",
    },
  });
}
