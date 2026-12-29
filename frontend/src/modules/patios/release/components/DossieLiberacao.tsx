import { UserCheck } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";

import { CepField, useCepFill } from "../../../../components/patterns/CepField";
import { Alert, Badge, Button, Card, Checkbox, Input } from "../../../../components/ui";
import { useProcessPeople } from "../../processes/useProcessPeople";
import type { ProcessesApiContext } from "../../processes/processes.types";
import { changedFieldLabels, formatAuthorizationDay, isAutomaticallyManagedReleaseCheck } from "../release.adapter";
import type { CardSaveResult, InvoiceRecipientRole, RecipientContactInput, RecipientContactKey, RecipientInput, RecipientRelationship, ReleaseCheckDto, ReleaseConflict, ReleaseDto } from "../release.types";
import { DOCUMENT_TYPE_BY_REQUIREMENT, DocumentoExigido } from "./DocumentoExigido";
import { MudouNoServidor, shownVersion, type ServerChange } from "./TransporteLiberacao";

// Dossiê da liberação (release:process) — QUEM RETIRA (nome + documento + relação) + CHECKLIST de requisitos (I9,
// snapshot do perfil). §2.8: o documento é digitado no console autenticado e renderiza APENAS no comprovante art.
// 24 — o resumo aqui mostra só nome + relação. White-label: "proprietário / quem retira", NUNCA "polícia".
const summaryBox: CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: 8, background: "var(--tela-info-fundo)", border: "1px solid var(--tela-info-borda)", marginBottom: 12 };
const checkRow: CSSProperties = { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: "10px 0", borderTop: "1px solid var(--tela-neutro-fundo)" };

const INVOICE_LABELS: Readonly<Record<string, string>> = { OWNER: "Proprietário", ATTORNEY: "Procurador", DRIVER: "Condutor" };

// B-LEG-M01-06b — contato de quem retira. Telefone e rua são exigidos na conclusão; o resto do endereço é opcional.
const CONTACT_FIELDS: readonly { readonly key: RecipientContactKey; readonly label: string; readonly maxLength?: number; readonly type?: "tel" | "date"; readonly helper?: string }[] = [
  { key: "recipientPhone", label: "Telefone *", maxLength: 20, type: "tel" },
  { key: "recipientStreet", label: "Rua *", maxLength: 120 },
  { key: "recipientNumber", label: "Número", maxLength: 20 },
  { key: "recipientComplement", label: "Complemento", maxLength: 60 },
  { key: "recipientNeighborhood", label: "Bairro", maxLength: 80 },
  { key: "recipientCity", label: "Cidade", maxLength: 80 },
  { key: "recipientState", label: "UF", maxLength: 2 },
  { key: "recipientPostalCode", label: "CEP", maxLength: 9 },
  { key: "releaseDateInformed", label: "Data da liberação informada", type: "date", helper: "Hoje ou antes." },
];
const hasPersonalContact = (contact: RecipientContactInput): boolean => Object.keys(contact).some((key) => key !== "releaseDateInformed");
// Escolhas e contato sem a moldura do navegador; pessoa e nota lado a lado quando cabem.
const group: CSSProperties = { border: 0, margin: 0, padding: 0, minWidth: 0 };
const groupTitle: CSSProperties = { padding: 0, marginBottom: "var(--space-4)", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--text-secondary)" };
const choice: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 32, fontSize: "var(--text-sm)", cursor: "pointer" };
const choiceGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "var(--space-12)" };
const contactGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-10)", alignItems: "start" };

