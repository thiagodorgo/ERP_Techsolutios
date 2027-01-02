// Ω5P PR-11 — Liberação I5 (console do operador). Consome o módulo backend `release` (PR-10a #291 / PR-10b #292)
// via /impound-processes/:id/release/* e a quitação `charging:settle` (PR-10a) via /charges/settle. A UI NÃO
// reimplementa a regra: o gate I5, o freeze T_stop, a hash-chain e a reconciliação vivem no backend — a UI molda,
// exibe o gate como ESPELHO (hint) e delega ao 403/409. Neutralidade white-label: "autoridade solicitante / órgão /
// proprietário / quem retira / comprovante de liberação / pátio", NUNCA "polícia" nem termo técnico ("tenant").
// §2.8/allowlist: tenant_id NUNCA é renderizado; recipientDocument/authorityReference são domínio do console
// AUTENTICADO (renderizam apenas no comprovante art. 24), JAMAIS em log/telemetria; dinheiro é sempre string
// canônica "0.00" (Decimal), formatada em BRL na exibição.

// Enums em inglês (código/claims); rótulo PT-BR vem do backend em *Label (a UI reusa, não recria).
export type ReleaseKind = "STANDARD" | "FOR_REPAIR";

// IN_PROGRESS = dossiê aberto (freeze T_stop feito). AUTHORIZED = ato da autoridade registrado. COMPLETED =
// consumada (RELEASED, sink I9). RETURNED = retorno do reparo.
export type ReleaseStatus = "IN_PROGRESS" | "AUTHORIZED" | "COMPLETED" | "RETURNED";

export type RecipientRelationship = "OWNER" | "ATTORNEY" | "DRIVER" | "THIRD_PARTY";
export type InvoiceRecipientRole = "OWNER" | "ATTORNEY" | "DRIVER";

// B-LEG-M01-06b — como o veículo sai. null = liberação aberta antes desta regra: a forma não foi informada.
export type TransportMode = "CONVENIADO" | "THIRD_PARTY";
export type CarrierDenial = "not_registered" | "authorization_missing" | "authorization_expired";

// GET …/release/carrier-check → { data }. A situação do reboque é sempre a que o servidor respondeu.
export type CarrierCheckDto = {
  readonly registered: boolean;
  readonly authorized: boolean;
  readonly authorizedUntil: string | null;
  readonly reason: CarrierDenial | null;
};

// Situação do reboque na tela. Só "authorized" libera; "unverified" é consulta que falhou e nunca conta como autorizado.
export type CarrierState = "none" | "checking" | "authorized" | "unverified" | CarrierDenial;

// `expectedVersion`: a versão que a pessoa viu, devolvida como veio. O servidor compara e recusa a que ficou velha.
export type TransportInput = { readonly transportMode: TransportMode; readonly carrierPlate?: string; readonly expectedVersion?: string };

export type RecipientContactKey =
  | "recipientPhone"
  | "recipientPostalCode"
  | "recipientStreet"
  | "recipientNumber"
  | "recipientComplement"
  | "recipientNeighborhood"
  | "recipientCity"
  | "recipientState"
  | "releaseDateInformed";
export type RecipientContactInput = { readonly [K in RecipientContactKey]?: string };

