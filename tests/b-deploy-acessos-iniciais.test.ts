// B-DEPLOY-ACESSOS-INICIAIS · F1 — testes leves (sem banco) da ferramenta de alcance em lote.
// Plano: planos/plano-B-DEPLOY-ACESSOS-INICIAIS.md (C4: T-01; CA-01).
// T-01 prova a lista completa: toda pessoa ativa de organização ativa entra UMA vez, com ou sem
// perfil, com ou sem filial legada; inativos e a organização da plataforma ficam fora, contados
// à parte; organização ativa sem pessoa ativa é citada, nunca omitida (CA-13 na listagem).
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildInitialAccessListing,
  buildInitialAccessPlan,
  compareReach,
  conferenceDivergences,
  conferenceExitCode,
  matchesApproved,
  type BatchPerson,
  type BatchTenant,
  type CurrentAccess,
  type ReachSnapshot,
} from "../src/modules/core-saas/access-scope/initial-access-batch.js";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_PLATFORM = "33333333-3333-4333-8333-333333333333";

function person(id: string, overrides: Partial<BatchPerson> = {}): BatchPerson {
  return {
    id,
    tenantId: ORG_A,
    tenantSlug: "org-a",
    active: true,
    hasBranch: false,
    profiles: [],
    ...overrides,
  };
}

const tenants: BatchTenant[] = [
  { id: ORG_A, slug: "org-a", active: true },
  { id: ORG_B, slug: "org-b", active: true }, // ativa, sem nenhuma pessoa
  { id: ORG_PLATFORM, slug: "platform", active: true },
  { id: "44444444-4444-4444-8444-444444444444", slug: "org-inativa", active: false },
];

test("T-01 toda pessoa ativa entra uma vez na lista", () => {
  const people: BatchPerson[] = [
    person("aaaaaaaa-0000-4000-8000-000000000001"), // sem perfil nenhum
    person("aaaaaaaa-0000-4000-8000-000000000002", { hasBranch: true, profiles: ["field_technician"] }),
    person("aaaaaaaa-0000-4000-8000-000000000003", { profiles: ["manager", "finance"] }),
    person("aaaaaaaa-0000-4000-8000-000000000004", { active: false }), // inativa
    person("aaaaaaaa-0000-4000-8000-000000000005", { tenantId: ORG_PLATFORM, tenantSlug: "platform" }),
    person("aaaaaaaa-0000-4000-8000-000000000001"), // duplicada na entrada — entra UMA vez
  ];

  const listing = buildInitialAccessListing(tenants, people);

  // CA-01: toda pessoa ativa de organização ativa (não-plataforma) entra exatamente uma vez.
  const personIds = listing.lines.map((line) => line.pessoa);
  assert.deepEqual(
    [...personIds].sort(),
    [
      "aaaaaaaa-0000-4000-8000-000000000001",
      "aaaaaaaa-0000-4000-8000-000000000002",
      "aaaaaaaa-0000-4000-8000-000000000003",
    ].sort(),
  );

  // Quem tem filial legada entra (red-control: rascunho que lista só quem tem perfil de pátio falha).
  const withBranch = listing.lines.find((line) => line.pessoa === "aaaaaaaa-0000-4000-8000-000000000002");
  assert.ok(withBranch, "pessoa com filial legada precisa entrar na lista");

  // Quem não tem perfil nenhum entra, com perfis vazio.
  const noProfile = listing.lines.find((line) => line.pessoa === "aaaaaaaa-0000-4000-8000-000000000001");
  assert.ok(noProfile, "pessoa sem perfil precisa entrar na lista");
  assert.equal(noProfile.perfis, "");

  // Dois perfis entram na mesma linha.
  const twoProfiles = listing.lines.find((line) => line.pessoa === "aaaaaaaa-0000-4000-8000-000000000003");
  assert.ok(twoProfiles);
  assert.equal(twoProfiles.perfis, "manager,finance");

  // Alcance nasce VAZIO — só o dono responde P-1 (plan §3.1/§5).
  for (const line of listing.lines) assert.equal(line.alcance, "");

  // Inativos e a organização da plataforma ficam FORA, contados à parte.
  assert.equal(listing.inactiveCount, 1);
  assert.equal(listing.platformPeopleCount, 1);
  assert.ok(!personIds.includes("aaaaaaaa-0000-4000-8000-000000000004"));
  assert.ok(!personIds.includes("aaaaaaaa-0000-4000-8000-000000000005"));

  // Organização ativa sem pessoa ativa é CITADA, nunca omitida (CA-13); inativa fica fora.
  const citedIds = listing.organizations.map((org) => org.id);
  assert.ok(citedIds.includes(ORG_B), "organização ativa sem pessoas precisa ser citada");
  assert.ok(!citedIds.includes("44444444-4444-4444-8444-444444444444"), "organização inativa fica fora");
  const orgB = listing.organizations.find((org) => org.id === ORG_B);
  assert.equal(orgB?.activePeople, 0);
});

