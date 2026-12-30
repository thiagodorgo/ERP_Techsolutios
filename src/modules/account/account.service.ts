// B-CONFIGURACOES-USUARIO (F1) — a conta da própria pessoa: dados, preferências e apelido.
// Toda função recebe a organização e a pessoa SÓ da sessão (`request.actor`, o token). Nada do corpo, do endereço ou
// de cabeçalho vira identidade (CA-03).

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { resolveKnownRolePermissions } from "../auth/auth-runtime.js";
import { requiresSecondFactorForAccess } from "../auth/services/second-factor-policy.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import {
  AccountError,
  accountPreferencesFrom,
  dropHiddenDefaultYard,
  invalidPreference,
  nicknameNotAllowed,
  parseAccountPreferencesPatch,
  type AccountPreferenceKey,
  type AccountPreferences,
  type AccountPreferencesPatch,
} from "./account-preferences.js";
import { isNicknameAllowed } from "./nickname.rules.js";

export type AccountActor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly string[];
};

export type OwnScope = { readonly tenantId: string; readonly userId: string };

export type AccountSnapshot = {
  readonly user: { readonly name: string; readonly email: string };
  readonly preferences: AccountPreferences;
  readonly organizationWide: boolean;
  readonly yards: readonly { readonly id: string; readonly name: string }[];
  readonly hasPhoto: boolean;
};

export type OwnSecuritySnapshot = {
  readonly enrollment: { readonly status: string } | null;
  readonly unusedRecoveryCodes: number;
  /** Permissões dadas direto à pessoa e valendo agora: algumas obrigam o segundo fator. */
  readonly grantedPermissions: readonly string[];
};

export type AccountSecurityData = {
  readonly secondFactorActive: boolean;
  readonly secondFactorRequired: boolean;
  readonly recoveryCodesRemaining: number;
};

/** Passada pelo serviço ao repositório: confere o apelido contra o nome e o apelido das outras pessoas ativas. */
export type NicknameGuard = (nickname: string, otherNames: readonly string[]) => void;

export interface AccountStore {
  loadAccount(scope: OwnScope): Promise<AccountSnapshot | null>;
  loadPreferences(scope: OwnScope): Promise<AccountPreferences | null>;
  applyPatch(scope: OwnScope, patch: AccountPreferencesPatch, guard: NicknameGuard): Promise<AccountPreferences | null>;
  /**
   * F6 — dos ids pedidos, só os pátios que EXISTEM na organização e que a pessoa enxerga pelo alcance efetivo
   * (organizationWide ⇒ todos os existentes). Método opcional: sem ele, `defaultYard` não é gravado (fail-closed)
   * e o gravado volta sem filtro (dublês antigos nunca guardaram pátio padrão).
   */
  filterVisibleYards?(scope: OwnScope, yardIds: readonly string[]): Promise<readonly string[]>;
}

export interface AccountSecurityStore {
  loadSecurity(scope: OwnScope): Promise<OwnSecuritySnapshot>;
}

export type AccountData = {
  readonly name: string;
  readonly email: string;
  readonly nickname: string | null;
  readonly roles: readonly string[];
  readonly access: {
    readonly organizationWide: boolean;
    readonly yards: readonly { readonly id: string; readonly name: string }[];
  };
  readonly hasPhoto: boolean;
};

// A pessoa e a organização saem do token. O que vier em `body` (ou no endereço) é IGNORADO: id de outra pessoa no corpo
// nunca muda de quem é a conta consultada ou alterada.
function ownScope(actor: AccountActor, body: unknown): OwnScope {
  void body;
  const userId = actor.userId;
  return { tenantId: actor.tenantId, userId };
}

function accountNotFound(): AccountError {
  return new AccountError(404, "NOT_FOUND", "account_not_found", "Conta não encontrada.");
}

const assertNickname: NicknameGuard = (nickname, otherNames) => {
  if (!isNicknameAllowed(nickname, otherNames)) throw nicknameNotAllowed();
};

export class AccountService {
  constructor(
    private readonly store: AccountStore,
    private readonly securityStore?: AccountSecurityStore,
  ) {}

  async getAccount(actor: AccountActor, body?: unknown): Promise<AccountData> {
    const snapshot = await this.store.loadAccount(ownScope(actor, body));
    if (!snapshot) throw accountNotFound();
    const { user, preferences } = snapshot;
    return {
      name: user.name,
      email: user.email,
      nickname: preferences.nickname ?? null,
      roles: [...actor.roles],
      access: { organizationWide: snapshot.organizationWide, yards: snapshot.yards },
      hasPhoto: snapshot.hasPhoto,
    };
  }

  async getPreferences(actor: AccountActor, body?: unknown): Promise<AccountPreferences> {
    const scope = ownScope(actor, body);
    const preferences = await this.store.loadPreferences(scope);
    if (!preferences) throw accountNotFound();
    return this.withVisibleDefaultYard(scope, preferences);
  }

