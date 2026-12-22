export const PURCHASE_ORDER_PERMISSIONS = {
  read: "purchase_orders:read",
  create: "purchase_orders:create",
  update: "purchase_orders:update",
  approve: "purchase_orders:approve",
  receive: "purchase_orders:receive",
} as const;

export type PurchaseOrderPermission = (typeof PURCHASE_ORDER_PERMISSIONS)[keyof typeof PURCHASE_ORDER_PERMISSIONS];

export function canPurchaseOrderAction(permissions: readonly string[], permission: PurchaseOrderPermission): boolean {
  return permissions.includes(permission);
}
