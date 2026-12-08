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

export const MOBILE_ACCESS_VERSION = "2026-12-05.m10-01";

export const MOBILE_TOW_APP_PERMISSION = "mobile:tow:access";

export const MOBILE_TOW_APP_DENIED_REASON = "profile_without_tow_app";

export const MOBILE_SCREEN_ACCESS = [
  { id: "mobile.workOrders", permission: "screen:mobile.workOrders" },
  { id: "mobile.towExecution", permission: "screen:mobile.towExecution" },
  { id: "mobile.towInspection", permission: "screen:mobile.towInspection" },
] as const;

export const MOBILE_HOME_SCREEN = "mobile.workOrders";

export type MobileScreenId = (typeof MOBILE_SCREEN_ACCESS)[number]["id"];

export type MobileAccessChannelState = {
  readonly allowed: boolean;
  readonly reason: typeof MOBILE_TOW_APP_DENIED_REASON | null;
};

export type MobileAccess = {
  readonly version: string;
  readonly channel: { readonly tow_app: MobileAccessChannelState };
  readonly home: MobileScreenId | null;
  readonly screens: readonly MobileScreenId[];
};

export function buildMobileAccess(permissions: readonly string[]): MobileAccess {
  const allowed = permissions.includes(MOBILE_TOW_APP_PERMISSION);
  const screens = allowed
    ? MOBILE_SCREEN_ACCESS.filter((screen) => permissions.includes(screen.permission)).map(
        (screen) => screen.id,
      )
    : [];
  const home = screens.includes(MOBILE_HOME_SCREEN as MobileScreenId) ? MOBILE_HOME_SCREEN : null;

  return {
    version: MOBILE_ACCESS_VERSION,
    channel: {
      tow_app: { allowed, reason: allowed ? null : MOBILE_TOW_APP_DENIED_REASON },
    },
    home: home as MobileScreenId | null,
    screens,
  };
}