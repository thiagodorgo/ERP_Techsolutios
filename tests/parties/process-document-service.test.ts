import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// B-LEG-M08-06 (§7.1) — provas de serviço e de função pura dos documentos de saída.
// Tudo aqui exercita o PRODUTO (as funções reais de src/modules/parties/process-document*.ts),
// nunca um assert.fail fixo: cada caso fica vermelho se a regra do plano sair do código.
process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

// §3.3 do plano — o de-para ve_status → ImpoundStatus como ORÁCULO INDEPENDENTE (escrito aqui de
// propósito a partir do plano, não lido do produto: senão o teste seria tautológico).
const ESTADOS = [
  "IN_REMOVAL",
  "RECEPTION",
  "ACTIVE_CUSTODY",
  "RELEASE_IN_PROGRESS",
  "RELEASED_FOR_REPAIR",
  "RELEASED",
  "AUCTION_ELIGIBLE",
  "AUCTION_PREP",
  "LOTTED",
  "AUCTIONED",
  "AUCTION_CLOSED",
  "DIRECT_RECYCLING",
  "JUDICIAL_HOLD",
  "TRANSFERRED_OUT",
  "RELEASED_BY_COURT",
  "CLOSED",
] as const;

const PERMITIDOS: Record<string, readonly string[]> = {
  TRANSPORT_AUTHORIZATION: [
    "ACTIVE_CUSTODY",
    "RELEASE_IN_PROGRESS",
    "RELEASED",
    "AUCTION_ELIGIBLE",
    "AUCTION_PREP",
    "LOTTED",
    "AUCTIONED",
    "AUCTION_CLOSED",
  ],
  DRIVER_TERM: ["ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"],
  REPAIR_SHOP_TERM: [
    "ACTIVE_CUSTODY",
    "RELEASE_IN_PROGRESS",
    "AUCTION_ELIGIBLE",
    "AUCTION_PREP",
    "LOTTED",
    "RELEASED_FOR_REPAIR",
  ],
};

const SEMPRE_RECUSADOS = ["IN_REMOVAL", "RECEPTION", "JUDICIAL_HOLD", "DIRECT_RECYCLING", "TRANSFERRED_OUT", "CLOSED", "RELEASED_BY_COURT"];

function processo(status: string, enteredAt: Date | undefined) {
  return { status, enteredAt } as never;
}

function pessoa(over: Record<string, unknown> = {}) {
  const now = new Date("2026-12-05T12:00:00.000Z");
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    kind: "PERSON",
    displayName: "Pessoa Sintética Alfa",
    tradeName: "Oficina Sintética",
    documentType: "CPF",
    documentKey: "52998224725",
    documentCountry: undefined,
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [
      { id: randomUUID(), kind: "PHONE", source: "operador", phone: "11987654321", validFrom: now, isCurrent: true },
      {
        id: randomUUID(),
        kind: "ADDRESS",
        source: "operador",
        street: "Rua Sintética",
        number: "100",
        complement: "Bloco B",
        neighborhood: "Centro",
        city: "Cidade Sintética",
        state: "SP",
        postalCode: "01000000",
        validFrom: now,
        isCurrent: true,
      },
    ],
    kinds: ["AUTHORIZED_TRANSPORTER"],
    createdAt: now,
    updatedAt: now,
    ...over,
  } as never;
}

function papel(role: string, partyId: string) {
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    processId: randomUUID(),
    partyId,
    role,
    snapshot: {
      displayName: "Retrato Sintético",
      tradeName: "Retrato Oficina",
      documentType: "CPF",
      documentKey: "52998224725",
      documents: [],
      contacts: [
        { kind: "PHONE", source: "retrato", phone: "1133221100" },
        { kind: "ADDRESS", source: "retrato", street: "Avenida do Retrato", city: "Cidade do Retrato", state: "RJ", postalCode: "20000000" },
      ],
      recordedAt: "2026-12-05T10:00:00.000Z",
    },
    source: "operator",
    effectiveAt: new Date("2026-12-05T10:00:00.000Z"),
    createdAt: new Date("2026-12-05T10:00:00.000Z"),
  } as never;
}

