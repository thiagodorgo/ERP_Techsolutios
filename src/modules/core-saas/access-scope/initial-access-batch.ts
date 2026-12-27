// B-DEPLOY-ACESSOS-INICIAIS · F1 — núcleo PURO da ferramenta de alcance em lote (plan §C3/C-05).
// Sem acesso a banco: toda leitura/escrita vive em scripts/acessos-iniciais.ts.
// Regras (§3.1, §5): toda pessoa ativa de organização ativa entra UMA vez na lista; alcance nasce
// VAZIO (proposta não é decisão → gravação recusada); ninguém alcança mais do que antes; menos só com a
// marca de restrito no arquivo aprovado; organização da plataforma fica fora, contada à parte.

/** Slug canônico da organização da plataforma (PLATFORM_SYSTEM_ORG_SLUG, cloud-cost-allocation.types). */
export const PLATFORM_ORG_SLUG = "platform";

export type BatchTenant = {
  readonly id: string;
  readonly slug: string;
  readonly active: boolean;
};

export type BatchPerson = {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly active: boolean;
  readonly hasBranch: boolean;
  /** Chaves de perfil (roles) atribuídas à pessoa — pode ser vazio. */
  readonly profiles: readonly string[];
};

export type ListingLine = {
  readonly organizacao: string;
  readonly pessoa: string;
  readonly perfis: string;
  /** VAZIO na proposta; só o arquivo aprovado pelo dono decide (§3.2). */
  readonly alcance: string;
  readonly recursos: string;
  readonly motivo: string;
  readonly proposta: string;
  readonly avisos: string;
};

export type InitialAccessListing = {
  readonly lines: readonly ListingLine[];
  readonly inactiveCount: number;
  readonly platformPeopleCount: number;
  /** TODA organização ativa (não-plataforma), inclusive sem pessoa ativa — citada, nunca omitida. */
  readonly organizations: readonly { readonly id: string; readonly slug: string; readonly activePeople: number }[];
};

export type AccessDecisionLine = {
  readonly personId: string;
  /** "ORGANIZACAO" | "RESTRITO" | "SEM_PATIO" | "" (vazio = sem decisão → recusa). */
  readonly reach: string;
  /** Códigos tipados "YARD:<id>" / "BRANCH:<id>" / "TEAM:<id>" (só para RESTRITO). */
  readonly resources: readonly string[];
  /** Motivo escrito — obrigatório para ORGANIZACAO, SEM_PATIO e BRANCH (§3.1). */
  readonly reason: string;
};

export type PlannedGrant = {
  readonly personId: string;
  readonly scopeType: "ORGANIZATION" | "BRANCH" | "YARD" | "TEAM";
  readonly resourceId: string | null;
};

export type ReachVerdict = "IGUAL" | "RESTRITO_OK" | "DIFERENTE";

export type ReachSnapshot = {
  readonly person: { readonly id: string; readonly restricted: boolean };
  readonly yards: number;
  readonly processes: number;
  /** CÓDIGOS dos pátios alcançados — a prova do §3.1 compara códigos, não contagens. */
  readonly yardIds: readonly string[];
};

/** O que a lista aprovada manda a pessoa alcançar (códigos de pátio). */
export type ApprovedReach = {
  readonly yardIds: readonly string[];
};

export function undecidedReach(): Error & { readonly code: string } {
  return Object.assign(
    new Error("alcance_indefinido: linha sem alcance decidido (proposta não é decisão) — gravação recusada"),
    { code: "alcance_indefinido" },
  );
}

export function invalidReach(reach: string): Error & { readonly code: string } {
  return Object.assign(new Error(`alcance_invalido: "${reach}" não é ORGANIZACAO nem RESTRITO`), {
    code: "alcance_invalido",
  });
}

export function invalidResource(resource: string): Error & { readonly code: string } {
  return Object.assign(
    new Error(`recurso_invalido: "${resource}" — esperado "YARD:<id>", "BRANCH:<id>" ou "TEAM:<id>"`),
    { code: "recurso_invalido" },
  );
}