test("T-01a plano recusa alcance vazio e transforma decisões em concessões", () => {
  const people: BatchPerson[] = [
    person("aaaaaaaa-0000-4000-8000-000000000001"),
    person("aaaaaaaa-0000-4000-8000-000000000002", { hasBranch: true }),
  ];

  // Alcance vazio (proposta sem decisão) → recusa, nada é planejado.
  assert.throws(
    () =>
      buildInitialAccessPlan(people, [
        { personId: "aaaaaaaa-0000-4000-8000-000000000001", reach: "", resources: [], reason: "" },
      ]),
    /alcance_indefinido/,
  );

  // Pessoa sem linha de decisão → mesma recusa (fail-closed).
  assert.throws(() => buildInitialAccessPlan(people, []), /alcance_indefinido/);

  const grants = buildInitialAccessPlan(people, [
    {
      personId: "aaaaaaaa-0000-4000-8000-000000000001",
      reach: "ORGANIZACAO",
      resources: [],
      reason: "dona da organização, por decisão do dono no arquivo aprovado",
    },
    {
      personId: "aaaaaaaa-0000-4000-8000-000000000002",
      reach: "RESTRITO",
      resources: [`YARD:${ORG_A}`, `BRANCH:${ORG_B}`, `TEAM:${ORG_A}`],
      reason: "trabalha na filial inteira e despacha a equipe",
    },
  ]);

  assert.deepEqual(grants, [
    { personId: "aaaaaaaa-0000-4000-8000-000000000001", scopeType: "ORGANIZATION", resourceId: null },
    { personId: "aaaaaaaa-0000-4000-8000-000000000002", scopeType: "YARD", resourceId: ORG_A },
    { personId: "aaaaaaaa-0000-4000-8000-000000000002", scopeType: "BRANCH", resourceId: ORG_B },
    { personId: "aaaaaaaa-0000-4000-8000-000000000002", scopeType: "TEAM", resourceId: ORG_A },
  ]);

  // Recurso sem tipo ou tipo desconhecido → recusa.
  assert.throws(
    () =>
      buildInitialAccessPlan([people[0]], [
        { personId: people[0].id, reach: "RESTRITO", resources: [ORG_A], reason: "" },
      ]),
    /recurso_invalido/,
  );

  // RESTRITO sem nenhum pátio ou filial (só equipe) → recusa (§3.1: ao menos um pátio;
  // equipe vem JUNTO dos pátios, nunca sozinha).
  assert.throws(
    () =>
      buildInitialAccessPlan([people[0]], [
        { personId: people[0].id, reach: "RESTRITO", resources: [`TEAM:${ORG_A}`], reason: "" },
      ]),
    /restrito_sem_patio/,
  );
});

