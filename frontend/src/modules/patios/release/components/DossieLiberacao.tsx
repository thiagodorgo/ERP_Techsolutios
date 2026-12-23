import { UserCheck } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";

import { Alert, Badge, Button, Card, Checkbox, Input } from "../../../../components/ui";
import { useProcessPeople } from "../../processes/useProcessPeople";
import type { ProcessesApiContext } from "../../processes/processes.types";
import { formatAuthorizationDay, isAutomaticallyManagedReleaseCheck } from "../release.adapter";
import type { InvoiceRecipientRole, RecipientContactInput, RecipientContactKey, RecipientInput, RecipientRelationship, ReleaseCheckDto, ReleaseDto } from "../release.types";
import { MudouNoServidor, NaoConferido, type ServerChange } from "./TransporteLiberacao";

// Dossiê da liberação (release:process) — QUEM RETIRA (nome + documento + relação) + CHECKLIST de requisitos (I9,
// snapshot do perfil). §2.8: o documento é digitado no console autenticado e renderiza APENAS no comprovante art.
// 24 — o resumo aqui mostra só nome + relação. White-label: "proprietário / quem retira", NUNCA "polícia".
const summaryBox: CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: 8, background: "#EFF6FF", border: "1px solid #BFDBFE", marginBottom: 12 };
const checkRow: CSSProperties = { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F5F9" };

type RecipientConflictItem = ServerChange & { readonly raw: string };
type RecipientConflict = { readonly personMoved: boolean; readonly items: readonly RecipientConflictItem[] };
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
  readCurrent,
  onRecipient,
  onCheck,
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
  /** Relê a liberação antes de gravar; `undefined` = não deu para reler, e nada é gravado. */
  readonly readCurrent?: () => Promise<ReleaseDto | undefined>;
  readonly onRecipient: (input: RecipientInput) => void;
  readonly onCheck: (code: string, satisfied: boolean) => void;
}) {
  // Rascunhos: null = segue o que está gravado. Assim, quando outra pessoa muda a liberação, a tela acompanha o servidor em
  // vez de guardar o valor antigo e devolvê-lo na próxima gravação.
  const [draftParty, setDraftParty] = useState<string | null>(null);
  const [draftInvoice, setDraftInvoice] = useState<InvoiceRecipientRole | null>(null);
  const [typed, setTyped] = useState<RecipientContactInput>({});
  // O que estava gravado quando a pessoa começou a mexer em cada campo.
  const [bases, setBases] = useState<Readonly<Record<string, string>>>({});
  const [authorization, setAuthorization] = useState("");
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const [unread, setUnread] = useState(false);
  const [conflict, setConflict] = useState<RecipientConflict | null>(null);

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
  const invoiceChanged = Boolean(invoiceRecipient) && invoiceRecipient !== release.invoiceRecipientRole;
  // A data informada não é dado pessoal: vem sempre em claro e não é da pessoa.
  const savedContact = (key: RecipientContactKey): string =>
    key === "releaseDateInformed" ? (release.releaseDateInformed ?? "") : canReadPersonal && !personChanged ? (release[key] ?? "") : "";
  const contactValue = (key: RecipientContactKey): string => typed[key] ?? savedContact(key);
  // Só o que a pessoa mudou. O servidor aceita envio parcial e mantém o resto como está gravado.
  const typedContact = Object.fromEntries(
    CONTACT_FIELDS.flatMap(({ key }) => {
      const value = typed[key]?.trim();
      return value && value !== savedContact(key) ? [[key, value]] : [];
    }),
  ) as RecipientContactInput;
  const contactChanged = Object.keys(typedContact).length > 0;
  const contactOnFile = Boolean(release.recipientPhone && release.recipientStreet);

  // Gravou: o digitado que já voltou do servidor deixa de ser rascunho. Campo esvaziado também sai: o servidor não apaga
  // o que está gravado, e mostrar vazio diria o contrário.
  useEffect(() => {
    setTyped((current) => {
      const pending = Object.entries(current).filter(([key, value]) => Boolean(value?.trim()) && value?.trim() !== release[key as RecipientContactKey]);
      return pending.length === Object.keys(current).length ? current : (Object.fromEntries(pending) as RecipientContactInput);
    });
    setDraftParty((current) => (current === (release.recipientPartyId ?? "") ? null : current));
    setDraftInvoice((current) => (current === release.invoiceRecipientRole ? null : current));
  }, [release]);

  // Escolher outra pessoa limpa o contato: o servidor dá preferência ao que vem no envio, e o telefone da pessoa
  // anterior seria gravado como sendo da nova.
  function choosePerson(partyId: string): void {
    if (partyId === selectedPartyId) return;
    if (draftParty === null) setBases((current) => ({ ...current, party: savedPartyId }));
    setConflict(null);
    setDraftParty(partyId === savedPartyId ? null : partyId);
    setTyped((current) => (current.releaseDateInformed ? { releaseDateInformed: current.releaseDateInformed } : {}));
  }
  function chooseInvoice(role: InvoiceRecipientRole): void {
    if (draftInvoice === null) setBases((current) => ({ ...current, invoice: release.invoiceRecipientRole ?? "" }));
    setConflict(null);
    setDraftInvoice(role);
  }
  function typeContact(key: RecipientContactKey, value: string): void {
    if (typed[key] === undefined) {
      const first = key !== "releaseDateInformed" && !Object.keys(typed).some((other) => other !== "releaseDateInformed");
      setBases((current) => ({ ...current, [key]: release[key] ?? "", ...(first ? { contactParty: savedPartyId } : {}) }));
    }
    setConflict(null);
    setTyped((current) => ({ ...current, [key]: value }));
  }

  const personComplete = peopleReady && Boolean(selected && invoiceRecipient && (!thirdParty || authorization.trim().length > 0));
  // Pessoa já gravada: contato, data e nota se salvam sem escolher a pessoa de novo.
  const samePerson = Boolean(release.recipientName) && !personChanged;
  const canSubmitRecipient = !busy && !checking && (samePerson ? contactChanged || (invoiceChanged && peopleReady) : personComplete);

  /** O que o servidor tem agora e que não é o que esta pessoa viu ao começar a mexer. */
  function findConflict(fresh: ReleaseDto, accepted: Readonly<Record<string, string>>): RecipientConflict | null {
    const partyNow = fresh.recipientPartyId ?? "";
    const typedOfPerson = Object.keys(typedContact).some((key) => key !== "releaseDateInformed");
    if (!personChanged && typedOfPerson && partyNow !== bases.contactParty) return { personMoved: true, items: [{ key: "party", label: "Quem retira", now: fresh.recipientName ?? "não informado", mine: "contato da pessoa anterior", raw: partyNow }] };
    const items: RecipientConflictItem[] = [];
    const compare = (key: string, label: string, raw: string, mineRaw: string, now: string, mine: string) => {
      if (raw !== bases[key] && raw !== mineRaw && raw !== accepted[key]) items.push({ key, label, raw, now: now || "não informado", mine });
    };
    if (personChanged) compare("party", "Quem retira", partyNow, selectedPartyId, fresh.recipientName ?? "", selected?.snapshot.displayName ?? "");
    if (invoiceChanged && draftInvoice) compare("invoice", "Quem recebe a nota", fresh.invoiceRecipientRole ?? "", draftInvoice, INVOICE_LABELS[fresh.invoiceRecipientRole ?? ""] ?? "", INVOICE_LABELS[draftInvoice] ?? "");
    for (const { key, label } of CONTACT_FIELDS) {
      const mine = typedContact[key];
      // Com pessoa nova, o contato digitado é dela: o da anterior não entra na comparação.
      if (!mine || (partyNow !== selectedPartyId && key !== "releaseDateInformed")) continue;
      const raw = fresh[key] ?? "";
      const now = key === "releaseDateInformed" ? formatAuthorizationDay(raw) : canReadPersonal ? raw : "outro valor";
      compare(key, label.replace(" *", ""), raw, mine, raw ? now : "", key === "releaseDateInformed" ? formatAuthorizationDay(mine) : mine);
    }
    return items.length > 0 ? { personMoved: false, items } : null;
  }

  async function submitRecipient(accepted: Readonly<Record<string, string>> = {}): Promise<void> {
    if (!canSubmitRecipient || checkingRef.current) return;
    let partyNow = savedPartyId;
    if (readCurrent) {
      checkingRef.current = true;
      setChecking(true);
      setUnread(false);
      try {
        const fresh = await readCurrent();
        if (!fresh) {
          setUnread(true);
          return;
        }
        const found = findConflict(fresh, accepted);
        setConflict(found);
        if (found) return;
        partyNow = fresh.recipientPartyId ?? "";
      } finally {
        checkingRef.current = false;
        setChecking(false);
      }
    }
    // Pessoa que já é a gravada não vai junto: reenviá-la faria o servidor trocar o contato pelo do cadastro.
    if (samePerson || (partyNow !== "" && partyNow === selectedPartyId)) {
      onRecipient({ ...typedContact, invoiceRecipient: invoiceChanged ? invoiceRecipient || undefined : undefined });
      return;
    }
    onRecipient({
      ...typedContact,
      recipientRelationship: selected ? (thirdParty ? "THIRD_PARTY" : (selected.role as RecipientRelationship)) : undefined,
      recipientPartyId: selected?.partyId,
      invoiceRecipient: invoiceRecipient || undefined,
      recipientAuthorization: thirdParty ? authorization : undefined,
    });
  }

  /** Fica com o que está gravado: solta só os rascunhos em conflito. */
  function keepSaved(): void {
    const keys = new Set(conflict?.items.map((item) => item.key));
    const personMoved = conflict?.personMoved ?? false;
    if (keys.has("party")) setDraftParty(null);
    if (keys.has("invoice")) setDraftInvoice(null);
    setTyped((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !keys.has(key) && (!personMoved || key === "releaseDateInformed"))) as RecipientContactInput);
    setConflict(null);
  }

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
          <UserCheck size={18} aria-hidden color="#2563EB" />
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <strong style={{ fontSize: 14, color: "#0F172A" }}>{release.recipientName}</strong>
            <span style={{ fontSize: 12, color: "#475569" }}>{release.recipientRelationshipLabel ?? "Quem retira"}</span>
          </div>
        </div>
      ) : (
        <p style={{ fontSize: 13, color: "#475569", margin: "0 0 12px" }}>Identifique a pessoa que retira o veículo (art. 24).</p>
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
          {selected && thirdParty ? <label className="ui-field" htmlFor="release-recipient-authorization"><span>Autorização do terceiro *</span><input id="release-recipient-authorization" className="ui-input" value={authorization} onChange={(event) => setAuthorization(event.target.value)} /></label> : null}
          {selected?.role === "ATTORNEY" ? <p>Procurador: confira a referência da procuração no cadastro da pessoa antes de salvar.</p> : null}
          <fieldset style={group}>
            <legend style={groupTitle}>Contato de quem retira</legend>
            {personChanged ? <p>Em branco, valem o telefone e o endereço do cadastro desta pessoa.</p> : null}
            {!personChanged && !canReadPersonal && contactOnFile ? <p>Telefone e rua já informados. Você não vê os dados gravados: preencha só o que for mudar.</p> : null}
            <div style={contactGrid}>
              {CONTACT_FIELDS.map(({ key, ...field }) => (
                <Input
                  key={key}
                  id={`release-contact-${key}`}
                  {...field}
                  label={release.kind === "FOR_REPAIR" ? field.label.replace(" *", "") : field.label}
                  value={contactValue(key)}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(event) => typeContact(key, key === "recipientState" ? event.target.value.toUpperCase() : event.target.value)}
                />
              ))}
            </div>
          </fieldset>
          {selected ? <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>Quem retira: {selected.snapshot.displayName} · {selected.snapshot.document ?? "documento não informado"}</p> : null}
          {unread ? <NaoConferido /> : null}
          {conflict ? (
            <MudouNoServidor
              items={conflict.items}
              note={conflict.personMoved ? "O contato que você digitou era da pessoa anterior e não serve para esta. Nada foi gravado." : undefined}
              onKeepSaved={keepSaved}
              onOverwrite={conflict.personMoved ? undefined : () => void submitRecipient(Object.fromEntries(conflict.items.map((item) => [item.key, item.raw])))}
            />
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button
              type="button"
              onClick={() => void submitRecipient()}
              disabled={!canSubmitRecipient}
              aria-label="Salvar quem retira"
            >
              {busy ? "Salvando…" : checking ? "Conferindo…" : "Salvar quem retira"}
            </Button>
          </div>
        </div>
      ) : release.releaseDateInformed ? (
        <p style={{ fontSize: 13, margin: "0 0 12px" }}>Data da liberação informada: {formatAuthorizationDay(release.releaseDateInformed)}.</p>
      ) : null}

      <div style={{ marginTop: 6 }} data-liberacao-secao="requisitos">
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <strong style={{ fontSize: 13, color: "#0F172A" }}>Checklist de requisitos</strong>
        </div>
        {checks.length === 0 ? (
          <p style={{ fontSize: 12, color: "#64748B", margin: 0 }}>Nenhum requisito exigido pelo perfil normativo deste processo.</p>
        ) : (
          <div role="list">
            {checks.map((check) => {
              const saving = savingCodes?.has(check.code) ?? false;
              const automatic = isAutomaticallyManagedReleaseCheck(check, automaticCodes);
              return (
              <div key={check.id} style={checkRow} role="listitem" aria-busy={saving || undefined}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-8)", fontSize: 14, color: "#0F172A" }}>
                    {check.label}
                    {check.required ? <Badge tone="warning">Obrigatório</Badge> : null}
                    {automatic ? <Badge tone="info">Automático</Badge> : null}
                  </span>
                  {saving ? (
                    <small style={{ fontSize: 11, color: "#2563EB" }} role="status">
                      Salvando…
                    </small>
                  ) : check.satisfied ? (
                    <small style={{ fontSize: 11, color: "#16A34A" }}>Atendido</small>
                  ) : (
                    <small style={{ fontSize: 11, color: "#B45309" }}>Pendente</small>
                  )}
                  {automatic ? (
                    <small style={{ fontSize: 11, color: "#475569" }}>
                      Atualizado automaticamente pelos documentos da custódia. {check.note ?? (check.satisfied ? "Documento válido anexado." : "Documento exigido ainda não anexado.")}
                    </small>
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