export function missingReason(): Error & { readonly code: string } {
  return Object.assign(
    new Error(
      "motivo_obrigatorio: ver a empresa inteira, ficar sem pátio nenhum ou herdar filial inteira exige motivo escrito (§3.1)",
    ),
    { code: "motivo_obrigatorio" },
  );
}

export function closedButInherits(): Error & { readonly code: string } {
  return Object.assign(
    new Error(
      "sem_patio_com_filial: pessoa com filial legada herda os pátios dela — SEM_PATIO recusado (CA-15)",
    ),
    { code: "sem_patio_com_filial" },
  );
}

export function restrictedWithoutYard(): Error & { readonly code: string } {
  return Object.assign(
    new Error(
      "restrito_sem_patio: RESTRITO exige ao menos um pátio ou filial; equipe só vem junto dos pátios (§3.1)",
    ),
    { code: "restrito_sem_patio" },
  );
}

/** CA-01/CA-13: lista completa — cada pessoa ativa de organização ativa UMA vez; inativos e
 * plataforma ficam fora, contados à parte; organização ativa sem pessoa ativa é citada. */
export function buildInitialAccessListing(
  tenants: readonly BatchTenant[],
  people: readonly BatchPerson[],
): InitialAccessListing {
  const eligible = people.filter((person) => person.active);
  const nonPlatform = tenants.filter(
    (tenant) => tenant.active && tenant.slug !== PLATFORM_ORG_SLUG,
  );
  const lines: ListingLine[] = [];
  const seen = new Map<string, number>();
  for (const person of eligible) {
    if (person.tenantSlug === PLATFORM_ORG_SLUG) continue;
    const tenant = nonPlatform.find((candidate) => candidate.id === person.tenantId);
    if (!tenant) continue; // pessoa de organização inativa ou desconhecida fica fora da lista
    const index = seen.get(person.id);
    if (index !== undefined) {
      const previous = lines[index];
      if (previous.organizacao !== person.tenantId) {
        throw Object.assign(new Error("pessoa_em_multiplas_organizacoes: listagem inconsistente"), { code: "pessoa_em_multiplas_organizacoes" });
      }
      const profiles = previous.perfis ? previous.perfis.split(",") : [];
      lines[index] = {
        ...previous,
        perfis: [...new Set([...profiles, ...person.profiles])].join(","),
        avisos: previous.avisos || (person.hasBranch ? "tem filial no cadastro" : ""),
      };
      continue;
    }
    seen.set(person.id, lines.length);
    lines.push({
      organizacao: person.tenantId,
      pessoa: person.id,
      perfis: person.profiles.join(","),
      alcance: "",
      recursos: "",
      motivo: "",
      proposta: "",
      avisos: person.hasBranch ? "tem filial no cadastro" : "",
    });
  }
  const inactive = new Set(
    people
      .filter((person) => !person.active && person.tenantSlug !== PLATFORM_ORG_SLUG)
      .map((person) => person.id),
  );
  const platform = new Set(
    eligible.filter((person) => person.tenantSlug === PLATFORM_ORG_SLUG).map((person) => person.id),
  );
  const organizations = nonPlatform.map((tenant) => ({
    id: tenant.id,
    slug: tenant.slug,
    activePeople: lines.filter((line) => line.organizacao === tenant.id).length,
  }));
  return {
    lines,
    inactiveCount: inactive.size,
    platformPeopleCount: platform.size,
    organizations,
  };
}

/** CA-03/CA-14/CA-15: transforma o arquivo aprovado em concessões. Alcance vazio (proposta não é
 * decisão) recusa TUDO; ORGANIZACAO/SEM_PATIO/BRANCH sem motivo recusa; SEM_PATIO de quem herda
 * filial recusa; RESTRITO sem pátio ou filial recusa; recurso fora do formato recusa. */