  async patchPreferences(actor: AccountActor, body: unknown): Promise<AccountPreferences> {
    const scope = ownScope(actor, body);
    const patch = parseAccountPreferencesPatch(body);
    const defaultYard = patch.set.defaultYard;
    let visibleYards: readonly string[] | undefined;
    if (this.store.filterVisibleYards) {
      const yardToCheck = defaultYard ?? (patch.remove.includes("defaultYard")
        ? undefined
        : (await this.store.loadPreferences(scope))?.defaultYard);
      visibleYards = yardToCheck === undefined ? [] : await this.store.filterVisibleYards(scope, [yardToCheck]);
    }
    if (defaultYard !== undefined && !visibleYards?.includes(defaultYard)) {
      throw invalidPreference("defaultYard");
    }
    const saved = await this.store.applyPatch(scope, patch, assertNickname);
    if (!saved) throw accountNotFound();
    // A resposta só usa o alcance conferido antes da gravação. Um pátio gravado em paralelo pode ser omitido.
    return visibleYards === undefined ? saved : dropHiddenDefaultYard(saved, visibleYards);
  }

  /** F6 — perdeu o acesso ao pátio gravado ⇒ a leitura o ignora (o gravado não é apagado; decoração não concede acesso). */
  private async withVisibleDefaultYard(scope: OwnScope, preferences: AccountPreferences): Promise<AccountPreferences> {
    if (preferences.defaultYard === undefined || !this.store.filterVisibleYards) return preferences;
    const visible = await this.store.filterVisibleYards(scope, [preferences.defaultYard]);
    return dropHiddenDefaultYard(preferences, visible);
  }

  // F2 — a situação do segundo fator, pela MESMA regra da entrada (`second-factor-policy.ts`). Cadastro começado e não
  // confirmado não é segundo fator ativo.
  async getSecurity(actor: AccountActor, body?: unknown): Promise<AccountSecurityData> {
    if (!this.securityStore) throw accountNotFound();
    const { enrollment, unusedRecoveryCodes, grantedPermissions } = await this.securityStore.loadSecurity(ownScope(actor, body));
    return {
      secondFactorActive: enrollment?.status === "active",
      secondFactorRequired: requiresSecondFactorForAccess({
        roles: actor.roles,
        permissions: [...resolveKnownRolePermissions(actor.roles), ...grantedPermissions],
      }),
      recoveryCodesRemaining: enrollment?.status !== "active" ? 0 : unusedRecoveryCodes,
    };
  }
}

type NameRow = { name: string; nickname: string | null };

export class PrismaAccountStore implements AccountStore, AccountSecurityStore {
  constructor(private readonly prismaClient: PrismaClient) {}

