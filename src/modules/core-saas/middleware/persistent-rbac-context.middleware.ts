import type { Prisma, PrismaClient } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";

import { env } from "../../../config/env.js";
import { isTransientDbError } from "../../../database/transient-db-error.js";
import { readEffectiveReachInTx } from "../access-scope/effective-reach.js";
import type { Permission } from "../permissions/catalog.js";
import type { PersistentAuthorizationResult } from "../services/persistent-authorization.service.js";
import type { AuthenticatedActor as CoreAuthenticatedActor } from "../types/core-saas.types.js";

export type PersistentAuthorizationResolver = (input: {
  readonly tenantId: string;
  readonly userId: string;
}) => Promise<PersistentAuthorizationResult>;

type PersistentRbacContextMiddlewareOptions = {
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
  readonly allowPlatformControlPlaneContext?: boolean;
};

let defaultResolverPromise: Promise<PersistentAuthorizationResolver | null> | undefined;

// Um pedido, de consulta ou de gravação, atravessa dezenas de roteadores: a permissão é lida no banco uma vez e vale para
// a mesma pessoa e organização até o fim DESTE pedido, nunca para outro. Permissão retirada vale no pedido seguinte.
// Resolvedor injetado pela rota não entra aqui, e quem confere de novo dentro da própria gravação continua conferindo.
const defaultAuthorizationByRequest = new WeakMap<Request, {
  readonly tenantId: string;
  readonly userId: string;
  readonly result: Promise<PersistentAuthorizationResult>;
}>();

// B-LEG-M04-02a (§3.1) — o contexto do ator carrega também as negações individuais VIGENTES. O campo é
// OPCIONAL e só a regra por lado do Financeiro o lê (`readDeniedPermissions` abaixo); os demais consumidores
// continuam recebendo o mesmo `CoreAuthenticatedActor` de sempre.
type TenantContextWithDeniedPermissions = CoreAuthenticatedActor & {
  readonly deniedPermissions?: readonly Permission[];
};

export function readDeniedPermissions(context: CoreAuthenticatedActor | undefined): readonly Permission[] {
  return (context as TenantContextWithDeniedPermissions | undefined)?.deniedPermissions ?? [];
}

export function createPersistentRbacContextMiddleware(
  options: PersistentRbacContextMiddlewareOptions = {},
) {
  return async (
    request: Request,
    response: Response,
    next: NextFunction,
  ): Promise<void> => {
    if (!request.actor) {
      next();
      return;
    }

    // Opt-in exclusivo de superfícies do plano de controle. "platform" não é um
    // Tenant persistido (UUID); os demais consumidores permanecem fail-closed por padrão.
    if (
      options.allowPlatformControlPlaneContext &&
      request.actor.tenantId === "platform"
    ) {
      next();
      return;
    }

    try {
      const resolver =
        options.resolveAuthorization ?? (await getDefaultPersistentAuthorizationResolver());

      if (!resolver) {
        next();
        return;
      }

      const { tenantId, userId } = request.actor;
      const reusable = !options.resolveAuthorization;
      const cached = reusable ? defaultAuthorizationByRequest.get(request) : undefined;
      const pending = cached?.tenantId === tenantId && cached.userId === userId
        ? cached.result
        : resolver({ tenantId, userId });
      if (reusable && pending !== cached?.result) {
        defaultAuthorizationByRequest.set(request, { tenantId, userId, result: pending });
      }
      const authorization = await pending;

      const context: TenantContextWithDeniedPermissions = {
        tenantId: request.actor.tenantId,
        userId: request.actor.userId,
        roles: [...authorization.roles],
        permissions: [...authorization.permissions],
        explicitPermissions: false,
        // Resolvedores injetados por chamadores anteriores a este campo podem não devolvê-lo: ausente = vazio.
        deniedPermissions: [...(authorization.deniedPermissions ?? [])],
      };
      request.tenantContext = context;

      next();
    } catch (error) {
      // CA-05 (B-GRV-TESTES-1026 F3): registrar ANTES de responder; a resposta não muda (byte a byte).
      // Contexto limitado a { err, method, path } — path sem query; nada de tenant/user/e-mail/token
      // (a fábrica do logger saneia `err`).
      request.log?.error(
        {
          err: error,
          method: request.method,
          path: (request.originalUrl ?? request.url).split("?")[0],
        },
        "authorization context resolution failed",
      );

      // B-500-SERVIDOR-CHEIO — falha TRANSITÓRIA do banco (pool saturado / transação expirada: P2028,
      // P2034, P2024, 40P01, 40001, 55P03) vira 503 "tente de novo": o servidor está só ocupado, não
      // quebrado; o cliente não deve tratar como erro definitivo nem deslogar. O resto continua 500
      // (defeito real). Fail-closed: em nenhum caso o request segue para a rota — sem next() o guard de
      // permissão nega quando o contexto falta.
      if (isTransientDbError(error)) {
        response.setHeader("Retry-After", "2");
        response.status(503).json({
          error: {
            code: "SERVICE_UNAVAILABLE",
            reason: "authorization_context_busy",
            message: "O sistema está ocupado. Tente de novo em instantes.",
          },
        });
        return;
      }

      response.status(500).json({
        error: {
          code: "AUTHORIZATION_CONTEXT_ERROR",
          message: "Unable to resolve authorization context.",
        },
      });
    }
  };
}