export function buildInitialAccessPlan(
  people: readonly BatchPerson[],
  decisions: readonly AccessDecisionLine[],
): readonly PlannedGrant[] {
  const targets = people.filter(
    (person) => person.active && person.tenantSlug !== PLATFORM_ORG_SLUG,
  );
  if (new Set(targets.map((person) => person.tenantId)).size > 1) {
    throw Object.assign(new Error("multiplas_organizacoes: o lote precisa pertencer a uma organização"), { code: "multiplas_organizacoes" });
  }
  const targetIds = new Set(targets.map((person) => person.id));
  const decisionsByPerson = new Map<string, AccessDecisionLine>();
  for (const decision of decisions) {
    if (!targetIds.has(decision.personId)) {
      throw Object.assign(new Error("pessoa_nao_listada: decisão não pertence à lista de pessoas ativas"), { code: "pessoa_nao_listada" });
    }
    if (decisionsByPerson.has(decision.personId)) {
      throw Object.assign(new Error("decisao_duplicada: a pessoa aparece mais de uma vez"), { code: "decisao_duplicada" });
    }
    decisionsByPerson.set(decision.personId, decision);
  }
  const seen = new Set<string>();
  const grants: PlannedGrant[] = [];
  for (const person of targets) {
    if (seen.has(person.id)) {
      throw Object.assign(new Error("pessoa_duplicada: os perfis da pessoa devem vir consolidados"), { code: "pessoa_duplicada" });
    }
    seen.add(person.id);
    const line =
      decisionsByPerson.get(person.id) ?? {
        personId: person.id,
        reach: "",
        resources: [],
        reason: "",
      };
    if (line.reach === "") throw undecidedReach();
    if (needsReason(line) && line.reason.trim() === "") throw missingReason();
    if (line.reach === "SEM_PATIO" && person.hasBranch) throw closedButInherits();
    if (line.reach === "SEM_PATIO" && person.profiles.includes("tenant_admin")) {
      throw Object.assign(new Error("sem_patio_administrador: administrador sem alcance gravado vê a empresa inteira"), { code: "sem_patio_administrador" });
    }
    if (line.reach === "SEM_PATIO") continue;
    if (line.reach === "ORGANIZACAO") {
      grants.push({ personId: person.id, scopeType: "ORGANIZATION", resourceId: null });
      continue;
    }
    if (line.reach !== "RESTRITO") throw invalidReach(line.reach);
    if (line.resources.length === 0) throw undecidedReach();
    let hasYard = false;
    for (const resource of line.resources) {
      const separator = resource.indexOf(":");
      const kind = separator < 0 ? "" : resource.slice(0, separator);
      const resourceId = separator < 0 ? "" : resource.slice(separator + 1);
      if (resourceId === "") throw invalidResource(resource);
      if (kind === "YARD") {
        grants.push({ personId: person.id, scopeType: "YARD", resourceId });
        hasYard = true;
      } else if (kind === "BRANCH") {
        grants.push({ personId: person.id, scopeType: "BRANCH", resourceId });
        hasYard = true;
      } else if (kind === "TEAM") {
        grants.push({ personId: person.id, scopeType: "TEAM", resourceId });
      } else {
        throw invalidResource(resource);
      }
    }
    if (!hasYard) throw restrictedWithoutYard();
  }
  return grants;
}

/** §3.1: motivo escrito é obrigatório para ver tudo (ORGANIZACAO), ficar sem nada (SEM_PATIO)
 * e para herdar a filial inteira (BRANCH). */
function needsReason(line: AccessDecisionLine): boolean {
  return (
    line.reach === "ORGANIZACAO" ||
    line.reach === "SEM_PATIO" ||
    line.resources.some((resource) => resource.startsWith("BRANCH:"))
  );
}

function sameIds(actual: readonly string[], expected: readonly string[]): boolean {
  if (actual.length !== expected.length) return false;
  const set = new Set(expected);
  if (set.size !== expected.length || new Set(actual).size !== actual.length) return false;
  return actual.every((id) => set.has(id));
}

/** §3.1 itens 2 e 4: mais do que antes NUNCA; menos só com a marca de restrito; e o restrito só
 * fecha se os CÓDIGOS de pátio batem com a lista aprovada (contagem igual não basta). */