  async loadAccount(scope: OwnScope): Promise<AccountSnapshot | null> {
    return withTenantRls(this.prismaClient, scope.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ name: string; email: string; account: unknown }>>`
        SELECT name, email, ui_preferences -> 'account' AS account
        FROM users
        WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid
      `;
      const row = rows[0];
      if (!row) return null;

      const accessScope = await readEffectiveReachInTx(tx, scope);
      const yards = accessScope.organizationWide || accessScope.yardIds.size === 0
        ? []
        : await tx.yard.findMany({
            where: { tenant_id: scope.tenantId, id: { in: [...accessScope.yardIds] } },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
          });
      const photos = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM attachments
        WHERE tenant_id = ${scope.tenantId}::uuid
          AND entity_type = 'user_profile_photo'
          AND entity_id = ${scope.userId}::uuid
          AND status = 'stored'
          AND deleted_at IS NULL
        LIMIT 1
      `;

      return {
        user: { name: row.name, email: row.email },
        preferences: accountPreferencesFrom(row.account),
        organizationWide: accessScope.organizationWide,
        yards,
        hasPhoto: photos.length > 0,
      };
    });
  }

  async loadPreferences(scope: OwnScope): Promise<AccountPreferences | null> {
    return withTenantRls(this.prismaClient, scope.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ account: unknown }>>`
        SELECT ui_preferences -> 'account' AS account
        FROM users
        WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid
      `;
      return rows[0] ? accountPreferencesFrom(rows[0].account) : null;
    });
  }

  // F6 — dos ids pedidos, só os que EXISTEM na organização e cabem no alcance efetivo da pessoa (o mesmo leitor
  // canônico de loadAccount). withTenantRls + where tenant_id: pátio de outra organização nunca volta.
  async filterVisibleYards(scope: OwnScope, yardIds: readonly string[]): Promise<readonly string[]> {
    if (yardIds.length === 0) return [];
    return withTenantRls(this.prismaClient, scope.tenantId, async (tx) => {
      const accessScope = await readEffectiveReachInTx(tx, scope);
      const existing = await tx.yard.findMany({
        where: { tenant_id: scope.tenantId, id: { in: [...yardIds] } },
        select: { id: true },
      });
      return existing.map((yard) => yard.id).filter((id) => accessScope.organizationWide || accessScope.yardIds.has(id));
    });
  }

  async loadSecurity(scope: OwnScope): Promise<OwnSecuritySnapshot> {
    return withTenantRls(this.prismaClient, scope.tenantId, async (tx) => {
      const enrollment = await tx.mfaEnrollment.findUnique({
        where: { tenant_id_user_id: { tenant_id: scope.tenantId, user_id: scope.userId } },
        select: { status: true },
      });
      const unusedRecoveryCodes = await tx.mfaRecoveryCode.count({
        where: { tenant_id: scope.tenantId, user_id: scope.userId, used_at: null },
      });
      const now = new Date();
      const grants = await tx.userPermissionGrant.findMany({
        where: {
          tenant_id: scope.tenantId,
          user_id: scope.userId,
          effect: "allow",
          revoked_at: null,
          starts_at: { lte: now },
          OR: [{ expires_at: null }, { expires_at: { gt: now } }],
        },
        select: { permission: { select: { key: true } } },
      });
      return { enrollment, unusedRecoveryCodes, grantedPermissions: grants.map((grant) => grant.permission.key) };
    });
  }

  async applyPatch(scope: OwnScope, patch: AccountPreferencesPatch, guard: NicknameGuard): Promise<AccountPreferences | null> {
    return withTenantRls(this.prismaClient, scope.tenantId, async (tx) => {
      const nickname = patch.set.nickname;
      // Apelido repetido: o nome e o apelido das OUTRAS pessoas ativas. Duas pessoas escolhendo o mesmo apelido ao mesmo
      // tempo se enfileiram numa trava por organização, que vale até o fim da transação; a segunda já enxerga a primeira.
      if (nickname !== undefined) {
        await acquireNamedLockExclusive(tx, `account-alias:${scope.tenantId}`);
        const others = await tx.$queryRaw<NameRow[]>`
          SELECT name, ui_preferences -> 'account' ->> 'nickname' AS nickname
          FROM users
          WHERE tenant_id = ${scope.tenantId}::uuid AND status = 'active' AND id <> ${scope.userId}::uuid
        `;
        guard(nickname, others.flatMap((row) => (row.nickname ? [row.name, row.nickname] : [row.name])));
      }

      const setKeys = Object.keys(patch.set) as AccountPreferenceKey[];
      const changedKeys = [...setKeys, ...patch.remove];
      if (changedKeys.length === 0) {
        const rows = await tx.$queryRaw<Array<{ account: unknown }>>`
          SELECT ui_preferences -> 'account' AS account
          FROM users
          WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid
        `;
        return rows[0] ? accountPreferencesFrom(rows[0].account) : null;
      }

      // UM `UPDATE` só: junta as chaves novas à chave `account` e tira as que voltam ao padrão, sem ler antes. Duas
      // gravações ao mesmo tempo se enfileiram na linha e a segunda refaz a conta em cima da primeira: nenhuma apaga
      // a outra (CA-02). Coluna vazia ou com JSON `null` parte de `{}`.
      const { listColumns, ...set } = patch.set;
      const setJson = JSON.stringify(set);
      const listColumnsJson = listColumns === undefined ? null : JSON.stringify(listColumns);
      const removeJson = JSON.stringify(patch.remove);
      const rows = await tx.$queryRaw<Array<{ account: unknown }>>`
        UPDATE users
        SET ui_preferences = jsonb_set(
              CASE WHEN jsonb_typeof(ui_preferences) = 'object' THEN ui_preferences ELSE '{}'::jsonb END,
              '{account}',
              (
                CASE WHEN jsonb_typeof(ui_preferences -> 'account') = 'object' THEN ui_preferences -> 'account' ELSE '{}'::jsonb END
                || ${setJson}::jsonb
                || CASE WHEN ${listColumnsJson}::jsonb IS NULL THEN '{}'::jsonb ELSE
                  jsonb_build_object(
                    'listColumns',
                    CASE WHEN jsonb_typeof(ui_preferences -> 'account' -> 'listColumns') = 'object'
                      THEN ui_preferences -> 'account' -> 'listColumns' ELSE '{}'::jsonb END
                    || ${listColumnsJson}::jsonb
                  )
                END
              ) - ARRAY(SELECT jsonb_array_elements_text(${removeJson}::jsonb)),
              true
            ),
            updated_at = now()
        WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid
        RETURNING ui_preferences -> 'account' AS account
      `;
      if (rows.length === 0) return null;

      // A auditoria diz QUE chaves mudaram. Nunca o valor: o apelido não vai para o registro.
      await tx.auditLog.create({
        data: {
          tenant_id: scope.tenantId,
          actor_user_id: scope.userId,
          action: "account.preferences_changed",
          entity: "user",
          entity_id: scope.userId,
          metadata: { changedKeys: setKeys, removedKeys: [...patch.remove] },
        },
      });
      return accountPreferencesFrom(rows[0].account);
    });
  }
}

let defaultService: AccountService | undefined;

export async function getAccountService(): Promise<AccountService> {
  if (!defaultService) {
    const { prisma } = await import("../../database/prisma.js");
    const store = new PrismaAccountStore(prisma);
    defaultService = new AccountService(store, store);
  }
  return defaultService;
}