test("T-01b comparador de alcance: igual, restrito com ordem, qualquer outra coisa é DIFERENTE", () => {
  const y1 = "55555555-0000-4000-8000-000000000001";
  const y2 = "55555555-0000-4000-8000-000000000002";
  const y3 = "55555555-0000-4000-8000-000000000003";
  const y4 = "55555555-0000-4000-8000-000000000004";

  function snapshot(
    restricted: boolean,
    yardIds: readonly string[],
    processes = 10,
  ): ReachSnapshot {
    return {
      person: { id: "p1", restricted },
      yards: yardIds.length,
      processes,
      yardIds: [...yardIds],
    };
  }

  const base = snapshot(false, [y1, y2, y3]);
  assert.equal(compareReach(base, { ...base }, { yardIds: [y1, y2, y3] }), "IGUAL");

  // Menos SEM a marca de restrito → aborta (§3.1 item 4).
  assert.equal(
    compareReach(base, snapshot(false, [y1, y2]), { yardIds: [y1, y2, y3] }),
    "DIFERENTE",
  );
  assert.equal(
    compareReach(base, { ...snapshot(false, [y1, y2, y3]), processes: 9 }, { yardIds: [y1, y2, y3] }),
    "DIFERENTE",
  );

  // Mais do que antes, sempre → aborta (§3.1 item 2), mesmo para restrito.
  assert.equal(
    compareReach(snapshot(true, [y1, y2, y3]), snapshot(true, [y1, y2, y3, y4]), {
      yardIds: [y1, y2, y3, y4],
    }),
    "DIFERENTE",
  );

  // Menos COM a marca de restrito, nos pátios da lista → permitido (ordem do dono no arquivo).
  assert.equal(
    compareReach(snapshot(true, [y1, y2, y3]), snapshot(true, [y1], 4), { yardIds: [y1] }),
    "RESTRITO_OK",
  );

  // UM PÁTIO, MAS O ERRADO: mesma contagem, código trocado → DIFERENTE (a prova do §3.1
  // compara CÓDIGOS de pátio, não contagens; vermelho-controle do T-02).
  assert.equal(
    compareReach(snapshot(true, [y1, y2, y3]), snapshot(true, [y1, y2, y4], 10), {
      yardIds: [y1, y2, y3],
    }),
    "DIFERENTE",
  );
});

test("T-01c código de saída da conferência: 0 só com todos medidos e comparação fechada", () => {
  const people = [{ id: "p1" }, { id: "p2" }, { id: "p3" }];

  assert.equal(conferenceExitCode(people, [], []), 0);
  assert.equal(
    conferenceExitCode(people, [], [
      { personId: "p1", verdict: "IGUAL" },
      { personId: "p2", verdict: "RESTRITO_OK" },
    ]),
    0,
  );

  // Um de fora → 1 (CA-05).
  assert.equal(conferenceExitCode(people, ["p3"], []), 1);

  // Comparação que não fecha → 1.
  assert.equal(
    conferenceExitCode(people, [], [{ personId: "p1", verdict: "DIFERENTE" }]),
    1,
  );
});