const IMPRESSO = {
  issuer: { legalName: "Empresa Sintética Ltda", document: "11222333000181" },
  letterhead: { branchId: null, hasLogo: false, address: "Rua do Pátio, 1", phone: "1130000000", email: "patio@example.invalid" },
  yard: { name: "Pátio Sintético", street: "Rua do Pátio", number: "1", neighborhood: "Centro", city: "Cidade Sintética", state: "SP", timezone: "America/Sao_Paulo" },
  vehicleTypeName: "Automóvel",
  issuedDateLong: "5 de Dezembro de 2026",
  ombudsman: { phone: "", email: "" },
} as const;

async function carregar() {
  const [doc, dto, types, partyDto, partyTypes] = await Promise.all([
    import("../../src/modules/parties/process-document.js"),
    import("../../src/modules/parties/process-document.dto.js"),
    import("../../src/modules/parties/process-document.types.js"),
    import("../../src/modules/parties/party.dto.js"),
    import("../../src/modules/parties/party.types.js"),
  ]);
  return { ...doc, ...dto, ...types, ...partyDto, ...partyTypes };
}

// T-U6 (parte pura) + M1/M2/M4 — os conjuntos de estado são exatamente os do §3.3.
test("T-U6 (função pura) — allowedStatusesFor devolve exatamente o de-para do §3.3 para os três documentos", async () => {
  const m = await carregar();
  for (const tipo of Object.keys(PERMITIDOS)) {
    const obtido = [...m.allowedStatusesFor(tipo as never)].sort();
    assert.deepEqual(obtido, [...PERMITIDOS[tipo]!].sort(), `conjunto de ${tipo}`);
  }
  // Os sempre-recusados não entram em NENHUM dos três (M4: tirar JUDICIAL_HOLD daqui deixa vermelho).
  for (const tipo of Object.keys(PERMITIDOS)) {
    for (const estado of SEMPRE_RECUSADOS) {
      assert.ok(
        !(m.allowedStatusesFor(tipo as never) as readonly string[]).includes(estado),
        `${estado} deveria ser recusado em ${tipo}`,
      );
    }
  }
  // Sanidade: a união dos conjuntos nunca inventa estado fora dos 14.
  for (const tipo of Object.keys(PERMITIDOS)) {
    for (const estado of m.allowedStatusesFor(tipo as never)) {
      assert.ok((ESTADOS as readonly string[]).includes(estado), `estado inventado ${estado}`);
    }
  }
});

// T-U6 (parte pura) + M3 — entrada não confirmada (o ve_confirmado do velho) recusa os três.
test("T-U6 (função pura) — processo sem enteredAt é recusado nos três documentos; com estado recusado, a reason nomeia o estado", async () => {
  const m = await carregar();
  for (const tipo of ["TRANSPORT_AUTHORIZATION", "DRIVER_TERM", "REPAIR_SHOP_TERM"] as const) {
    assert.throws(
      () => m.assertDocumentAllowed(processo("ACTIVE_CUSTODY", undefined), tipo),
      (error: unknown) =>
        error instanceof m.PartyError &&
        error.statusCode === 409 &&
        error.code === "DOCUMENT_STATUS_NOT_ALLOWED" &&
        error.reason === "entry_not_confirmed",
      `${tipo} sem enteredAt`,
    );
    assert.throws(
      () => m.assertDocumentAllowed(processo("JUDICIAL_HOLD", new Date()), tipo),
      (error: unknown) =>
        error instanceof m.PartyError &&
        error.statusCode === 409 &&
        error.code === "DOCUMENT_STATUS_NOT_ALLOWED" &&
        error.reason === "status_judicial_hold",
      `${tipo} em JUDICIAL_HOLD`,
    );
  }
  // Estado permitido com entrada confirmada não lança.
  m.assertDocumentAllowed(processo("ACTIVE_CUSTODY", new Date()), "DRIVER_TERM");
  m.assertDocumentAllowed(processo("RELEASED_FOR_REPAIR", new Date()), "REPAIR_SHOP_TERM");
  m.assertDocumentAllowed(processo("RELEASED", new Date()), "TRANSPORT_AUTHORIZATION");
});

