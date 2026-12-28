import { renderNoticeEdictPdf } from './impound.notification-edict.pdf.js';
import { parseNotificationEdictMonth } from './impound.notification-edict.validators.js';

const fields = ['occurrenceNumber', 'owner', 'creditor', 'plate', 'chassis', 'brand', 'model', 'color'] as const;
type Field = typeof fields[number];
type EdictValues = Record<Field, string | null>;
export type NoticeEdictSource = EdictValues & { readonly hasLien: boolean };

function requiredFieldsMissing(values: EdictValues) {
  return fields.filter((field) => !values[field]?.trim()).map((field) => field === 'chassis' ? 'chassi' : field);
}

function toEdictRow(row: NoticeEdictSource) {
  const values = {
    occurrenceNumber: row.occurrenceNumber,
    owner: row.owner,
    creditor: row.hasLien ? row.creditor : 'não se aplica',
    plate: row.plate,
    chassis: row.chassis,
    brand: row.brand,
    model: row.model,
    color: row.color,
  };
  return {
    ...values,
    missingFields: requiredFieldsMissing(values),
  };
}

export function buildNoticeEdictPreview(month: string, rows: readonly NoticeEdictSource[]) {
  const items = rows.map(toEdictRow);
  const incompleteRows = items.filter((item) => item.missingFields.length > 0).length;
  return { month, items, totalRecords: items.length, incompleteRows, hasIncompleteRequiredFields: incompleteRows > 0 };
}

export function buildNoticeEdictPdf(snapshot: ReturnType<typeof buildNoticeEdictPreview>) {
  if (snapshot.incompleteRows > 0) {
    return {
      status: 422,
      body: {
        error: {
          code: 'NOTICE_EDICT_INCOMPLETE',
          reason: 'incomplete_rows',
          message: 'Complete os campos obrigatórios antes de baixar o edital.',
          incompleteRows: snapshot.incompleteRows,
        },
      },
    } as const;
  }
  return {
    status: 200,
    file: {
      body: renderNoticeEdictPdf(snapshot),
      contentType: 'application/pdf',
      fileName: `edital-${snapshot.month}.pdf`,
      rowCount: snapshot.totalRecords,
    },
  } as const;
}

export type NoticeEdictScope = {
  readonly tenantId: string;
  readonly yardIds?: readonly string[];
  readonly branchIds?: readonly string[];
  readonly unitIds?: readonly string[];
};

export interface NoticeEdictRepository {
  list(query: NoticeEdictScope & { readonly month: string }): Promise<readonly NoticeEdictSource[]>;
}

export async function loadNoticeEdictPreview(
  repository: NoticeEdictRepository,
  month: string,
  scope: NoticeEdictScope,
  includePreviousMonth: boolean,
) {
  const parsed = parseNotificationEdictMonth(month);
  const rows = await repository.list({ ...scope, month: parsed.month });
  const preview = buildNoticeEdictPreview(parsed.month, rows);
  if (!includePreviousMonth) return preview;
  const previous = await repository.list({ ...scope, month: parsed.previousMonth });
  return { ...preview, previousMonthTotal: previous.length };
}

export async function createDefaultNoticeEdictRepository(): Promise<NoticeEdictRepository> {
  const { env } = await import('../../config/env.js');
  if (env.CORE_SAAS_PERSISTENCE !== 'prisma') return { list: async () => [] };
  const [{ prisma }, { PrismaNoticeEdictRepository }] = await Promise.all([
    import('../../database/prisma.js'), import('./impound.notification-edict.repository.js'),
  ]);
  return new PrismaNoticeEdictRepository(prisma);
}

export async function loadActorNoticeEdictPreview(
  actor: { tenantId: string; userId: string },
  month: string,
  includePreviousMonth = true,
) {
  const { env } = await import('../../config/env.js');
  const repository = await createDefaultNoticeEdictRepository();
  if (env.CORE_SAAS_PERSISTENCE !== 'prisma') {
    return loadNoticeEdictPreview(repository, month, { tenantId: actor.tenantId }, includePreviousMonth);
  }
  const [{ prisma }, { RlsUserAccessScopeRepository }, { resolveActorAccessScope }] = await Promise.all([
    import('../../database/prisma.js'), import('../core-saas/repositories/user-access-scope.repository.js'),
    import('../core-saas/access-scope/user-access-scope.js'),
  ]);
  const scope = await resolveActorAccessScope(new RlsUserAccessScopeRepository(prisma), actor);
  return loadNoticeEdictPreview(repository, month, {
    tenantId: actor.tenantId,
    ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds], branchIds: [...scope.branchIds] }),
  }, includePreviousMonth);
}