async function getDefaultPersistentAuthorizationResolver(): Promise<PersistentAuthorizationResolver | null> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return null;
  }

  defaultResolverPromise ??= createDefaultPersistentAuthorizationResolver();

  try {
    return await defaultResolverPromise;
  } catch (error) {
    defaultResolverPromise = undefined;
    throw error;
  }
}

async function createDefaultPersistentAuthorizationResolver(): Promise<PersistentAuthorizationResolver> {
  const { prisma } = await import("../../../database/prisma.js");

  return createPersistentAuthorizationResolver(prisma);
}

// B-USERS-ACESSO-SEG (S4) — a fiação do resolvedor, exportada para ser medida com o cliente que o
// teste escolher (o papel efêmero NOSUPERUSER NOBYPASSRLS). O padrão de produção é esta mesma
// função com o cliente global. O status do usuário é lido na MESMA transação RLS dos papéis. Os
// imports continuam preguiçosos (carregados uma vez, no primeiro uso): o modo memória não abre
// Prisma (tests/persistent-rbac-middleware.test.ts).
export function createPersistentAuthorizationResolver(
  source: PrismaClient | { readonly transaction: Prisma.TransactionClient },
  { ignoreIndividualGrants, includeTargetState }: { readonly ignoreIndividualGrants?: boolean; readonly includeTargetState?: boolean } = {},
): PersistentAuthorizationResolver {
  let dependencies:
    | Promise<
        [
          typeof import("../../../database/rls.js"),
          typeof import("../repositories/index.js"),
          typeof import("../services/persistent-authorization.service.js"),
        ]
      >
    | undefined;

  return async (input) => {
    const [{ setTenantRlsContext, withTenantRls }, { RoleRepository, UserPermissionGrantRepository, UserRoleRepository }, { PersistentAuthorizationService }] =
      await (dependencies ??= Promise.all([
        import("../../../database/rls.js"),
        import("../repositories/index.js"),
        import("../services/persistent-authorization.service.js"),
      ]));

    const resolveInTransaction = async (tx: Prisma.TransactionClient) => {
      const service = new PersistentAuthorizationService(
        new UserRoleRepository(tx),
        new RoleRepository(tx),
        {
          // Status do usuário e a marca da senha provisória (P-SEG-2), numa leitura só, sob o GUC da
          // organização do ator.
          findStatusForTenant: async (userId, tenantId) => {
            const user = await tx.user.findFirst({
              where: { id: userId, tenant_id: tenantId },
              select: { status: true, local_auth_credentials: { select: { must_change_password: true } } },
            });

            return user
              ? {
                  status: user.status,
                  mustChangePassword: user.local_auth_credentials.some((credential) => credential.must_change_password),
                }
              : null;
          },
        },
        ignoreIndividualGrants ? undefined : new UserPermissionGrantRepository(tx),
        undefined,
        undefined,
        actor => readEffectiveReachInTx(tx, actor),
      );

      return service.resolveForActor(input, { includeTargetState });
    };

    if ("transaction" in source) {
      // O CLI já abriu o snapshot somente leitura. As permissões usam o mesmo snapshot do alcance.
      await setTenantRlsContext(source.transaction, input.tenantId);
      return resolveInTransaction(source.transaction);
    }

    return withTenantRls(source, input.tenantId, resolveInTransaction);
  };
}