test("T-01d comparador da conferência: só bate com a lista aprovada, pessoa a pessoa", () => {
  const y1 = "55555555-0000-4000-8000-000000000001";
  const y2 = "55555555-0000-4000-8000-000000000002";
  const t1 = "66666666-0000-4000-8000-000000000001";

  // RESTRITO: exatamente os recursos da lista.
  assert.equal(
    matchesApproved(
      {
        personId: "p1",
        organization: false,
        yardIds: [y1],
        branchIds: [],
        teamIds: [t1],
        authorityIds: [],
      },
      { personId: "p1", reach: "RESTRITO", yardIds: [y1], branchIds: [], teamIds: [t1] },
    ),
    true,
  );
  // Pátio trocado (mesma contagem) → não bate.
  assert.equal(
    matchesApproved(
      { personId: "p1", organization: false, yardIds: [y2], branchIds: [], teamIds: [t1], authorityIds: [] },
      { personId: "p1", reach: "RESTRITO", yardIds: [y1], branchIds: [], teamIds: [t1] },
    ),
    false,
  );
  // RESTRITO que virou ORGANIZATION → não bate.
  assert.equal(
    matchesApproved(
      { personId: "p1", organization: true, yardIds: [], branchIds: [], teamIds: [], authorityIds: [] },
      { personId: "p1", reach: "RESTRITO", yardIds: [y1], branchIds: [], teamIds: [] },
    ),
    false,
  );
  // SEM_PATIO: nenhuma linha própria.
  assert.equal(
    matchesApproved(
      { personId: "p2", organization: false, yardIds: [], branchIds: [], teamIds: [], authorityIds: [] },
      { personId: "p2", reach: "SEM_PATIO", yardIds: [], branchIds: [], teamIds: [] },
    ),
    true,
  );
  // SEM_PATIO com linha de pátio → não bate.
  assert.equal(
    matchesApproved(
      { personId: "p2", organization: false, yardIds: [y1], branchIds: [], teamIds: [], authorityIds: [] },
      { personId: "p2", reach: "SEM_PATIO", yardIds: [], branchIds: [], teamIds: [] },
    ),
    false,
  );
  // ORGANIZACAO: linha ORGANIZATION presente.
  assert.equal(
    matchesApproved(
      { personId: "p3", organization: true, yardIds: [], branchIds: [], teamIds: [], authorityIds: [] },
      { personId: "p3", reach: "ORGANIZACAO", yardIds: [], branchIds: [], teamIds: [] },
    ),
    true,
  );

  // Divergências: quem não bate E quem está sem linha aprovada.
  const currents = [
    { personId: "p1", organization: false, yardIds: [y2], branchIds: [], teamIds: [], authorityIds: [] },
    { personId: "p2", organization: false, yardIds: [], branchIds: [], teamIds: [], authorityIds: [] },
    { personId: "p3", organization: false, yardIds: [], branchIds: [], teamIds: [], authorityIds: [] },
  ];
  const approveds = [
    { personId: "p1", reach: "RESTRITO" as const, yardIds: [y1], branchIds: [], teamIds: [] },
    { personId: "p2", reach: "SEM_PATIO" as const, yardIds: [], branchIds: [], teamIds: [] },
  ];
  assert.deepEqual(conferenceDivergences(currents, approveds), ["p1", "p3"]);
  // Tudo certo → ninguém diverge.
  assert.deepEqual(
    conferenceDivergences(
      [
        { personId: "p1", organization: false, yardIds: [y1], branchIds: [], teamIds: [], authorityIds: [] },
        { personId: "p2", organization: false, yardIds: [], branchIds: [], teamIds: [], authorityIds: [] },
      ],
      approveds,
    ),
    [],
  );
});

