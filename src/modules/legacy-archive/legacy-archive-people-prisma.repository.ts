// B-LEG-M11-08b-0 — leituras do acervo de pessoas: ids que casam com o filtro, o resumo (contagens) e o contexto
// de cada linha (situação, nomes do perfil e da lotação, destino na migração e último acesso).
// Toda consulta roda DENTRO do callback de `withTenantRls` e leva o predicado explícito da organização
// (o RLS isola sob o papel da aplicação; o predicado isola até sob superusuário — T-S4-db, T-S13-db).
import { Prisma, type HistoricalRecord, type PrismaClient } from "@prisma/client";

import { prisma } from "../../database/prisma.js";
import { withTenantRls } from "../../database/rls.js";
import { normalizeLegacySourceKey } from "../legacy-import/dictionaries/dictionary.js";
import { LEGACY_USER_RECONCILIATION_STATUSES } from "../legacy-import/legacy-user-reconciliation.js";
import {
  escapeLikePattern,
  LEGACY_ACCESS_WINDOW_MONTHS,
  LEGACY_DESTINATION_WITHOUT_DECISION,
  LEGACY_LOGIN_HISTORY,
  LEGACY_LOTATION_SOURCES,
  LEGACY_USER_SITUATION_SQL,
  legacyUserSituation,
  type LegacyDestinationFilterValue,
  type LegacyPeopleAccessMonth,
  type LegacyPeopleContext,
  type LegacyPeopleContextOptions,
  type LegacyPeopleFilter,
  type LegacyPeopleProfileGroup,
  type LegacyPeopleSummaryCounts,
} from "./legacy-archive-people.js";

export type LegacyPeopleSourceTable = "usuarios" | "perfil";

export type LegacyPeopleSummaryScope = {
  readonly organizationWide: boolean;
  readonly branchIds: readonly string[];
};

export type LegacyPeopleSummaryOptions = {
  readonly includeDestination: boolean;
  readonly includeAccessByMonth: boolean;
  readonly scope?: LegacyPeopleSummaryScope;
};

export interface LegacyArchivePeopleRepository {
  matchingRecordIds(tenantId: string, sourceTable: LegacyPeopleSourceTable, filter: LegacyPeopleFilter): Promise<readonly string[]>;
  peopleSummary(tenantId: string, options: LegacyPeopleSummaryOptions): Promise<LegacyPeopleSummaryCounts>;
  contextFor(tenantId: string, records: readonly HistoricalRecord[], options: LegacyPeopleContextOptions): Promise<ReadonlyMap<string, LegacyPeopleContext>>;
}

// A base de cada fonte é escrita UMA vez (o predicado da organização junto da fonte).
const usersBase = (tenantId: string) => Prisma.sql`hr.tenant_id = ${tenantId}::uuid AND hr.source_table = 'usuarios'`;
const profilesBase = (tenantId: string) => Prisma.sql`hr.tenant_id = ${tenantId}::uuid AND hr.source_table = 'perfil'`;

// PP-SEG-FILIAL-RECURSO — o resumo conta só dentro do alcance: filial alcançada ou o geral (branch_id nulo).
const peopleScopeWhere = (alias: string, scope?: LegacyPeopleSummaryScope): Prisma.Sql => {
  if (!scope || scope.organizationWide) return Prisma.empty;
  if (scope.branchIds.length === 0) return Prisma.sql`AND ${Prisma.raw(alias)}.branch_id IS NULL`;
  return Prisma.sql`AND (${Prisma.raw(alias)}.branch_id = ANY(${[...scope.branchIds]}::uuid[]) OR ${Prisma.raw(alias)}.branch_id IS NULL)`;
};

// PP-SEG-FILIAL-RECURSO — a linha de ACESSO (log) sem filial nem pátio é "geral" e só aparece a quem alcança a
// organização inteira; para alcance restrito, só as filiais alcançadas contam — nunca as outras, nem a linha nula.
// (`branch_id = ANY('{}'::uuid[])` é falso para toda linha: alcance vazio não vê nenhum acesso.)
const loginScopeWhere = (alias: string, scope?: LegacyPeopleSummaryScope): Prisma.Sql => {
  if (!scope || scope.organizationWide) return Prisma.empty;
  return Prisma.sql`AND ${Prisma.raw(alias)}.branch_id = ANY(${[...scope.branchIds]}::uuid[])`;
};