export function DossieLiberacao({
  processId,
  context,
  release,
  checks,
  canProcess,
  canReadPersonal = false,
  busy,
  savingCodes,
  automaticCodes,
  error,
  onReread,
  onRecipient,
  onCheck,
  canAttach = false,
  onAttached,
}: {
  readonly processId: string;
  readonly context: ProcessesApiContext;
  readonly release: ReleaseDto;
  readonly checks: readonly ReleaseCheckDto[];
  readonly canProcess: boolean;
  /** Sem isto o servidor manda telefone e endereço mascarados: os campos ficam vazios e só vai o que a pessoa digitar. */
  readonly canReadPersonal?: boolean;
  readonly busy: boolean;
  /** Requisitos em gravação (código). Ficam indisponíveis e mostram "Salvando…" até o servidor responder. */
  readonly savingCodes?: ReadonlySet<string>;
  /** Códigos que o backend confirmou como automáticos por 422; complementa o contrato puro durante a releitura. */
  readonly automaticCodes?: ReadonlySet<string>;
  readonly error: string | null;
  /** Relê a liberação para mostrar o que mudou, quando a leitura depois da recusa falhou. */
  readonly onReread?: () => Promise<ReleaseDto | null | undefined>;
  readonly onRecipient: (input: RecipientInput) => Promise<CardSaveResult>;
  readonly onCheck: (code: string, satisfied: boolean) => void;
  /** Pode anexar o documento exigido (`impound:create`); quem decide de verdade é o servidor. */
  readonly canAttach?: boolean;
  readonly onAttached?: () => Promise<unknown>;
}) {
  // Rascunhos: null = segue o que está gravado, e a atualização automática não apaga o que a pessoa digitou.
  const [draftParty, setDraftParty] = useState<string | null>(null);
  const [draftInvoice, setDraftInvoice] = useState<InvoiceRecipientRole | null>(null);
  const cepFill = useCepFill();
  const [typed, setTyped] = useState<RecipientContactInput>({});
  const [authorization, setAuthorization] = useState("");
  // A versão que estava na tela no primeiro toque. Fica presa enquanto houver rascunho: é ela que diz ao servidor o que esta
  // pessoa viu, mesmo que a atualização automática já tenha trazido dado novo.
  const [draftVersion, setDraftVersion] = useState<string | null>(null);
  // De quem é o contato digitado: a pessoa que estava gravada quando ele começou.
  const [contactOwner, setContactOwner] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ReleaseConflict | null>(null);
  const [rereading, setRereading] = useState(false);

  const savedPartyId = release.recipientPartyId ?? "";
  const selectedPartyId = draftParty ?? savedPartyId;
  const invoiceRecipient = draftInvoice ?? release.invoiceRecipientRole ?? "";
  const people = useProcessPeople(context, processId);
  const eligible = people.denied ? [] : people.items.filter((person) => !person.endedAt);
  const selected = eligible.find((person) => person.partyId === selectedPartyId);
  const invoiceRoles = (["OWNER", "ATTORNEY", "DRIVER"] as const).filter((role) => eligible.some((person) => person.role === role));

  const thirdParty = !selected || !invoiceRoles.includes(selected.role as InvoiceRecipientRole);
  const peopleReady = !people.loading && !people.denied && !people.error && !people.stale;

  const personChanged = selectedPartyId !== savedPartyId;
  const invoiceChanged = draftInvoice !== null;
  // A data informada não é dado pessoal: vem sempre em claro e não é da pessoa.
  const savedContact = (key: RecipientContactKey): string =>
    key === "releaseDateInformed" ? (release.releaseDateInformed ?? "") : canReadPersonal && !personChanged ? (release[key] ?? "") : "";
  const contactValue = (key: RecipientContactKey): string => typed[key] ?? savedContact(key);
  // Só o que a pessoa digitou. O servidor aceita envio parcial e mantém o resto como está gravado.
  const typedContact = Object.fromEntries(
    CONTACT_FIELDS.flatMap(({ key }) => {
      const value = typed[key]?.trim();
      return value ? [[key, value]] : [];
    }),
  ) as RecipientContactInput;
  const contactChanged = Object.keys(typedContact).length > 0;
  const contactOnFile = Boolean(release.recipientPhone && release.recipientStreet);

  const hasDraft = draftParty !== null || draftInvoice !== null || Object.keys(typed).length > 0 || authorization !== "";
  useEffect(() => {
    if (!hasDraft) setDraftVersion(null);
  }, [hasDraft, draftVersion]);

  function touch(): void {
    setDraftVersion((held) => held ?? release.version);
    setConflict(null);
  }
  function dropDrafts(): void {
    setDraftParty(null);
    setDraftInvoice(null);
    setTyped({});
    setAuthorization("");
    setDraftVersion(null);
    setContactOwner(null);
    setConflict(null);
  }

  // Escolher outra pessoa limpa o contato: o servidor dá preferência ao que vem no envio, e o telefone da pessoa
  // anterior seria gravado como sendo da nova.
  function choosePerson(partyId: string): void {
    if (partyId === selectedPartyId) return;
    touch();
    setDraftParty(partyId === savedPartyId ? null : partyId);
    setAuthorization("");
    setContactOwner(null);
    setTyped((current) => (current.releaseDateInformed ? { releaseDateInformed: current.releaseDateInformed } : {}));
  }
  function chooseInvoice(role: InvoiceRecipientRole): void {
    touch();
    setDraftInvoice(role === release.invoiceRecipientRole ? null : role);
  }
  function typeContact(key: RecipientContactKey, value: string): void {
    touch();
    if (key !== "releaseDateInformed") setContactOwner((held) => held ?? savedPartyId);
    // Voltou ao que está na tela: não há o que mandar.
    if (value === savedContact(key)) return forgetContact(key);
    setTyped((current) => ({ ...current, [key]: value }));
  }
  /** O CEP preenche rua, bairro, cidade e UF de uma vez, como se tivessem sido digitados. */
  function fillByCep(address: { readonly logradouro: string; readonly bairro: string; readonly cidade: string; readonly uf: string }): void {
    const found: RecipientContactInput = {
      ...(address.logradouro ? { recipientStreet: cepFill("recipientStreet", contactValue("recipientStreet"), address.logradouro) } : {}),
      ...(address.bairro ? { recipientNeighborhood: cepFill("recipientNeighborhood", contactValue("recipientNeighborhood"), address.bairro) } : {}),
      ...(address.cidade ? { recipientCity: cepFill("recipientCity", contactValue("recipientCity"), address.cidade) } : {}),
      ...(address.uf ? { recipientState: cepFill("recipientState", contactValue("recipientState"), address.uf) } : {}),
    };
    touch();
    setContactOwner((held) => held ?? savedPartyId);
    setTyped((current) => ({ ...current, ...found }));
  }
  function forgetContact(key: RecipientContactKey): void {
    const rest = Object.fromEntries(Object.entries(typed).filter(([other]) => other !== key)) as RecipientContactInput;
    if (!hasPersonalContact(rest)) setContactOwner(null);
    setTyped(rest);
  }

  const personComplete = peopleReady && Boolean(selected && invoiceRecipient && (!thirdParty || authorization.trim().length > 0));

  /** O que vai para o servidor; `null` = nada a gravar. Pessoa que já é a gravada não vai junto: reenviá-la trocaria o contato pelo do cadastro. */
  function buildInput(savedParty: string): RecipientInput | null {
    const changes: RecipientInput = { ...typedContact, invoiceRecipient: draftInvoice ?? undefined };
    if (release.recipientName && (draftParty === null || draftParty === savedParty)) return contactChanged || (invoiceChanged && peopleReady) ? changes : null;
    if (!personComplete || !selected) return null;
    return {
      ...changes,
      recipientRelationship: thirdParty ? "THIRD_PARTY" : (selected.role as RecipientRelationship),
      recipientPartyId: selected.partyId,
      recipientAuthorization: thirdParty ? authorization : undefined,
    };
  }
  const canSubmitRecipient = !busy && buildInput(savedPartyId) !== null;

  async function submitRecipient(accepted?: string): Promise<void> {
    const input = buildInput(accepted ? (conflict?.current?.recipientPartyId ?? "") : savedPartyId);
    if (busy || !input) return;
    const { saved, conflict: refused } = await onRecipient({ ...input, expectedVersion: accepted ?? draftVersion ?? release.version });
    if (saved) dropDrafts();
    else setConflict(refused ?? null);
  }

  async function retryRead(refused: ReleaseConflict): Promise<void> {
    setRereading(true);
    const current = await onReread?.();
    setRereading(false);
    if (current) setConflict({ ...refused, current });
  }

  /** O que mudou, com o valor de agora e o que esta pessoa informou. Dado pessoal só em claro para quem pode ver. */
  function changesIn(current: ReleaseDto, changedFields: readonly string[]): ServerChange[] {
    const personName = eligible.find((person) => person.partyId === draftParty)?.snapshot.displayName;
    return changedFieldLabels(changedFields).flatMap((label): ServerChange[] => {
      if (label === "Quem retira") {
        const now = [current.recipientName, current.recipientRelationshipLabel].filter(Boolean).join(" · ");
        return [{ key: "party", label, now: canReadPersonal ? now : null, mine: contactOfAnother(current) ? "contato da pessoa anterior" : canReadPersonal ? personName : personName ? "outra pessoa" : undefined }];
      }
      if (label === "Quem recebe a nota") {
        return [{ key: "invoice", label, now: INVOICE_LABELS[current.invoiceRecipientRole ?? ""] ?? "", mine: draftInvoice ? INVOICE_LABELS[draftInvoice] : undefined }];
      }
      const field = CONTACT_FIELDS.find((item) => item.label.replace(" *", "") === label);
      if (!field) return [];
      const mine = typedContact[field.key];
      if (field.key === "releaseDateInformed") {
        return [{ key: field.key, label, now: current.releaseDateInformed ? formatAuthorizationDay(current.releaseDateInformed) : "", mine: mine ? formatAuthorizationDay(mine) : undefined }];
      }
      const now = current[field.key] ?? "";
      // Trocar a pessoa grava o contato inteiro: o que ficou em branco dos dois lados só encheria a janela.
      return canReadPersonal && !now && !mine ? [] : [{ key: field.key, label, now: canReadPersonal ? now : null, mine }];
    });
  }

  /** O contato digitado era de quem estava gravado antes, e a liberação agora é de outra pessoa. */
  function contactOfAnother(current: ReleaseDto): boolean {
    return draftParty === null && hasPersonalContact(typedContact) && contactOwner !== (current.recipientPartyId ?? "");
  }

  const conflictNow = conflict?.current ?? null;
  const personMoved = conflictNow !== null && contactOfAnother(conflictNow);
  const canOverwrite = conflictNow !== null && !personMoved && buildInput(conflictNow.recipientPartyId ?? "") !== null;

  return (
    <Card title="Quem retira e quem recebe a nota">
      {error ? (
        <div role="alert">
          <Alert title="Não foi possível salvar o dossiê" tone="danger">
            {error}
          </Alert>
        </div>
      ) : null}

      {release.recipientName ? (
        <div style={summaryBox}>
          <UserCheck size={18} aria-hidden color="var(--tela-info)" />
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <strong style={{ fontSize: 14, color: "var(--text-strong)" }}>{release.recipientName}</strong>
            <span style={{ fontSize: 12, color: "var(--tela-texto-2)" }}>{release.recipientRelationshipLabel ?? "Quem retira"}</span>
          </div>
        </div>
      ) : (
        <p style={{ fontSize: 13, color: "var(--tela-texto-2)", margin: "0 0 12px" }}>Identifique a pessoa que retira o veículo (art. 24).</p>
      )}

      {canProcess ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 8 }}>
          <div style={choiceGrid}>
          <fieldset style={group}>
            <legend style={groupTitle}>Escolha a pessoa que retira</legend>
            {people.loading ? <p>Carregando pessoas…</p> : null}
            {people.denied ? <p>Acesso não permitido às pessoas deste processo.</p> : null}
            {people.error ? <p role="alert">{people.error} <Button type="button" variant="secondary" onClick={() => void people.reload()}>Tentar novamente</Button></p> : null}
            {people.stale ? <Alert title="Dados desatualizados" tone="warning">Atualize as pessoas antes de salvar a retirada. <Button type="button" variant="secondary" onClick={() => void people.reload()}>Tentar novamente</Button></Alert> : null}
            {eligible.map((person) => <label key={person.id} style={choice}><input type="radio" name="recipient-party" checked={selectedPartyId === person.partyId} onChange={() => choosePerson(person.partyId)} /> {person.roleLabel} · {person.snapshot.displayName}</label>)}
            {eligible.length === 0 ? <p>Registre a pessoa no cartão Pessoas do processo antes de indicar quem retira.</p> : null}
          </fieldset>
          <fieldset style={group}>
            <legend style={groupTitle}>Quem recebe a nota</legend>
            {invoiceRoles.map((role) => <label key={role} style={choice}><input type="radio" name="invoice-recipient" checked={invoiceRecipient === role} onChange={() => chooseInvoice(role)} /> {role === "OWNER" ? "Proprietário" : role === "ATTORNEY" ? "Procurador" : "Condutor"}</label>)}
            {invoiceRoles.length === 0 ? <p>Nenhuma pessoa ativa apta a receber a nota.</p> : null}
          </fieldset>
          </div>
          {selected && thirdParty ? <label className="ui-field" htmlFor="release-recipient-authorization"><span>Autorização do terceiro *</span><input id="release-recipient-authorization" className="ui-input" value={authorization} onChange={(event) => { touch(); setAuthorization(event.target.value); }} /></label> : null}
          {selected?.role === "ATTORNEY" ? <p>Procurador: confira a referência da procuração no cadastro da pessoa antes de salvar.</p> : null}
          <fieldset style={group}>
            <legend style={groupTitle}>Contato de quem retira</legend>
            {personChanged ? <p>Em branco, valem o telefone e o endereço do cadastro desta pessoa.</p> : null}
            {!personChanged && !canReadPersonal && contactOnFile ? <p>Telefone e rua já informados. Você não vê os dados gravados: preencha só o que for mudar.</p> : null}
            <div style={contactGrid}>
              {CONTACT_FIELDS.map(({ key, ...field }) => key === "recipientPostalCode" ? (
                // A chave por pessoa descarta a resposta de um CEP digitado para a pessoa anterior.
                <CepField
                  key={`${key}-${selectedPartyId}`}
                  id={`release-contact-${key}`}
                  {...field}
                  context={context}
                  value={contactValue(key)}
                  disabled={busy}
                  focusId="release-contact-recipientNumber"
                  onBlur={() => (typed[key] !== undefined && !typed[key]?.trim() ? forgetContact(key) : undefined)}
                  onValueChange={(next) => typeContact(key, next)}
                  onFound={fillByCep}
                />
              ) : (
                <Input
                  key={key}
                  id={`release-contact-${key}`}
                  {...field}
                  label={release.kind === "FOR_REPAIR" ? field.label.replace(" *", "") : field.label}
                  value={contactValue(key)}
                  disabled={busy}
                  autoComplete="off"
                  // Campo esvaziado não apaga o que está gravado: ao sair dele, volta a mostrar o que vale.
                  onBlur={() => (typed[key] !== undefined && !typed[key]?.trim() ? forgetContact(key) : undefined)}
                  onChange={(event) => typeContact(key, key === "recipientState" ? event.target.value.toUpperCase() : event.target.value)}
                />
              ))}
            </div>
          </fieldset>
          {selected ? <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>Quem retira: {selected.snapshot.displayName} · {selected.snapshot.document ?? "documento não informado"}</p> : null}
          {conflict ? (
            <MudouNoServidor
              items={conflictNow ? changesIn(conflictNow, conflict.changedFields) : null}
              note={
                personMoved
                  ? "Nada foi gravado agora. O contato que você digitou era da pessoa anterior e não serve para esta."
                  : draftParty !== null
                    ? "Nada foi gravado agora. Se gravar o que você informou, a pessoa e o contato passam a ser os que você escolheu, e o resto fica como está."
                    : undefined
              }
              busy={busy || rereading}
              onKeepSaved={dropDrafts}
              onOverwrite={canOverwrite ? () => void submitRecipient(shownVersion(conflict)) : undefined}
              onRetry={() => void retryRead(conflict)}
              onClose={() => setConflict(null)}
            />
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button
              type="button"
              onClick={() => void submitRecipient()}
              disabled={!canSubmitRecipient}
              aria-label="Salvar quem retira"
            >
              {busy ? "Salvando…" : "Salvar quem retira"}
            </Button>
          </div>
        </div>
      ) : release.releaseDateInformed ? (
        <p style={{ fontSize: 13, margin: "0 0 12px" }}>Data da liberação informada: {formatAuthorizationDay(release.releaseDateInformed)}.</p>
      ) : null}

      <div style={{ marginTop: 6 }} data-liberacao-secao="requisitos">
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <strong style={{ fontSize: 13, color: "var(--text-strong)" }}>Checklist de requisitos</strong>
        </div>
        {checks.length === 0 ? (
          <p style={{ fontSize: 12, color: "var(--tela-texto-3)", margin: 0 }}>Nenhum requisito exigido pelo perfil normativo deste processo.</p>
        ) : (
          <div role="list">
            {checks.map((check) => {
              const saving = savingCodes?.has(check.code) ?? false;
              const automatic = isAutomaticallyManagedReleaseCheck(check, automaticCodes);
              const documentType = Object.hasOwn(DOCUMENT_TYPE_BY_REQUIREMENT, check.code) ? DOCUMENT_TYPE_BY_REQUIREMENT[check.code] : undefined;
              const yardExit = check.code === "YARD_EXIT_INSPECTION";
              return (
              <div key={check.id} style={checkRow} role="listitem" aria-busy={saving || undefined}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-8)", fontSize: 14, color: "var(--text-strong)" }}>
                    {check.label}
                    {check.required ? <Badge tone="warning">Obrigatório</Badge> : null}
                    {automatic ? <Badge tone="info">Automático</Badge> : null}
                  </span>
                  {saving ? (
                    <small style={{ fontSize: 11, color: "var(--tela-info)" }} role="status">
                      Salvando…
                    </small>
                  ) : check.satisfied ? (
                    <small style={{ fontSize: 11, color: "var(--tela-ok-medio)" }}>Atendido</small>
                  ) : (
                    <small style={{ fontSize: 11, color: "var(--tela-aviso)" }}>Pendente</small>
                  )}
                  {automatic ? (
                    <small style={{ fontSize: 11, color: "var(--tela-texto-2)" }}>
                      {yardExit
                        ? check.satisfied ? "Atualizado automaticamente pela vistoria de saída." : "Depende da vistoria de saída."
                        : <>Atualizado automaticamente pelos documentos da custódia. {check.note ?? (check.satisfied ? (documentType ? null : "Documento válido anexado.") : "Documento exigido ainda não anexado.")}</>}
                    </small>
                  ) : null}
                  {documentType ? (
                    <DocumentoExigido
                      processId={processId}
                      context={context}
                      documentType={documentType}
                      requirementLabel={check.label}
                      satisfied={check.satisfied}
                      canAttach={canAttach}
                      disabled={busy}
                      onAttached={onAttached}
                    />
                  ) : null}
                </div>
                {canProcess && !automatic ? (
                  <Checkbox
                    label="Atendido"
                    checked={check.satisfied}
                    disabled={busy || saving}
                    // Pede o OPOSTO do estado gravado (o que a tela mostra vem do servidor), nunca o do navegador.
                    onChange={() => onCheck(check.code, !check.satisfied)}
                  />
                ) : null}
              </div>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}

export default DossieLiberacao;