test("T-14 ver tudo ou nada exige motivo e proposta não vira decisão", () => {
  const semFilial = person("aaaaaaaa-0000-4000-8000-000000000001");
  const comFilial = person("aaaaaaaa-0000-4000-8000-000000000002", { hasBranch: true });

  // ORGANIZACAO sem motivo → recusa (CA-14).
  assert.throws(
    () =>
      buildInitialAccessPlan([semFilial], [
        { personId: semFilial.id, reach: "ORGANIZACAO", resources: [], reason: "  " },
      ]),
    /motivo_obrigatorio/,
  );
  // SEM_PATIO sem motivo → recusa (CA-14).
  assert.throws(
    () =>
      buildInitialAccessPlan([semFilial], [
        { personId: semFilial.id, reach: "SEM_PATIO", resources: [], reason: "" },
      ]),
    /motivo_obrigatorio/,
  );
  // BRANCH (filial inteira) sem motivo → recusa (CA-14).
  assert.throws(
    () =>
      buildInitialAccessPlan([comFilial], [
        { personId: comFilial.id, reach: "RESTRITO", resources: [`BRANCH:${ORG_B}`], reason: "" },
      ]),
    /motivo_obrigatorio/,
  );

  // Proposta com alcance em branco NÃO vira decisão → recusa (CA-14).
  assert.throws(
    () =>
      buildInitialAccessPlan([semFilial], [
        { personId: semFilial.id, reach: "", resources: [`YARD:${ORG_A}`], reason: "proposta" },
      ]),
    /alcance_indefinido/,
  );

  // Recurso AUTHORITY: → recusado (CA-14; autoridade não é linha de arquivo).
  assert.throws(
    () =>
      buildInitialAccessPlan([semFilial], [
        {
          personId: semFilial.id,
          reach: "RESTRITO",
          resources: [`YARD:${ORG_A}`, `AUTHORITY:${ORG_B}`],
          reason: "",
        },
      ]),
    /recurso_invalido/,
  );

  // SEM_PATIO para quem herda filial → recusado (M-20, CA-15).
  assert.throws(
    () =>
      buildInitialAccessPlan([comFilial], [
        { personId: comFilial.id, reach: "SEM_PATIO", resources: [], reason: "não opera pátio" },
      ]),
    /sem_patio_com_filial/,
  );

  // SEM_PATIO com motivo, sem filial → nenhuma concessão.
  assert.deepEqual(
    buildInitialAccessPlan([semFilial], [
      { personId: semFilial.id, reach: "SEM_PATIO", resources: [], reason: "só leitura financeira" },
    ]),
    [],
  );

  // ORGANIZACAO com motivo → concessão ORGANIZATION (motivo não é opcional, mas basta).
  assert.deepEqual(
    buildInitialAccessPlan([semFilial], [
      { personId: semFilial.id, reach: "ORGANIZACAO", resources: [], reason: "dona da operação" },
    ]),
    [{ personId: semFilial.id, scopeType: "ORGANIZATION", resourceId: null }],
  );
});

test("T-01e conferência recusa códigos repetidos que ocultam pátio faltante e pessoa trocada", () => {
  const approved = { personId: "p1", reach: "RESTRITO" as const, yardIds: ["y1", "y2"], branchIds: [], teamIds: [] };
  assert.equal(matchesApproved({ personId: "p1", organization: false, yardIds: ["y1", "y1"], branchIds: [], teamIds: [], authorityIds: [] }, approved), false);
  assert.equal(matchesApproved({ personId: "p2", organization: false, yardIds: ["y1", "y2"], branchIds: [], teamIds: [], authorityIds: [] }, approved), false);
});

test("P-ADMIN-MARCADO-SEM-PATIO administrador sem alcance não pode ser aprovado como sem pátio", () => {
  const admin = person("admin", { profiles: ["manager", "tenant_admin"] });
  const decision = { personId: "admin", reach: "SEM_PATIO", resources: [], reason: "não opera" };
  assert.throws(() => buildInitialAccessPlan([admin], [decision]), /sem_patio_administrador/);
  const manager = person("manager", { profiles: ["manager"] });
  assert.deepEqual(buildInitialAccessPlan([manager], [{ ...decision, personId: "manager" }]), []);
});

test("CA-02 empresa inteira também exige pátios aprovados pelos códigos, não apenas contagem", () => {
  const personRef = { id: "p1", restricted: false };
  const before: ReachSnapshot = { person: personRef, yards: 2, processes: 3, yardIds: ["y1", "y2"] };
  const after: ReachSnapshot = { ...before, yardIds: ["y1", "y3"] };
  assert.equal(compareReach(before, after, { yardIds: ["y1", "y2"] }), "DIFERENTE");
});

test("CA-14 a proposta nunca pré-preenche o motivo obrigatório da decisão", () => {
  const listing = buildInitialAccessListing(tenants, [person("p1"), person("p2", { hasBranch: true })]);
  assert.deepEqual(listing.lines.map((line) => line.motivo), ["", ""]);
});

