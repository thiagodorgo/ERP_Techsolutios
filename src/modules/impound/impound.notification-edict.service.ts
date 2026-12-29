import { createHash } from 'node:crypto';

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

/**
 * Marca do que foi conferido: resumo do mês, do recorte de quem pede e das linhas impressas, na ordem do papel.
 * O PDF só sai quando a releitura dá a mesma marca. É só o resumo: nenhum dado do veículo nem identificador vai nela.
 */
function noticeEdictConferenceMark(preview: ReturnType<typeof buildNoticeEdictPreview>, scope: NoticeEdictScope): string {
  const ids = (values?: readonly string[]) => (values ? [...new Set(values)].sort() : null);
  return createHash('sha256').update(JSON.stringify([
    'edital-mensal/1',
    preview.month,
    [scope.tenantId, ids(scope.yardIds), ids(scope.branchIds), ids(scope.unitIds)],
    preview.items.map((item) => fields.map((field) => item[field])),
  ])).digest('hex');
}

/** Marca do pedido do PDF, ou null quando falta ou não tem a forma de uma marca. */
export function parseNoticeEdictConferenceMark(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null;
}

export function buildNoticeEdictPdf(
  snapshot: ReturnType<typeof buildNoticeEdictPreview> & { readonly conferenceMark: string },
  conferredMark: string,
) {
  // Vem antes do bloqueio por dado faltando: a conferência já não vale para o que seria impresso.
  if (snapshot.conferenceMark !== conferredMark) {
    return {
      status: 409,
      body: {
        error: {
          code: 'NOTICE_EDICT_CHANGED',
          reason: 'changed_after_conference',
          message: 'A relação mudou depois da conferência. Confira de novo antes de baixar o edital.',
        },
      },
    } as const;
  }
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
  const content = buildNoticeEdictPreview(parsed.month, rows);
  const preview = { ...content, conferenceMark: noticeEdictConferenceMark(content, scope) };
  if (!includePreviousMonth) return preview;
  const previous = await repository.list({ ...scope, month: parsed.previousMonth });
  return { ...preview, previousMonthTotal: previous.length };
}

const emptyMemoryRepository: NoticeEdictRepository = { list: async () => [] };
let memoryRepository = emptyMemoryRepository;

/** Só o modo em memória usa; sem argumento, volta ao repositório vazio. */
export function setMemoryNoticeEdictRepositoryForTests(repository: NoticeEdictRepository = emptyMemoryRepository): void {
  memoryRepository = repository;
}

export async function createDefaultNoticeEdictRepository(): Promise<NoticeEdictRepository> {
  const { env } = await import('../../config/env.js');
  if (env.CORE_SAAS_PERSISTENCE !== 'prisma') return memoryRepository;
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
