// B-LEG-M06-08 08g — regularização de venda importada (plano plano-B-LEG-M06-08-08g-2812.md).
// Desfazer = processo leiloado por importação volta à custódia ativa (venda NÃO apagada; sem dinheiro).
// Encerrar = processo já retirado fisicamente vira CLOSED (com data, motivo e documento na trilha).
// Pedido por um administrador, aprovação por OUTRO (tenant_admin); self-approval → 409.
export const LEGACY_SALE_REGULARIZATION_ACTIONS = ["undo", "close"] as const;
export type LegacySaleRegularizationAction = (typeof LEGACY_SALE_REGULARIZATION_ACTIONS)[number];

export type LegacySaleRegularizationActor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly string[];
};

export type LegacySaleRegularizationResult = {
  readonly processId: string;
  readonly action: LegacySaleRegularizationAction;
  readonly fromStatus: string;
  readonly toStatus: string;
};

export type LegacySaleRegularizationRequestResult = {
  readonly processId: string;
  readonly action: LegacySaleRegularizationAction;
};