// ReleaseDto — espelha src/modules/release/release.dto.ts toImpoundReleaseDto (NÃO inventar campo). Datas ISO
// string | null; settledTotal string canônica | null; repairOverdue é o boolean do SERVIDOR (art. 23 §1º).
export type ReleaseDto = {
  readonly id: string;
  /** Versão do que a pessoa digita nesta liberação. Texto opaco: a tela guarda e devolve, nunca interpreta. */
  readonly version: string;
  readonly processId: string;
  readonly kind: ReleaseKind;
  readonly kindLabel: string;
  readonly status: ReleaseStatus;
  readonly statusLabel: string;
  readonly authorityApprovedBy: string | null;
  readonly authorityApprovedAt: string | null;
  readonly authorityReference: string | null; // §2.8 — renderiza SÓ no comprovante art. 24 (console autenticado)
  readonly authorityNote: string | null;
  readonly approvedWithoutDocument?: boolean;
  readonly approvedBySamePerson?: boolean;
  /** O que falta para autorizar; só vem para quem autoriza neste pátio. */
  readonly approval?: ReleaseApproval | null;
  /** Só quando a autorização de pé foi dada por dentro; a do portal da autoridade vem vazia. */
  readonly approvalUndo?: { readonly allowed: boolean } | null;
  readonly recipientName: string | null;
  readonly recipientDocument: string | null; // §2.8 — renderiza SÓ no comprovante art. 24 (console autenticado)
  readonly recipientRelationship: RecipientRelationship | null;
  readonly recipientRelationshipLabel: string | null;
  readonly recipientPartyId: string | null;
  readonly invoiceRecipientRole: InvoiceRecipientRole | null;
  readonly invoiceRecipientRoleLabel: string | null;
  // B-LEG-M01-06b — transporte e contato de quem retira. Sem permissão de dado pessoal o servidor manda telefone e rua
  // mascarados: a tela só usa a presença deles, nunca os repete em campo editável.
  readonly transportMode: TransportMode | null;
  readonly transportModeLabel: string | null;
  readonly carrierPlate: string | null;
  readonly releaseDateInformed: string | null;
  readonly recipientPhone: string | null;
  readonly recipientPostalCode: string | null;
  readonly recipientStreet: string | null;
  readonly recipientNumber: string | null;
  readonly recipientComplement: string | null;
  readonly recipientNeighborhood: string | null;
  readonly recipientCity: string | null;
  readonly recipientState: string | null;
  readonly releasedAt: string | null;
  readonly legacyPaidInFull?: boolean;
  readonly repairDeadline: string | null;
  readonly repairOverdue: boolean; // servidor: now > repair_deadline (art. 23 §1º) — NÃO muda o estado
  readonly settledTotal: string | null;
  readonly createdBy: string | null;
  readonly updatedBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

// CheckDto — espelha toReleaseRequirementCheckDto. Snapshot dos requisitos do perfil (I9), congelados no start.
export type ReleaseCheckDto = {
  readonly id: string;
  readonly releaseId: string;
  readonly code: string;
  readonly label: string;
  readonly required: boolean;
  readonly satisfied: boolean;
  readonly note: string | null;
  readonly attachmentId: string | null; // ref. interna — NÃO renderizar cru
  readonly checkedBy: string | null;
  readonly checkedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

// GET /impound-processes/:id/release → { data: ReleaseDto, checks: CheckDto[] } (start/consume/for-repair idem).
export type ReleaseView = {
  readonly data: ReleaseDto;
  readonly checks: ReleaseCheckDto[];
};

// POST /impound-processes/:id/charges/settle → { data: SettleResult } (charging:settle). §allowlist: só agregados/refs.
export type SettleResult = {
  /** O livro INTEIRO do processo, com o que já tinha sido pago antes. Nunca é o valor deste ato. */
  readonly settledTotal: string;
  /** Linhas carimbadas, inclusive a diária estornada, que ninguém pagou. Nunca é "cobranças quitadas". */
  readonly settledCount: number;
  readonly estornoCount: number;
  readonly chargeIds: string[];
  // B-LEG-M04-10 — o recebimento (título a receber) que a quitação criou, de `data.settlement.titleId`. `null` na
  // conciliação (devido zero, `settlement: null`) e na resposta antiga: aí não há recebimento a abrir.
  readonly titleId: string | null;
  /** O número do ato (`data.settlement.id`), o que a leitura do recibo pede. `null` sem dinheiro ou em resposta antiga. */
  readonly settlementId: string | null;
  /** A conta e o dia do lançamento (`accountId` e `paidAt`, no fuso do negócio), para abrir o extrato. `null` sem dinheiro. */
  readonly accountId: string | null;
  readonly paidOn: string | null;
  readonly entryId?: string | null;
  /** O que entrou NESTE ato (`data.settlement.amount`). `null` no acerto de valor zero: nada foi recebido. */
  readonly amount: string | null;
  /** O servidor reconheceu o envio repetido e devolveu o registro que já existia. */
  readonly replayed: boolean;
};

/** O ato registrado como a tela o mostra: `chargeCount` são as cobranças pagas neste ato, as da prévia que ele confirmou. */
export type RegisteredSettlement = SettleResult & { readonly chargeCount: number };

export type SettlementPaymentMethod = "pix" | "card" | "counter_received" | "transfer" | "boleto" | "cash";
export type SettlementAccountProblem = "yard_account_missing" | "yard_account_inactive" | "account_currency_mismatch";

// GET /impound-processes/:id/charges/settlement-preview: o que o ato aceita AGORA. Toda conta é do servidor.
export type SettlementPreview = {
  readonly kind: "payment" | "reconciliation" | "nothing_due";
  readonly amount: string;
  readonly currency: string;
  readonly chargeCount: number;
  readonly reversedDailyCount: number;
  readonly account: { readonly id: string; readonly name: string } | null;
  readonly accountProblem: SettlementAccountProblem | null;
  readonly today: string;
  readonly earliestPaidOn: string;
  readonly cashSessionOpen: boolean | null;
  readonly dailyPending: { readonly code: string; readonly message: string } | null;
};

export type SettlementForm = {
  readonly clientActionId: string;
  readonly paymentMethod: SettlementPaymentMethod | null;
  readonly occurredAt: string;
  readonly note: string;
};

// Entrada do "quem retira" (release:process) — nome + documento + relação. Documento é §2.8 (só comprovante).
export type RecipientInput = RecipientContactInput & {
  readonly recipientName?: string;
  readonly recipientDocument?: string;
  readonly recipientRelationship?: RecipientRelationship;
  readonly recipientPartyId?: string;
  readonly invoiceRecipient?: InvoiceRecipientRole;
  readonly recipientAuthorization?: string;
  readonly expectedVersion?: string;
};

/** A liberação mudou depois de lida. `current` é o que está gravado agora; `null` = não deu para ler. */
export type ReleaseConflict = {
  readonly currentVersion: string;
  readonly changedFields: readonly string[];
  readonly current: ReleaseDto | null;
};
export type CardSaveResult = { readonly saved: boolean; readonly conflict?: ReleaseConflict };

// Entrada do ato da autoridade (release:approve) — idempotente. Referência/nota são opcionais (§2.8: só comprovante).
export type ApproveInput = {
  readonly documentId?: string;
  readonly authorityReference?: string;
  readonly authorityNote?: string;
  readonly samePersonReason?: string;
};

export type ReleaseDocumentType = "oficio" | "mandado";
// Tipo, data e quem anexou. O servidor não manda o nome do arquivo, que pode trazer dado pessoal.
export type ReleaseApprovalDocument = {
  readonly id: string;
  readonly uploadedAt: string;
  readonly uploadedByName: string | null;
};
export type ReleaseApproval = {
  readonly documentType: ReleaseDocumentType;
  readonly documents: readonly ReleaseApprovalDocument[];
  readonly checkedLegacy: boolean;
  readonly samePersonReason: string | null;
};

// B-LEG-M09-05 — revogação do ato da autoridade (release:revert + impound:transition). Motivo e referência do ato são
// OBRIGATÓRIOS (espelho de parseRevertReason/parseRevertReference do backend: 500 e 120 caracteres).
export type RevertInput = {
  readonly reason: string;
  readonly reference: string;
  // B-LEG-M01-05 (05c, D6) — idempotência do servidor: UUID criado uma vez por cartão e repetido em todo reenvio.
  readonly clientActionId: string;
};

// B-AUTORIZACAO-INTERNA-DESFAZER — `approvedAt` é a hora da autorização que a pessoa está vendo: se outra tomou o lugar
// dela, o servidor recusa. `clientActionId` nasce uma vez por janela aberta e se repete em todo reenvio.
export type UndoApprovalInput = {
  readonly reason: string;
  readonly approvedAt: string;
  readonly clientActionId: string;
};

// Entrada da saída para reparo (impound:transition) — deadline ≤60d (art. 23 §1º) + quem transporta (recipient).
export type ForRepairInput = RecipientInput & {
  readonly repairDeadline?: string; // ISO — validado no backend (400 ausente/malformado, 422 >60d)
};

// As pré-condições do gate I5 (ESPELHO client-side de guardReleaseGate — a UI é hint, o backend enforça).
export type ReleaseGateKey =
  | "renajud_active"
  | "no_charges_posted"
  | "reconciliation_pending"
  | "debts_unsettled"
  | "requirement_unmet"
  | "authority_missing"
  | "recipient_missing"
  | "recipient_contact_missing"
  | "carrier_not_authorized"
  | "transport_mode_missing"
  | "legacy_billed_period";

// Seções do painel para onde os cartões e as linhas levam.
export type ReleaseSection = "pre-condicoes" | "quem-retira" | "requisitos" | "transporte" | "quitacao" | "autoridade" | "conferencia" | "restricoes";

export type ReleaseGatePrecondition = {
  readonly key: ReleaseGateKey;
  readonly section: ReleaseSection;
  readonly label: string;
  readonly detail: string;
  readonly satisfied: boolean;
  /** O perfil não vê os valores: não dá para dizer se está atendida nem se está pendente. */
  readonly hidden?: boolean;
  /** Aparece como pendência, mas não trava a conclusão (o servidor também não trava). */
  readonly advisory?: boolean;
};

export type ReleaseApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// B-LEG-IMPRESSOS-F2b — GET /impound-processes/:id/release/term (F2a): o termo de liberação no molde do sistema velho.
// Espelha `toReleaseTermDto` (src/modules/release/release.dto.ts) — allowlist fechada, sem id de anexo, caminho,
// chave de armazenamento nem tenant_id. Os dados pessoais (documento do proprietário, telefone de quem retira) já vêm
// mascarados do servidor quando o perfil não tem permissão; a UI nunca desmascara.
export type ReleaseTermIssuer = { readonly legalName: string; readonly document: string; readonly configured: boolean };
export type ReleaseTermLetterhead = {
  readonly source: "BRANCH" | "YARD";
  readonly branchId: string | null;
  readonly hasLogo: boolean;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
};
export type ReleaseTermVehicle = {
  readonly enteredDate: string;
  readonly enteredTime: string;
  readonly origin: string;
  readonly removalDocumentNumber: string;
  readonly typeName: string;
  readonly plate: string;
  readonly brand: string;
  readonly model: string;
  readonly color: string;
  readonly chassis: string;
  readonly renavam: string;
  readonly ownerName: string;
  readonly ownerDocument: string;
};
export type ReleaseTermRecipient = {
  readonly name: string;
  readonly document: string;
  readonly documentKind: "CPF_CNPJ" | "FOREIGN";
  readonly phone: string;
};
// Opcional para respostas antigas; o servidor atual sempre informa o fuso do pátio.
export type ReleaseTermYard = { readonly addressLine: string; readonly neighborhood: string; readonly cityState: string; readonly city: string; readonly timeZone?: string };
/** receivedTotal = string canônica "0.00"; null quando o perfil não pode ver valores. */
export type ReleaseTermAmount = { readonly receivedTotal: string | null; readonly paidAt: string | null; readonly releasedAt: string | null };

export type TermChargeItem = {
  readonly name: string;
  readonly billingModeLabel: string;
  readonly quantity: string;
  readonly maxQuantity: string | null;
  readonly unitAmount: string | null;
  readonly total: string | null;
  readonly periodText: string | null;
};

export type TermCharges = {
  readonly items: readonly TermChargeItem[];
  readonly showMaxQuantity: boolean;
  readonly showPeriod: boolean;
  readonly total: string | null;
  readonly currency: string | null;
  readonly observation: string;
};

export type ReleaseTerm = {
  readonly kind: ReleaseKind;
  /** "DEFAULT" | "PRF" no contrato; valor desconhecido é preservado e a folha cai no título comum. */
  readonly titleVariant: string;
  readonly issuer: ReleaseTermIssuer;
  readonly letterhead: ReleaseTermLetterhead;
  readonly vehicle: ReleaseTermVehicle;
  readonly recipient: ReleaseTermRecipient;
  readonly yard: ReleaseTermYard;
  readonly amount: ReleaseTermAmount;
  /** Itens cobrados já projetados pelo servidor; null é aceito defensivamente para respostas antigas/retidas. */
  readonly charges: TermCharges | null;
  readonly personalDataMasked: boolean;
};

// ── B-LEG-M03-04c — recibo de quitação ────────────────────────────────────────────────────────────────────────────────

// GET /impound-processes/:id/settlement-receipts → { data: [...] } (toSettlementReceiptListItemDto), do mais novo para o
// mais antigo. `reversedAt` nulo = o recibo vale.
export type SettlementReceiptListItem = {
  readonly id: string;
  readonly paidAt: string;
  readonly amount: string;
  readonly currency: string;
  readonly paymentMethod: string;
  readonly reversedAt: string | null;
};

export type SettlementReceiptLetterhead = {
  readonly logoAvailable: boolean;
  readonly legalName: string | null;
  readonly street: string | null;
  readonly number: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly cnpj: string | null;
};

export type SettlementReceiptLine = {
  readonly key: string;
  readonly kind?: string;
  readonly kindLabel: string;
  readonly description: string | null;
  readonly refDate: string | null;
  readonly quantity: string | null;
  readonly quantityCap: string | null;
  readonly unitAmount: string | null;
  readonly amount: string;
};

// GET /impound-processes/:id/settlement-receipt/:id: o retrato gravado no ato. O recibo anterior à versão 2 não tem timbre,
// entrada nem veículo: esses campos vêm nulos e saem em branco, nunca buscados em outra leitura.
export type SettlementReceipt = {
  readonly id: string;
  readonly dailyGroupingVersion?: 1;
  /** O que entrou NESTE ato. */
  readonly paidAmount: string;
  /** O que o veículo inteiro já tinha pago depois do ato. Nunca é o valor do recibo. */
  readonly settledTotal: string | null;
  readonly currency: string;
  readonly paidAt: string;
  readonly paymentMethod: string;
  readonly issuedAt: string | null;
  readonly payerName: string;
  readonly ownerName?: string;
  readonly payerDocumentType: string | null;
  readonly payerDocument: string | null;
  readonly note: string | null;
  readonly letterhead: SettlementReceiptLetterhead | null;
  readonly entry: { readonly date: string | null; readonly time: string | null; readonly timezone: string | null };
  readonly entryNotice: string | null;
  readonly origin: string | null;
  readonly removalDocumentNumber: string | null;
  readonly vehicle: {
    readonly type: string | null;
    readonly plate: string | null;
    readonly brand: string | null;
    readonly model: string | null;
    readonly color: string | null;
    readonly chassis: string | null;
    readonly renavam: string | null;
  };
  readonly billingPeriod: { readonly start: string | null; readonly end: string | null };
  readonly lines: readonly SettlementReceiptLine[];
  readonly reversedAt: string | null;
  /** Pago pela internet: a rota do estorno do balcão recusa; quem devolve é a cobrança on-line. */
  readonly paidOnline: boolean;
};

// POST …/settlement-receipt/:id/reverse → { data } (toSettlementReversalDto). A tela só precisa saber que valeu e quando.
export type SettlementReversal = { readonly settlementId: string; readonly reversedAt: string };

/**
 * Onde o veículo está para o estorno: no pátio (pode); saiu pela liberação (pode, dizendo onde ele está); saiu de outro
 * jeito, ou situação em que o balcão não estorna (não pode).
 */
export type SettlementReversalPlace = "in_yard" | "released" | "left" | "blocked";

/** Depois da saída: ainda no pátio (a saída também foi engano) ou já foi embora. São os valores que a rota aceita. */
export type ReversalVehicleLocation = "IN_YARD" | "OUTSIDE";
export type SettlementReversalBody = {
  readonly client_action_id: string;
  readonly reason: string;
  readonly vehicle_location?: ReversalVehicleLocation;
  /** Só com `IN_YARD`: a rota recusa a vaga nas outras escolhas. */
  readonly spot_id?: string;
};
