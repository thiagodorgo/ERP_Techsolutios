import type { Prisma, PrismaClient } from "@prisma/client";
import { deriveBusinessDate } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import type { NavigationChange, NavigationSetting, NavigationSettingsStore } from "./navigation-settings.js";
import { NavigationError, type NavigationMode } from "./navigation.types.js";

type Row = { id: string; name: string; mode: NavigationMode; version: number; updated_at: Date | null; updated_by: string | null; reason: string | null };
function dto(row: Row): NavigationSetting { return { ...row, updated_at: row.updated_at?.toISOString() ?? null }; }
type AuditWriter = (tx: Prisma.TransactionClient, groupId: string, input: NavigationChange, previous: NavigationMode, version: number) => Promise<void>;
const writeAudit: AuditWriter = async (tx, groupId, input, previous, version) => {
  await tx.platformAuditLog.create({ data: {
    actor_user_id: input.actorId, tenant_id: null, action: "economic_group.navigation_changed", entity: "economic_group_navigation", entity_id: groupId,
    metadata: { severity: "critical", outcome: "success", previous_mode: previous, mode: input.mode, reason: input.reason, version },
  } });
};
// Configuração GLOBAL do grupo: mesma fronteira de economic_groups. O app só a alcança pela associação vigente sob RLS.
export class PrismaNavigationSettingsStore implements NavigationSettingsStore {
  constructor(private readonly prisma: PrismaClient, private readonly audit: AuditWriter = writeAudit) {}
  async list() {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT g.id::text, g.name, COALESCE(n.mode,'off') AS mode, COALESCE(n.version,0) AS version,
             n.updated_at, n.updated_by::text, n.reason
      FROM economic_groups g LEFT JOIN economic_group_navigation_settings n ON n.group_id=g.id
      WHERE g.deleted_at IS NULL ORDER BY g.name,g.id`;
    return rows.map(dto);
  }
  async forTenant(tenantId: string): Promise<NavigationMode> {
    const today = deriveBusinessDate(new Date());
    return withTenantRls(this.prisma, tenantId, async tx => {
      const rows = await tx.$queryRaw<{ mode: NavigationMode }[]>`
        SELECT COALESCE(n.mode,'off') AS mode FROM economic_group_members m
        JOIN economic_groups g ON g.id=m.group_id AND g.deleted_at IS NULL
        LEFT JOIN economic_group_navigation_settings n ON n.group_id=m.group_id
        WHERE m.tenant_id=${tenantId}::uuid AND m.valid_from<=${today}::date
          AND (m.valid_to IS NULL OR m.valid_to>${today}::date)`;
      return rows.length === 1 ? rows[0]!.mode : "off";
    });
  }
  async put(groupId: string, input: NavigationChange) {
    return this.prisma.$transaction(async tx => {
      // A mesma trava do grupo serializa a primeira inclusão e as edições subsequentes.
      const groups = await tx.$queryRaw<{ id: string; name: string }[]>`SELECT id::text,name FROM economic_groups WHERE id=${groupId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      if (!groups[0]) throw new NavigationError(404, "economic_group_not_found");
      const rows = await tx.$queryRaw<{ mode: NavigationMode; version: number }[]>`SELECT mode,version FROM economic_group_navigation_settings WHERE group_id=${groupId}::uuid FOR UPDATE`;
      const current = rows[0] ?? { mode: "off" as const, version: 0 };
      if (current.version !== input.version) throw new NavigationError(409, "navigation_version_conflict", "A configuração mudou. Recarregue antes de salvar.");
      const updated = await tx.$queryRaw<Row[]>`
        INSERT INTO economic_group_navigation_settings (group_id,mode,version,updated_by,reason)
        VALUES (${groupId}::uuid,${input.mode},${current.version + 1},${input.actorId}::uuid,${input.reason})
        ON CONFLICT (group_id) DO UPDATE SET mode=EXCLUDED.mode,version=EXCLUDED.version,
          updated_by=EXCLUDED.updated_by,reason=EXCLUDED.reason,updated_at=now()
        RETURNING group_id::text AS id, ${groups[0].name}::text AS name,mode,version,updated_at,updated_by::text,reason`;
      await this.audit(tx, groupId, input, current.mode, current.version + 1);
      return dto(updated[0]!);
    });
  }
}