// Nome normalizado (Q-08B-2 = A): minúsculas, sem espaço nas pontas, espaços internos colapsados.
const normalizedName = (expression: Prisma.Sql) => Prisma.sql`lower(btrim(regexp_replace(coalesce(${expression}, ''), '\\s+', ' ', 'g')))`;

// Destino na migração (Q-08B-1 = A): a decisão mais recente da reconciliação daquele registro, na mesma organização.
const latestReconciliation = Prisma.sql`LEFT JOIN LATERAL (
  SELECT r.status, r.reason, r.next_action
    FROM legacy_user_reconciliations r
   WHERE r.tenant_id = hr.tenant_id AND r.historical_record_id = hr.id
   ORDER BY r.updated_at DESC, r.id DESC
   LIMIT 1
) rec ON true`;

// Acessos identificados (Q-08B-2 = A): só as entradas no sistema; o usuário é o registro de `usuarios` cujo
// (empresa, código, nome normalizado) é igual ao da linha de acesso E é único entre os usuários da organização.
// Acesso sem par único fica com `user_id` nulo e é contado à parte. Mês = os 7 primeiros caracteres de `lg_data`.
function loginMatchesCte(tenantId: string, scope?: LegacyPeopleSummaryScope): Prisma.Sql {
  return Prisma.sql`WITH user_keys AS (
      SELECT hr.payload->>'us_empresa' AS company, hr.payload->>'us_cod' AS code,
             ${normalizedName(Prisma.sql`hr.payload->>'us_nome'`)} AS name, hr.id
        FROM historical_records hr
       WHERE ${usersBase(tenantId)}
    ), unique_keys AS (
      SELECT company, code, name, (array_agg(id))[1] AS user_id
        FROM user_keys
       WHERE company IS NOT NULL AND code IS NOT NULL AND name <> ''
       GROUP BY company, code, name
      HAVING count(*) = 1
    ), logins AS (
      SELECT substr(l.payload->>'lg_data', 1, 7) AS month, substr(l.payload->>'lg_data', 1, 10) AS day,
             l.payload->>'lg_empresa' AS company, l.payload->>'lg_func_cod' AS code,
             ${normalizedName(Prisma.sql`l.payload->>'lg_func_nome'`)} AS name
        FROM historical_records l
       WHERE l.tenant_id = ${tenantId}::uuid AND l.source_table = 'log'
         AND lower(btrim(coalesce(l.payload->>'lg_hist', ''))) = ${LEGACY_LOGIN_HISTORY}
         AND substr(l.payload->>'lg_data', 1, 7) ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
         ${loginScopeWhere("l", scope)}
    ), login_matches AS (
      SELECT lg.month, lg.day, k.user_id
        FROM logins lg
        LEFT JOIN unique_keys k ON k.company = lg.company AND k.code = lg.code AND k.name = lg.name
    )`;
}