const decisaoP1 = { personId: "p1", reach: "RESTRITO", resources: ["YARD:y1"], reason: "" };
const decisaoP2 = { personId: "p2", reach: "RESTRITO", resources: ["YARD:y2"], reason: "" };

test("CA-04 recusa decisões duplicadas para a mesma pessoa", () => {
  assert.throws(() => buildInitialAccessPlan([person("p1")], [decisaoP1, decisaoP1]), /decisao_duplicada/);
});

test("CA-04 recusa decisão de pessoa não listada", () => {
  assert.throws(() => buildInitialAccessPlan([person("p1")], [decisaoP1, decisaoP2]), /pessoa_nao_listada/);
});

test("CA-04 recusa lote com duas organizações", () => {
  const b = person("p2", { tenantId: ORG_B, tenantSlug: "org-b" });
  assert.throws(() => buildInitialAccessPlan([person("p1"), b], [decisaoP1, decisaoP2]), /multiplas_organizacoes/);
});

test("CA-15 e CA-16 recusam autoridade efetiva mesmo com listas de pátio e filial vazias", () => {
  const current = {
    personId: "p1", organization: false, yardIds: [], branchIds: [], teamIds: [], authorityIds: ["autoridade-1"],
  };
  const approved = { personId: "p1", reach: "SEM_PATIO" as const, yardIds: [], branchIds: [], teamIds: [] };
  assert.equal(matchesApproved(current, approved), false);
  assert.deepEqual(conferenceDivergences([current], [approved]), ["p1"]);
  const incompleto = { personId: "p1", organization: false, yardIds: [], branchIds: [], teamIds: [] };
  assert.equal(matchesApproved(incompleto as unknown as CurrentAccess, approved), false, "dimensão não medida não passa");
  assert.equal(matchesApproved(current, { ...approved, reach: "RESTRITO" }), false);
  assert.equal(matchesApproved({ ...current, organization: true }, { ...approved, reach: "ORGANIZACAO" }), false);
});

test("CA-16 a conferência recusa lista aprovada com decisão duplicada", () => {
  const current = { personId: "p1", organization: false, yardIds: ["y1"], branchIds: [], teamIds: [], authorityIds: [] };
  const first = { personId: "p1", reach: "RESTRITO" as const, yardIds: ["y2"], branchIds: [], teamIds: [] };
  const last = { ...first, yardIds: ["y1"] };
  assert.throws(() => conferenceDivergences([current], [first, last]), /decisao_duplicada/);
});

test("CA-15 rejeita pessoa duplicada que esconderia perfil de administrador", () => {
  const first = person("p1", { profiles: ["manager"] });
  const second = person("p1", { profiles: ["tenant_admin"] });
  const decision = { personId: "p1", reach: "SEM_PATIO", resources: [], reason: "decisão" };
  assert.throws(() => buildInitialAccessPlan([first, second], [decision]), /pessoa_duplicada/);
});

test("CA-01 listagem consolida perfis e aviso de filial em linhas repetidas da pessoa", () => {
  const a = person("p1", { profiles: ["manager"] });
  const b = person("p1", { profiles: ["tenant_admin"], hasBranch: true });
  const listing = buildInitialAccessListing(tenants, [a, b]);
  assert.equal(listing.lines.length, 1);
  assert.deepEqual(listing.lines[0].perfis.split(",").sort(), ["manager", "tenant_admin"]);
  assert.match(listing.lines[0].avisos, /filial/);
});

test("CA-04 listagem recusa mesma pessoa associada a duas organizações", () => {
  const a = person("p1");
  const b = person("p1", { tenantId: ORG_B, tenantSlug: "org-b" });
  assert.throws(() => buildInitialAccessListing(tenants, [a, b]), /pessoa_em_multiplas_organizacoes/);
});
