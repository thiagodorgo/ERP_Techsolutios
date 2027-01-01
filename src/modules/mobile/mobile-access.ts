// B-LEG-M10-01a — registro do canal e das telas do app do guincho, e o resolvedor puro que o bootstrap
// devolve ao app. Sem import de Prisma: a função é PURA e decide só pelas permissões efetivas do ator,
// que o roteador móvel passa a resolver NO BANCO (createPersistentRbacContextMiddleware) — é o que faz o
// ajuste de perfil por organização (D-MIG-M11-PERFIS) e a negação individual (B-LEG-M04-02a) valerem no
// app como já valem na web (item 046 da paridade).
//
// Regras (todas fail-closed):
//   · sem `mobile:tow:access` não há canal e, portanto, não há tela nenhuma — mesmo que o perfil tenha as
//     chaves `screen:mobile.*` (a interseção é canal × tela);
//   · sem a tela inicial (`mobile.workOrders`) não há `home`: o app decide o que mostrar, o servidor não
//     inventa destino;
//   · `reason` é um CÓDIGO estável para a tela traduzir; nunca é exibido cru ao usuário.
//
// Nesta fatia o canal é INFORMATIVO (leitura L-1 do plano): quem não é guincheiro continua recebendo 200
// no bootstrap, sem dado novo. A recusa dura (403 `channel_not_allowed`) é do B-LEG-M10-07, junto com a
// tela do app que a trata — pendência P-M10-01-CANAL-DURO. O backend segue sendo a autoridade: toda rota
// do app continua exigindo a própria permissão.
//
// §2.8 (allowlist): o bloco `access` só traz versão, um booleano, um código de motivo e ids de tela.
// Nenhum token, segredo, e-mail, permissão negada ou `tenant_id` de outra organização.

import {
  MOBILE_TOW_RESULT_REASONS,
  MOBILE_TOW_DRIVER_AMBIGUOUS_REASON,
  MOBILE_TOW_DRIVER_NOT_LINKED_REASON,
  type MobileTowAccess,
  type MobileTowResult,
} from "./mobile-tow-access.js";
import { disabledMobileYardAccess, hasMobileYardPermissions, type MobileYardAccess } from "./mobile-yard-access.js";

export const MOBILE_ACCESS_VERSION = "2026-12-05.m10-01";

export const MOBILE_TOW_APP_PERMISSION = "mobile:tow:access";

export const MOBILE_TOW_APP_DENIED_REASON = "profile_without_tow_app";

export const MOBILE_SCREEN_ACCESS = [
  { id: "mobile.workOrders", permission: "screen:mobile.workOrders" },
  { id: "mobile.towExecution", permission: "screen:mobile.towExecution" },
  { id: "mobile.towInspection", permission: "screen:mobile.towInspection" },
] as const;

export const MOBILE_HOME_SCREEN = "mobile.workOrders";

// B-APP-SO-CAMPO (D-DONO-2512-APP-SO-CAMPO-E-AUTORIDADE) — o app é do técnico de campo; o escritório usa a
// web. O bootstrap segue 200 para todos (a fila de quem foi recusado precisa da sessão para subir): quem
// decide é o servidor, por este bloco, e o app obedece. Toda rota continua exigindo a própria permissão.
export const MOBILE_APP_WEB_ONLY_REASON = "web_only";

const MOBILE_APP_FIELD_ROLES: readonly string[] = ["field_technician", "technician"];
const MOBILE_APP_ADMIN_ROLES: readonly string[] = ["tenant_admin", "platform_admin", "super_admin"];

export type MobileAppChannelState = {
  readonly allowed: boolean;
  readonly reason: typeof MOBILE_APP_WEB_ONLY_REASON | null;
};

// `adminEntry` (configuração MOBILE_APP_ADMIN_ENTRY) entra como argumento, nunca é lido daqui.
export type MobileAppEntry = {
  readonly roles: readonly string[];
  readonly adminEntry: boolean;
};

export function resolveMobileAppChannel(
  permissions: readonly string[],
  entry: MobileAppEntry,
): MobileAppChannelState {
  const allowed =
    permissions.includes(MOBILE_TOW_APP_PERMISSION) &&
    entry.roles.some(
      (role) =>
        MOBILE_APP_FIELD_ROLES.includes(role) ||
        (entry.adminEntry && MOBILE_APP_ADMIN_ROLES.includes(role)),
    );

  return { allowed, reason: allowed ? null : MOBILE_APP_WEB_ONLY_REASON };
}

export type MobileScreenId = (typeof MOBILE_SCREEN_ACCESS)[number]["id"];

export type MobileAccessChannelReason =
  | typeof MOBILE_TOW_APP_DENIED_REASON
  | typeof MOBILE_TOW_DRIVER_AMBIGUOUS_REASON
  | typeof MOBILE_TOW_DRIVER_NOT_LINKED_REASON
  | null;

export type MobileAccessChannelState = {
  readonly allowed: boolean;
  readonly reason: MobileAccessChannelReason;
};

export type MobileAccess = {
  readonly version: string;
  readonly channel: {
    readonly tow_app: MobileAccessChannelState;
    readonly mobile_app: MobileAppChannelState;
  };
  readonly home: MobileScreenId | null;
  readonly screens: readonly MobileScreenId[];
  // B-LEG-M10-01p: dados do guincho do ator (allowlist id/name, id/name, id/plate/kind).
  // `null` sempre que o canal está fora (`profile_without_tow_app`) ou não há vínculo único.
  readonly tow: MobileTowAccess | null;
  readonly yard: MobileYardAccess;
};

// B-LEG-M10-01p: segundo argumento opcional — o resultado do resolvedor `access.tow` (MobileTowResult).
// Quando omitido (uso puramente sintético), comporta-se como `not_linked`: `tow` nulo e a razão
// correspondente. A rota sempre informa a resolução real; o default só mantém a função total e fail-closed.
export function buildMobileAccess(
  permissions: readonly string[],
  resolution: MobileTowResult | null = null,
  // Sem perfil informado: fora do app (fail-closed).
  appEntry: MobileAppEntry = { roles: [], adminEntry: false },
  yard: MobileYardAccess = disabledMobileYardAccess(),
): MobileAccess {
  const effectiveYard = hasMobileYardPermissions(permissions) ? yard : disabledMobileYardAccess();
  const allowed = permissions.includes(MOBILE_TOW_APP_PERMISSION);
  const screens = allowed
    ? MOBILE_SCREEN_ACCESS.filter((screen) => permissions.includes(screen.permission)).map(
        (screen) => screen.id,
      )
    : [];
  const home = screens.includes(MOBILE_HOME_SCREEN as MobileScreenId) ? MOBILE_HOME_SCREEN : null;

  const reason: MobileAccessChannelReason = allowed
    ? MOBILE_TOW_RESULT_REASONS[resolution?.kind ?? "not_linked"]
    : MOBILE_TOW_APP_DENIED_REASON;

  const tow: MobileTowAccess | null =
    allowed && resolution?.kind === "linked"
      ? { driver: resolution.driver, provider: resolution.provider, vehicle: resolution.vehicle }
      : null;

  return {
    version: MOBILE_ACCESS_VERSION,
    channel: {
      tow_app: { allowed, reason },
      mobile_app: effectiveYard.enabled ? { allowed: true, reason: null } : resolveMobileAppChannel(permissions, appEntry),
    },
    home: home as MobileScreenId | null,
    screens,
    tow,
    yard: effectiveYard,
  };
}