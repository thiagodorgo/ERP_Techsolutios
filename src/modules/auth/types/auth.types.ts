export type PasswordHashResult = {
  readonly password_hash: string;
  readonly password_algorithm: "scrypt-v1";
};

export type CreateLocalCredentialInput = {
  readonly tenant_id: string;
  readonly user_id: string;
  readonly email: string;
  readonly password: string;
};

export type VerifyLocalCredentialInput = {
  readonly tenant_id: string;
  readonly email: string;
  readonly password: string;
};

export type VerifyLocalCredentialResult =
  | {
      readonly ok: true;
      readonly tenant_id: string;
      readonly user_id: string;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid_credentials" | "locked" | "not_found";
    };

export type LocalCredentialPublic = {
  readonly id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly email: string;
  readonly password_algorithm: string;
  readonly password_updated_at: Date;
  readonly failed_attempts: number;
  readonly locked_until: Date | null;
  readonly last_login_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

export class AuthCredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthCredentialError";
  }
}

export type LocalAuthLoginInput = {
  readonly tenant_id: string;
  readonly email: string;
  readonly password: string;
  readonly request_id?: string;
  readonly correlation_id?: string;
  readonly ip_address?: string;
  readonly user_agent?: string;
};

export type LocalAuthLoginUser = {
  readonly id: string;
  readonly tenant_id: string;
  readonly email: string;
  readonly name: string;
  readonly status: string;
};

export type LocalAuthLoginTenant = {
  readonly id: string;
  readonly name: string;
};

export type LocalAuthLoginRole = {
  readonly id: string;
  readonly key: string;
  readonly name: string;
};

export type LocalAuthLoginResult =
  | {
      readonly ok: true;
      readonly user: LocalAuthLoginUser;
      readonly tenant: LocalAuthLoginTenant;
      readonly roles: readonly LocalAuthLoginRole[];
      readonly mustChangePassword: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid_credentials" | "locked" | "inactive" | "tenant_suspended";
    };

export type SignAccessTokenInput = {
  readonly user_id: string;
  readonly tenant_id: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly scope?: "password_change" | "personal_data_restricted";
  // B-O6R-01 (§3.5) — claim de identidade global: DICA de roteamento/telemetria, NUNCA fonte do
  // GUC nem de autorização. Opcional: token em voo sem o claim resolve por (tenant_id, sub).
  readonly identity_id?: string;
  // B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA) — a sessão (`auth_sessions.id`) que o token representa, emitida como o
  // claim `sid`; o portão confere a cada requisição se ela está viva. Opcional no TIPO (P-SID-OBRIGATORIO): os
  // assinadores do `src/` sempre a passam (guard T17 (e)).
  readonly session_id?: string;
};

export type SignRefreshTokenInput = {
  readonly session_id: string;
  readonly tenant_id: string;
  readonly user_id: string;
};

export type AuthenticatedTokenPayload = {
  readonly sub: string;
  readonly tenant_id: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly scope?: "password_change" | "personal_data_restricted";
  readonly type: "access";
  readonly iat: number;
  readonly exp: number;
  readonly iss?: string;
  readonly aud?: string;
  // B-O6R-01 (§3.5) — dica de identidade; ausência é válida (token antigo em voo).
  readonly identity_id?: string;
  // B-USERS-SEG-DESATIVADO — a sessão do token (UUID). Ausente só no token emitido antes do deploy (ou assinado
  // direto por teste); presente em outro formato = token inválido.
  readonly sid?: string;
};

export type RefreshTokenPayload = {
  readonly sub: string;
  readonly jti: string;
  readonly session_id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly type: "refresh";
  readonly iat: number;
  readonly exp: number;
  readonly iss?: string;
  readonly aud?: string;
};

export type AuthenticatedActor = {
  readonly userId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly sessionScope?: "password_change" | "personal_data_restricted";
  // B-USERS-SEG-DESATIVADO — a sessão do token, quando ele a carrega (o stream do mapa a reconfere a cada tique).
  readonly sessionId?: string;
  readonly authType: "jwt";
};

export type LegacyHeaderActor = {
  readonly userId?: string;
  readonly tenantId?: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly authType: "legacy_headers";
};

export type RequestActor = AuthenticatedActor | LegacyHeaderActor;
