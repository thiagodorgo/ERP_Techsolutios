import type { Prisma } from "@prisma/client";

export type ClassificationAction = {
  tenantId: string;
  actorUserId: string;
  clientActionId: string;
  requestHash: string;
  titleId: string;
  costCenterId: string;
  originCategoryId: string;
  createdAt: Date;
};

export interface ClassificationActionRepository {
  claim(action: Omit<ClassificationAction, "createdAt">): Promise<ClassificationAction | undefined>;
  findByKey(tenantId: string, actorUserId: string, clientActionId: string): Promise<ClassificationAction | undefined>;
}

type ActionRow = {
  tenant_id: string; actor_user_id: string; client_action_id: string; request_hash: string;
  title_id: string; cost_center_id: string; origin_category_id: string; created_at: Date;
};

function mapRow(row: ActionRow): ClassificationAction {
  return { tenantId: row.tenant_id, actorUserId: row.actor_user_id, clientActionId: row.client_action_id,
    requestHash: row.request_hash, titleId: row.title_id, costCenterId: row.cost_center_id,
    originCategoryId: row.origin_category_id, createdAt: row.created_at };
}

/** Usado somente com o cliente da transação financeira em curso. */
export class PrismaClassificationActionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async claim(action: Omit<ClassificationAction, "createdAt">): Promise<ClassificationAction | undefined> {
    const rows = await this.tx.$queryRaw<ActionRow[]>`
      INSERT INTO financial_title_classification_actions
        (tenant_id, actor_user_id, client_action_id, request_hash, title_id, cost_center_id, origin_category_id)
      VALUES (${action.tenantId}::uuid, ${action.actorUserId}::uuid, ${action.clientActionId}, ${action.requestHash},
              ${action.titleId}::uuid, ${action.costCenterId}::uuid, ${action.originCategoryId}::uuid)
      ON CONFLICT (tenant_id, actor_user_id, client_action_id) DO NOTHING
      RETURNING tenant_id, actor_user_id, client_action_id, request_hash, title_id, cost_center_id, origin_category_id, created_at
    `;
    return rows[0] ? mapRow(rows[0]) : undefined;
  }

  async findByKey(tenantId: string, actorUserId: string, clientActionId: string): Promise<ClassificationAction | undefined> {
    const rows = await this.tx.$queryRaw<ActionRow[]>`
      SELECT tenant_id, actor_user_id, client_action_id, request_hash, title_id, cost_center_id, origin_category_id, created_at
      FROM financial_title_classification_actions
      WHERE tenant_id = ${tenantId}::uuid AND actor_user_id = ${actorUserId}::uuid AND client_action_id = ${clientActionId}
    `;
    return rows[0] ? mapRow(rows[0]) : undefined;
  }
}