// T-U2 (parte pura) — B-LEG-M08-06b (decisoes-dono.md:1197): com ou sem permissão pessoal, a carga sai sem pessoa.
test("T-U2 (função pura) — com ou sem dado pessoal a carga dos termos sai com party:null e sem máscara de nome ou contato", async () => {
  const m = await carregar();
  const party = pessoa();
  const role = papel("REPAIR_SHOP_CONTACT", (party as { id: string }).id);
  const processo = {
    id: randomUUID(),
    tenantId: (party as { tenantId: string }).tenantId,
    vehiclePlate: "SYN1A23",
    vehicleChassis: "CHASSISINTETICO0001",
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Sintética",
    enteredAt: new Date("2026-12-05T09:00:00.000Z"),
    custodySeqHead: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never;

  // Os campos antigos (pessoa, papel, permissão pessoal) são passados de propósito: a função os ignora.
  const comCamposAntigos = (personal: boolean) =>
    ({ process: processo, party, role, release: undefined, personal, issuedAt: new Date("2026-12-05T14:30:00.000Z"), print: IMPRESSO }) as never;
  const sem = m.buildExitDocumentPayload({ ...(comCamposAntigos(false) as object), documentType: "REPAIR_SHOP_TERM" } as never);
  const com = m.buildExitDocumentPayload({ ...(comCamposAntigos(true) as object), documentType: "REPAIR_SHOP_TERM" } as never);

  const retrato = (role as { snapshot: { displayName: string; tradeName?: string; documentKey: string; contacts: readonly { kind: string; phone?: string; street?: string; city?: string; postalCode?: string }[] } }).snapshot;
  for (const carga of [sem, com]) {
    assert.equal(carga.personalData, false);
    assert.equal(carga.party, null);
    const bruto = JSON.stringify(m.toExitDocumentDto(carga));
    for (const sentinela of [
      retrato.displayName,
      m.maskName(retrato.displayName),
      retrato.documentKey,
      m.maskDocument(retrato.documentKey),
      retrato.contacts[0]!.phone,
      m.maskDocument(retrato.contacts[0]!.phone),
      m.maskText(retrato.contacts[1]!.street),
      "Pessoa Sintética Alfa",
      "11987654321",
    ].filter((value): value is string => typeof value === "string" && value.length > 0)) {
      assert.ok(!bruto.includes(sentinela), `a carga não traz ${sentinela}`);
    }
  }
  // Sem liberação FOR_REPAIR, nada se inventa (D-007).
  assert.equal(sem.release, null);
});

// T-U3 (parte pura) — B-LEG-M08-06b: nem o retrato (termo) nem o cadastro (transporte) entram na carga.
test("T-U3 (função pura) — o termo e o transporte saem com party:null, sem o contato do retrato nem o do cadastro", async () => {
  const m = await carregar();
  const party = pessoa();
  const role = papel("DRIVER", (party as { id: string }).id);
  const base = {
    process: {
      id: randomUUID(),
      tenantId: (party as { tenantId: string }).tenantId,
      vehicleUnidentified: false,
      profileId: randomUUID(),
      status: "ACTIVE_CUSTODY",
      originAuthority: "Autoridade Sintética",
      enteredAt: new Date(),
      custodySeqHead: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never,
    party,
    role,
    release: undefined,
    personal: true,
    issuedAt: new Date("2026-12-05T14:30:00.000Z"),
    print: IMPRESSO,
  };
  const termo = m.buildExitDocumentPayload({ ...base, documentType: "DRIVER_TERM" } as never);
  const transporte = m.buildExitDocumentPayload({ ...base, documentType: "TRANSPORT_AUTHORIZATION" } as never);
  for (const [carga, nome] of [[termo, "Termo do Condutor"], [transporte, "Autorização de Transporte"]] as const) {
    assert.equal(carga.party, null, `${nome}: party nula`);
    const bruto = JSON.stringify(m.toExitDocumentDto(carga));
    for (const sentinela of ["1133221100", "11987654321", "Retrato Sintético", "Pessoa Sintética Alfa"]) {
      assert.ok(!bruto.includes(sentinela), `${nome} não traz ${sentinela}`);
    }
    assert.deepEqual(carga.print, IMPRESSO, `${nome}: o envelope do impresso passa intacto`);
  }
});

// T-U4 (parte pura) — a liberação FOR_REPAIR entra só no Termo da Oficina, com os campos reais.
test("T-U4 (função pura) — release FOR_REPAIR aparece no Termo da Oficina e fica null nos outros dois", async () => {
  const m = await carregar();
  const party = pessoa();
  const role = papel("REPAIR_SHOP_CONTACT", (party as { id: string }).id);
  const release = {
    release: {
      kind: "FOR_REPAIR",
      status: "IN_PROGRESS",
      releasedAt: new Date("2026-12-05T08:00:00.000Z"),
      repairDeadline: new Date("2026-12-20T08:00:00.000Z"),
    },
    checks: [],
  } as never;
  const base = {
    process: {
      id: randomUUID(),
      tenantId: (party as { tenantId: string }).tenantId,
      vehicleUnidentified: false,
      profileId: randomUUID(),
      status: "RELEASED_FOR_REPAIR",
      originAuthority: "Autoridade Sintética",
      enteredAt: new Date(),
      custodySeqHead: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never,
    party,
    role,
    personal: true,
    issuedAt: new Date("2026-12-05T14:30:00.000Z"),
    print: IMPRESSO,
  };
  const oficina = m.buildExitDocumentPayload({ ...base, documentType: "REPAIR_SHOP_TERM", release } as never);
  assert.equal(oficina.party, null, "B-LEG-M08-06b: a oficina fica em branco");
  assert.equal(oficina.release?.kind, "FOR_REPAIR");
  assert.equal(oficina.release?.releasedAt, "2026-12-05T08:00:00.000Z");
  assert.equal(oficina.release?.repairDeadline, "2026-12-20T08:00:00.000Z");
  const condutor = m.buildExitDocumentPayload({ ...base, documentType: "DRIVER_TERM", release } as never);
  assert.equal(condutor.release, null);
  assert.equal(condutor.party, null);
  // Dossiê STANDARD não é saída para reparo: nada se inventa.
  const standard = { release: { kind: "STANDARD", status: "IN_PROGRESS" }, checks: [] } as never;
  const semReparo = m.buildExitDocumentPayload({ ...base, documentType: "REPAIR_SHOP_TERM", release: standard } as never);
  assert.equal(semReparo.release, null);
  assert.equal(semReparo.party, null);
});

// T-U9 (parte pura) — o papel e o id do papel nascem e morrem juntos (CHECK do par).
test("toPrintRecord — party_role e party_role_id vêm juntos; sem pessoa (os três documentos da 06b) não há papel nem dado pessoal", async () => {
  const m = await carregar();
  const party = pessoa();
  const comPapel = m.toPrintRecord({
    tenantId: "t",
    processId: "p",
    documentType: "DRIVER_TERM",
    partyId: (party as { id: string }).id,
    role: papel("DRIVER", (party as { id: string }).id),
    withPersonalData: true,
    printedBy: "u",
  });
  assert.equal(comPapel.partyRole, "DRIVER");
  assert.equal(typeof comPapel.partyRoleId, "string");
  const semPapel = m.toPrintRecord({
    tenantId: "t",
    processId: "p",
    documentType: "TRANSPORT_AUTHORIZATION",
    partyId: (party as { id: string }).id,
    role: null,
    withPersonalData: false,
    printedBy: "u",
  });
  assert.equal(semPapel.partyRole, null);
  assert.equal(semPapel.partyRoleId, null);
  assert.equal(semPapel.withPersonalData, false);
  // Papel que não é o do documento (ex.: OWNER ativo) não vira papel do registro.
  const outroPapel = m.toPrintRecord({
    tenantId: "t",
    processId: "p",
    documentType: "DRIVER_TERM",
    partyId: (party as { id: string }).id,
    role: papel("OWNER", (party as { id: string }).id),
    withPersonalData: true,
    printedBy: "u",
  });
  assert.equal(outroPapel.partyRole, null);
  assert.equal(outroPapel.partyRoleId, null);
  // B-LEG-M08-06b (decisoes-dono.md:1197): os três documentos registram SEM pessoa — mesmo que o chamador
  // passe papel e dado pessoal, o registro sai sem papel, sem id do papel e com with_personal_data=false
  // (CHECK process_document_prints_party_required_chk).
  for (const documentType of ["TRANSPORT_AUTHORIZATION", "DRIVER_TERM", "REPAIR_SHOP_TERM"] as const) {
    const semPessoa = m.toPrintRecord({
      tenantId: "t",
      processId: "p",
      documentType,
      partyId: null,
      role: papel(documentType === "DRIVER_TERM" ? "DRIVER" : documentType === "REPAIR_SHOP_TERM" ? "REPAIR_SHOP_CONTACT" : "TRANSPORTER", randomUUID()),
      withPersonalData: true,
      printedBy: "u",
    });
    assert.equal(semPessoa.partyId, null, documentType);
    assert.equal(semPessoa.partyRole, null, documentType);
    assert.equal(semPessoa.partyRoleId, null, documentType);
    assert.equal(semPessoa.withPersonalData, false, documentType);
  }
});

// T-U17 + M21 — UMA fonte só para o vocabulário de papéis, por IDENTIDADE de referência.
test("T-U17 — o vocabulário de papéis do módulo de fusão é a MESMA referência do módulo de pessoas do processo", async () => {
  const [processParty, partyMerge] = await Promise.all([
    import("../../src/modules/parties/process-party.types.js"),
    import("../../src/modules/parties/merge/party-merge.types.js"),
  ]);
  assert.equal(
    partyMerge.PROCESS_PARTY_ROLES,
    processParty.PROCESS_PARTY_ROLES,
    "as duas exportações têm de ser o mesmo objeto (re-export, não cópia)",
  );
  // Igual ao CHECK process_party_roles_role_chk da migração 20261202010000 (conferido no T-D6 contra o banco).
  assert.deepEqual([...processParty.PROCESS_PARTY_ROLES], [
    "OWNER",
    "BUYER",
    "DRIVER",
    "ATTORNEY",
    "PAYER",
    "RECIPIENT",
    "REPAIR_SHOP_CONTACT",
    "TRANSPORTER",
    "AUCTION_WINNER",
  ]);
  // M19: tirar REPAIR_SHOP_CONTACT daqui deixa este teste e o T-U15 vermelhos.
  assert.deepEqual([...processParty.REGISTERABLE_PROCESS_PARTY_ROLES], [
    "OWNER",
    "BUYER",
    "DRIVER",
    "ATTORNEY",
    "PAYER",
    "REPAIR_SHOP_CONTACT",
    "TRANSPORTER",
  ]);
  for (const papel of ["RECIPIENT", "AUCTION_WINNER"]) {
    assert.ok(
      !(processParty.REGISTERABLE_PROCESS_PARTY_ROLES as readonly string[]).includes(papel),
      `${papel} nasce por caminho próprio e não pode ser registrável`,
    );
    assert.ok(
      (processParty.PROCESS_PARTY_ROLES as readonly string[]).includes(papel),
      `${papel} continua no vocabulário completo`,
    );
  }
  // Todo registrável está no vocabulário completo (o conjunto menor é subconjunto do maior).
  for (const papel of processParty.REGISTERABLE_PROCESS_PARTY_ROLES) {
    assert.ok((processParty.PROCESS_PARTY_ROLES as readonly string[]).includes(papel));
  }
});

// T-U16 (parte pura) — o DTO do registro não carrega dado pessoal nem tenantId.
test("T-U16 (função pura) — o DTO do registro de impressão não expõe tenantId, nome, documento nem contato", async () => {
  const m = await carregar();
  const party = pessoa();
  const registro = m.toPrintRecordDto({
    id: randomUUID(),
    tenantId: randomUUID(),
    processId: randomUUID(),
    documentType: "REPAIR_SHOP_TERM",
    partyId: (party as { id: string }).id,
    partyRole: "REPAIR_SHOP_CONTACT",
    partyRoleId: randomUUID(),
    withPersonalData: true,
    printedBy: randomUUID(),
    printedAt: new Date("2026-12-05T14:30:00.000Z"),
  });
  assert.deepEqual(Object.keys(registro).sort(), [
    "documentType",
    "documentTypeLabel",
    "id",
    "partyId",
    "partyRole",
    "partyRoleId",
    "partyRoleLabel",
    "printedAt",
    "printedBy",
    "processId",
    "withPersonalData",
  ]);
  const bruto = JSON.stringify(registro);
  assert.ok(!/tenant|token|"path"|bucket|storageKey|base64/i.test(bruto), bruto);
  assert.ok(!bruto.includes("Pessoa Sintética Alfa"));
  assert.ok(!bruto.includes("52998224725"));
  assert.equal(registro.documentTypeLabel, "Termo da Oficina");
  assert.equal(registro.partyRoleLabel, "Responsável pela oficina");
});