export class PrismaLegacyArchivePeopleRepository implements LegacyArchivePeopleRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  matchingRecordIds(tenantId: string, sourceTable: LegacyPeopleSourceTable, filter: LegacyPeopleFilter): Promise<readonly string[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const conditions: Prisma.Sql[] = [];
      if (filter.q !== undefined) {
        const pattern = `%${escapeLikePattern(filter.q)}%`;
        conditions.push(sourceTable === "usuarios"
          ? Prisma.sql`(hr.payload->>'us_nome' ILIKE ${pattern} OR hr.payload->>'us_email' ILIKE ${pattern} OR hr.payload->>'us_cod' ILIKE ${pattern})`
          : Prisma.sql`(hr.payload->>'pe_descricao' ILIKE ${pattern} OR hr.payload->>'pe_id' ILIKE ${pattern})`);
      }
      if (sourceTable === "perfil") {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT hr.id::text AS id
            FROM historical_records hr
           WHERE ${profilesBase(tenantId)}
             ${conditions.length ? Prisma.sql`AND ${Prisma.join(conditions, " AND ")}` : Prisma.empty}`;
        return rows.map((row) => row.id);
      }
      if (filter.situation === "inativo_ou_apagado") conditions.push(Prisma.sql`(${LEGACY_USER_SITUATION_SQL}) IN ('inativo', 'apagado')`);
      else if (filter.situation) conditions.push(Prisma.sql`(${LEGACY_USER_SITUATION_SQL}) = ${filter.situation}`);
      if (filter.profileCompany !== undefined && filter.profileLevel !== undefined) {
        conditions.push(Prisma.sql`hr.payload->>'us_empresa' = ${filter.profileCompany} AND hr.payload->>'us_nivel' = ${filter.profileLevel}`);
      }
      if (filter.destination) {
        conditions.push(Prisma.sql`coalesce(rec.status, ${LEGACY_DESTINATION_WITHOUT_DECISION}) IN (${Prisma.join([...filter.destination])})`);
      }
      if (filter.accessMonth !== undefined) {
        conditions.push(Prisma.sql`hr.id IN (SELECT lm.user_id FROM login_matches lm WHERE lm.user_id IS NOT NULL AND lm.month = ${filter.accessMonth})`);
      }
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        ${filter.accessMonth !== undefined ? loginMatchesCte(tenantId) : Prisma.empty}
        SELECT hr.id::text AS id
          FROM historical_records hr
          ${filter.destination ? latestReconciliation : Prisma.empty}
         WHERE ${usersBase(tenantId)}
           ${conditions.length ? Prisma.sql`AND ${Prisma.join(conditions, " AND ")}` : Prisma.empty}`;
      return rows.map((row) => row.id);
    });
  }

  peopleSummary(tenantId: string, options: LegacyPeopleSummaryOptions): Promise<LegacyPeopleSummaryCounts> {
    const scope = options.scope;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [users] = await tx.$queryRaw<Array<{
        total: number; test: number; ativo: number; inativo: number; apagado: number; oculto: number; last_imported_at: Date | null;
      }>>`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE hr.record_class = 'test')::int AS test,
               count(*) FILTER (WHERE (${LEGACY_USER_SITUATION_SQL}) = 'ativo')::int AS ativo,
               count(*) FILTER (WHERE (${LEGACY_USER_SITUATION_SQL}) = 'inativo')::int AS inativo,
               count(*) FILTER (WHERE (${LEGACY_USER_SITUATION_SQL}) = 'apagado')::int AS apagado,
               count(*) FILTER (WHERE (${LEGACY_USER_SITUATION_SQL}) = 'oculto')::int AS oculto,
               max(hr.imported_at) AS last_imported_at
          FROM historical_records hr
         WHERE ${usersBase(tenantId)} ${peopleScopeWhere("hr", scope)}`;
      const [profiles] = await tx.$queryRaw<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM historical_records hr WHERE ${profilesBase(tenantId)} ${peopleScopeWhere("hr", scope)}`;
      // Nome do perfil: (empresa, nível) do usuário = (pe_empresa, pe_id); perfil repetido no mesmo par = nome nulo,
      // nunca linha dobrada.
      const groups = await tx.$queryRaw<Array<{ company: string | null; level: string | null; name: string | null; users: number }>>`
        WITH user_groups AS (
          SELECT hr.payload->>'us_empresa' AS company, hr.payload->>'us_nivel' AS level, count(*)::int AS users
            FROM historical_records hr
           WHERE ${usersBase(tenantId)} ${peopleScopeWhere("hr", scope)}
           GROUP BY 1, 2
        ), profile_names AS (
          SELECT p.payload->>'pe_empresa' AS company, p.payload->>'pe_id' AS level,
                 CASE WHEN count(*) = 1 THEN min(p.payload->>'pe_descricao') END AS name
            FROM historical_records p
           WHERE p.tenant_id = ${tenantId}::uuid AND p.source_table = 'perfil'
           GROUP BY 1, 2
        )
        SELECT g.company, g.level, n.name, g.users
          FROM user_groups g
          LEFT JOIN profile_names n ON n.company = g.company AND n.level = g.level
         ORDER BY g.users DESC, g.company ASC NULLS LAST, g.level ASC NULLS LAST`;
      let destination: LegacyPeopleSummaryCounts["destination"];
      if (options.includeDestination) {
        const rows = await tx.$queryRaw<Array<{ status: string; total: number }>>`
          SELECT coalesce(rec.status, ${LEGACY_DESTINATION_WITHOUT_DECISION}) AS status, count(*)::int AS total
            FROM historical_records hr
            ${latestReconciliation}
           WHERE ${usersBase(tenantId)} ${peopleScopeWhere("hr", scope)}
           GROUP BY 1`;
        const counts: Record<string, number> = Object.fromEntries(
          [...LEGACY_USER_RECONCILIATION_STATUSES, LEGACY_DESTINATION_WITHOUT_DECISION].map((status) => [status, 0]),
        );
        // Status fora da lista conhecida não some do total: cai em "sem decisão" (soma = total).
        for (const row of rows) {
          const key = row.status in counts ? row.status : LEGACY_DESTINATION_WITHOUT_DECISION;
          counts[key] = (counts[key] ?? 0) + row.total;
        }
        destination = counts as Record<LegacyDestinationFilterValue, number>;
      }
      let accessByMonth: readonly LegacyPeopleAccessMonth[] | undefined;
      if (options.includeAccessByMonth) {
        // Janela: os 12 meses até o último mês com entrada registrada (ancorada no dado, não no relógio).
        const rows = await tx.$queryRaw<Array<{ month: string; users: number; unidentified: number }>>`
          ${loginMatchesCte(tenantId, scope)}, bounds AS (
            SELECT max(month) AS last_month FROM login_matches
          ), months AS (
            SELECT to_char(g.m, 'YYYY-MM') AS month
              FROM bounds b,
                   generate_series(to_date(b.last_month, 'YYYY-MM') - make_interval(months => ${LEGACY_ACCESS_WINDOW_MONTHS - 1}),
                                   to_date(b.last_month, 'YYYY-MM'), interval '1 month') AS g(m)
             WHERE b.last_month IS NOT NULL
          )
          SELECT m.month,
                 count(DISTINCT lm.user_id)::int AS users,
                 count(lm.month) FILTER (WHERE lm.user_id IS NULL)::int AS unidentified
            FROM months m
            LEFT JOIN login_matches lm ON lm.month = m.month
           GROUP BY m.month
           ORDER BY m.month`;
        accessByMonth = rows.map((row) => ({ month: row.month, users: row.users, unidentifiedAccesses: row.unidentified }));
      }
      return {
        users: {
          total: users?.total ?? 0,
          test: users?.test ?? 0,
          bySituation: { ativo: users?.ativo ?? 0, inativo: users?.inativo ?? 0, apagado: users?.apagado ?? 0, oculto: users?.oculto ?? 0 },
          lastImportedAt: users?.last_imported_at ? users.last_imported_at.toISOString() : null,
        },
        profiles: { total: profiles?.total ?? 0 },
        byProfile: groups.map((group): LegacyPeopleProfileGroup => ({ company: group.company, level: group.level, name: group.name, users: group.users })),
        ...(destination ? { destination } : {}),
        ...(accessByMonth ? { accessByMonth } : {}),
      };
    });
  }

  contextFor(tenantId: string, records: readonly HistoricalRecord[], options: LegacyPeopleContextOptions): Promise<ReadonlyMap<string, LegacyPeopleContext>> {
    const users = records.filter((record) => record.tenant_id === tenantId && record.source_table === "usuarios");
    if (users.length === 0) return Promise.resolve(new Map());
    return withTenantRls(this.client, tenantId, async (tx) => {
      const payloadOf = (record: HistoricalRecord) => (record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
        ? record.payload as Record<string, unknown>
        : {});
      const text = (value: unknown): string | null => (typeof value === "string" || typeof value === "number") && String(value).trim() !== "" ? String(value) : null;

      // Nome do perfil, pela mesma regra do agrupamento do resumo.
      const pairs = [...new Set(users.map((record) => {
        const payload = payloadOf(record);
        const company = text(payload.us_empresa);
        const level = text(payload.us_nivel);
        return company !== null && level !== null ? JSON.stringify([company, level]) : null;
      }).filter((pair): pair is string => pair !== null))];
      const profileNames = new Map<string, string | null>();
      if (pairs.length > 0) {
        const companies = pairs.map((pair) => (JSON.parse(pair) as [string, string])[0]);
        const levels = pairs.map((pair) => (JSON.parse(pair) as [string, string])[1]);
        const rows = await tx.$queryRaw<Array<{ company: string; level: string; name: string | null }>>`
          SELECT p.payload->>'pe_empresa' AS company, p.payload->>'pe_id' AS level,
                 CASE WHEN count(*) = 1 THEN min(p.payload->>'pe_descricao') END AS name
            FROM historical_records p
            JOIN unnest(${companies}::text[], ${levels}::text[]) AS k(company, level)
              ON p.payload->>'pe_empresa' = k.company AND p.payload->>'pe_id' = k.level
           WHERE p.tenant_id = ${tenantId}::uuid AND p.source_table = 'perfil'
           GROUP BY 1, 2`;
        for (const row of rows) profileNames.set(JSON.stringify([row.company, row.level]), row.name);
      }

      // Lotação: elo do importador em `legacy_record_maps`, só com o modelo-alvo aceito e um único elo; nome na
      // tabela viva da mesma organização. Sem elo, mais de um elo ou alvo diferente → `null`.
      const lotationNames = new Map<string, Map<string, string | null>>();
      for (const [field, source_table, targetModel] of LEGACY_LOTATION_SOURCES) {
        const keys = [...new Set(users.map((record) => text(payloadOf(record)[field])).filter((key): key is string => key !== null)
          .map((key) => normalizeLegacySourceKey(key)))];
        const byKey = new Map<string, string | null>();
        lotationNames.set(field, byKey);
        if (keys.length === 0) continue;
        const maps = await tx.legacyRecordMap.findMany({
          where: { tenant_id: tenantId, source_system: "patio_legacy", source_table, source_key_normalized: { in: keys }, target_model: targetModel },
          select: { source_key_normalized: true, target_id: true },
        });
        const targetsByKey = new Map<string, Set<string>>();
        for (const map of maps) {
          const set = targetsByKey.get(map.source_key_normalized) ?? new Set<string>();
          set.add(map.target_id);
          targetsByKey.set(map.source_key_normalized, set);
        }
        const targetIds = [...new Set([...targetsByKey.values()].filter((set) => set.size === 1).map((set) => [...set][0]!))];
        const names = new Map<string, string>();
        if (targetIds.length > 0) {
          const rows = targetModel === "Yard"
            ? await tx.yard.findMany({ where: { tenant_id: tenantId, id: { in: targetIds } }, select: { id: true, name: true } })
            : await tx.branch.findMany({ where: { tenant_id: tenantId, id: { in: targetIds } }, select: { id: true, name: true } });
          for (const row of rows) names.set(row.id, row.name);
        }
        for (const key of keys) {
          const set = targetsByKey.get(key);
          byKey.set(key, set && set.size === 1 ? names.get([...set][0]!) ?? null : null);
        }
      }

      const ids = users.map((record) => record.id);
      const migrations = new Map<string, { status: string; reason: string; next_action: string }>();
      if (options.includeMigration) {
        const rows = await tx.$queryRaw<Array<{ id: string; status: string | null; reason: string | null; next_action: string | null }>>`
          SELECT hr.id::text AS id, rec.status, rec.reason, rec.next_action
            FROM historical_records hr
            ${latestReconciliation}
           WHERE ${usersBase(tenantId)} AND hr.id = ANY(${ids}::uuid[])`;
        for (const row of rows) {
          if (row.status !== null) migrations.set(row.id, { status: row.status, reason: row.reason ?? "", next_action: row.next_action ?? "" });
        }
      }
      const lastAccess = new Map<string, string>();
      if (options.includeLastAccess) {
        const rows = await tx.$queryRaw<Array<{ user_id: string; last_day: string | null }>>`
          ${loginMatchesCte(tenantId)}
          SELECT lm.user_id::text AS user_id, max(lm.day) AS last_day
            FROM login_matches lm
           WHERE lm.user_id = ANY(${ids}::uuid[])
           GROUP BY lm.user_id`;
        for (const row of rows) if (row.last_day) lastAccess.set(row.user_id, row.last_day);
      }

      const result = new Map<string, LegacyPeopleContext>();
      for (const record of users) {
        const payload = payloadOf(record);
        const company = text(payload.us_empresa);
        const level = text(payload.us_nivel);
        const lotation = (field: string) => {
          const key = text(payload[field]);
          return key === null ? null : lotationNames.get(field)?.get(normalizeLegacySourceKey(key)) ?? null;
        };
        const migration = migrations.get(record.id);
        result.set(record.id, {
          situation: legacyUserSituation(payload),
          profileName: company !== null && level !== null ? profileNames.get(JSON.stringify([company, level])) ?? null : null,
          lotation: { yard: lotation("us_patio"), sector: lotation("us_setor"), uop: lotation("us_uop"), delegacia: lotation("us_delegacia") },
          ...(options.includeMigration
            ? { migration: migration ? { status: migration.status, reason: migration.reason, nextAction: migration.next_action } : null }
            : {}),
          ...(options.includeLastAccess ? { lastAccessOn: lastAccess.get(record.id) ?? null } : {}),
        });
      }
      return result;
    });
  }
}