export function compareReach(
  before: ReachSnapshot,
  after: ReachSnapshot,
  expected: ApprovedReach,
): ReachVerdict {
  const person = before.person;
  if (after.yards > before.yards || after.processes > before.processes) return "DIFERENTE";
  if (after.yards !== before.yards && !person.restricted) return "DIFERENTE";
  if (after.processes !== before.processes && !person.restricted) return "DIFERENTE";
  if (person.restricted && !sameIds(after.yardIds, expected.yardIds)) return "DIFERENTE";
  if (!person.restricted && !sameIds(after.yardIds, expected.yardIds)) return "DIFERENTE";
  if (after.yards === before.yards && after.processes === before.processes) return "IGUAL";
  return "RESTRITO_OK";
}

/** CA-05: a conferência só sai 0 quando ninguém está de fora E toda comparação fechou. */
export function conferenceExitCode(
  people: readonly { readonly id: string }[],
  missing: readonly string[],
  comparisons: readonly { readonly personId: string; readonly verdict: ReachVerdict }[],
): 0 | 1 {
  for (const comparison of comparisons) {
    if (comparison.verdict === "DIFERENTE") return 1;
  }
  return missing.length === 0 ? 0 : 1;
}

/** Linha da lista APROVADA, já traduzida em códigos (§3.2). */
export type ApprovedLine = {
  readonly personId: string;
  readonly reach: "ORGANIZACAO" | "RESTRITO" | "SEM_PATIO";
  readonly yardIds: readonly string[];
  readonly branchIds: readonly string[];
  readonly teamIds: readonly string[];
};

/** O alcance EFETIVO da pessoa, medido pelo leitor de alcance efetivo; nunca usar linhas cruas. */
export type CurrentAccess = {
  readonly personId: string;
  readonly organization: boolean;
  readonly yardIds: readonly string[];
  readonly branchIds: readonly string[];
  readonly teamIds: readonly string[];
  readonly authorityIds: readonly string[];
};

/** CA-05/T-16: o alcançado hoje é EXATAMENTE o que a lista aprovada diz — nada a mais, nada a
 * menos, código a código. */
export function matchesApproved(current: CurrentAccess, approved: ApprovedLine): boolean {
  if (current.personId !== approved.personId) return false;
  // AUTHORITY não pode ser aprovado nesta ferramenta e pode abrir processos de todos os pátios.
  // Falha fechada também se o chamador não mediu essa dimensão.
  if (!Array.isArray(current.authorityIds) || current.authorityIds.length !== 0) return false;
  if (approved.reach === "ORGANIZACAO") return current.organization;
  if (current.organization) return false;
  if (approved.reach === "SEM_PATIO") {
    return (
      current.yardIds.length === 0 &&
      current.branchIds.length === 0 &&
      current.teamIds.length === 0
    );
  }
  return (
    sameIds(current.yardIds, approved.yardIds) &&
    sameIds(current.branchIds, approved.branchIds) &&
    sameIds(current.teamIds, approved.teamIds)
  );
}

/** T-16: quem diverge da lista — inclusive quem não tem linha aprovada (fail-closed). */
export function conferenceDivergences(
  currents: readonly CurrentAccess[],
  approveds: readonly ApprovedLine[],
): readonly string[] {
  const approvedByPerson = new Map<string, ApprovedLine>();
  for (const approved of approveds) {
    if (approvedByPerson.has(approved.personId)) {
      throw Object.assign(new Error("decisao_duplicada: a pessoa aparece mais de uma vez"), { code: "decisao_duplicada" });
    }
    approvedByPerson.set(approved.personId, approved);
  }
  const divergent: string[] = [];
  for (const current of currents) {
    const approved = approvedByPerson.get(current.personId);
    if (approved === undefined) {
      divergent.push(current.personId);
      continue;
    }
    if (!matchesApproved(current, approved)) divergent.push(current.personId);
  }
  return divergent;
}
