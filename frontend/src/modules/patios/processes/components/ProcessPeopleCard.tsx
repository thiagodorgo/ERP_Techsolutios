import { useCallback, useRef, useState } from "react";
import { Alert, Button, Card, Modal } from "../../../../components/ui";
import { StatePanel, StaleDataBanner, CepAddressFields, type AddressFormValue } from "../../../../components/patterns";
import type { PartyRegistrySearchItem, ProcessPartyContact, ProcessPartyDto, ProcessPartyRole, ProcessesApiContext, RegisterProcessPartyBody } from "../processes.types";
import { newClientActionId } from "../../../finance/entries/useFinanceActions";
import { useProcessPeople } from "../useProcessPeople";
import { ExternalOwnerLookup } from "./ExternalOwnerLookup";
import { correctProcessPartyAddress, searchPartyRegistry } from "../processes.service";

type Props = { readonly processId: string; readonly context: ProcessesApiContext; readonly canUpdate: boolean; readonly onChanged: () => void; readonly appearance?: "A" | "B" | "C"; readonly financialInstitutionName?: string | null; readonly enteredAt?: string | null; readonly vehiclePlate?: string | null };
const roles: readonly { value: ProcessPartyRole; label: string }[] = [
  { value: "OWNER", label: "Proprietário" }, { value: "BUYER", label: "Comprador" },
  { value: "DRIVER", label: "Condutor" }, { value: "ATTORNEY", label: "Procurador" },
  { value: "PAYER", label: "Pagador" },
];

function currentContact(contacts: readonly ProcessPartyContact[] | undefined, kind: ProcessPartyContact["kind"]) {
  return contacts?.find((contact) => contact.kind === kind && contact.isCurrent !== false);
}
function address(contact: ProcessPartyContact | undefined) {
  return contact?.street ? [contact.street, contact.number, contact.city, contact.state].filter(Boolean).join(" · ") : "sem endereço";
}
function sourceLabel(source: string) {
  if (source === "migration") return "Migração";
  if (source === "release") return "Liberação";
  if (source === "operator" || source === "MANUAL") return "Registro manual";
  return "Origem não informada";
}

export function ProcessPeopleCard({ processId, context, canUpdate, onChanged, appearance = "A", financialInstitutionName, enteredAt, vehiclePlate }: Props) {
  const people = useProcessPeople(context, processId);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const [formOpen, setFormOpen] = useState(false);
  const registrationKey = useRef<string | undefined>(undefined);
  const [role, setRole] = useState<ProcessPartyRole>("OWNER");
  const [name, setName] = useState("");
  const [documentType, setDocumentType] = useState<"CPF" | "CNPJ" | "FOREIGN">("CPF");
  const [document, setDocument] = useState("");
  const [procuracao, setProcuracao] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [newAddress, setNewAddress] = useState<AddressFormValue>({ cep: "", logradouro: "", numero: "", complemento: "", bairro: "", cidade: "", uf: "", ibge: "" });
  const [registrySearch, setRegistrySearch] = useState("");
  const [registryResults, setRegistryResults] = useState<readonly PartyRegistrySearchItem[]>([]);
  const [selectedParty, setSelectedParty] = useState<PartyRegistrySearchItem | null>(null);
  const [searchingRegistry, setSearchingRegistry] = useState(false);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [endingId, setEndingId] = useState<string | null>(null);
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [addressValue, setAddressValue] = useState<AddressFormValue>({ cep: "", logradouro: "", numero: "", complemento: "", bairro: "", cidade: "", uf: "", ibge: "" });
  const [correcting, setCorrecting] = useState(false);
  const active = people.items.filter((item) => !item.endedAt);
  const ended = people.items.filter((item) => item.endedAt);
  const expandedActive = active.find((item) => item.id === expandedId);
  const hasOwner = active.some((item) => item.role === "OWNER");
  const missingRoles = roles.filter((option) => !active.some((item) => item.role === option.value));
  const owner = active.find((item) => item.role === "OWNER");
  const ownerHasAddress = Boolean(currentContact(owner?.snapshot.contacts, "ADDRESS")?.street);
  const canSearchRegistry = canUpdate && Boolean(context.permissions?.includes("parties:read"));
  // B-LEG-M08-10b (10b2): sem a chave, a seção não existe e nada é pedido ao servidor.
  const canExternalLookup = Boolean(context.permissions?.includes("parties:external_lookup"));


  function detail(item: ProcessPartyDto) {
    const snapshotAddress = address(currentContact(item.snapshot.contacts, "ADDRESS"));
    const currentAddress = address(currentContact(item.party.contacts, "ADDRESS"));
    const changed = snapshotAddress !== currentAddress && snapshotAddress !== "sem endereço" && currentAddress !== "sem endereço";
    const insight = people.insights.find((entry) => entry.partyId === item.partyId);
    const elapsedHours = enteredAt ? (new Date(item.effectiveAt).getTime() - new Date(enteredAt).getTime()) / 3_600_000 : null;
    return <div className="page-stack">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-16)" }}>
        <div><strong>Retrato desta entrada</strong><p>Nome: {item.snapshot.displayName}</p><p>Documento: {item.snapshot.document ?? "—"}</p><p>Endereço: {snapshotAddress}</p><p>Registrado em: {new Date(item.effectiveAt).toLocaleDateString("pt-BR")} · {sourceLabel(item.source)} {item.recordedByName ? `· ${item.recordedByName}` : ""}</p><small>Este retrato não muda quando o cadastro é corrigido.</small></div>
        <div><strong>Cadastro atual da pessoa</strong><p>Endereço vigente: {currentAddress}</p>{changed ? <Alert title="O endereço mudou depois desta entrada" tone="warning">Confira qual endereço usar antes de notificar.</Alert> : null}</div>
      </div>
      {insight ? <p>Veículos no ERP: {insight.erpCount} · {insight.historicalCount === null ? "histórico ainda não disponível" : `Histórico: ${insight.historicalCount}`} · {insight.avgRoleDelayHours === null ? "Tempo médio ainda não disponível" : `Tempo médio até o registro: ${insight.avgRoleDelayHours.toFixed(1)} h`}{elapsedHours !== null && insight.avgRoleDelayHours !== null && elapsedHours > insight.avgRoleDelayHours ? " · Registro acima da média" : ""}</p> : null}
      {item.role === "ATTORNEY" ? <p>Procuração: {item.snapshot.procuracaoReference ?? "referência não informada"}.</p> : null}
      {context.permissions?.includes("parties:update_address") ? <Button type="button" variant="secondary" onClick={() => {
        const current = currentContact(item.party.contacts, "ADDRESS");
        setAddressValue({ cep: current?.postalCode ?? "", logradouro: current?.street ?? "", numero: current?.number ?? "", complemento: current?.complement ?? "", bairro: current?.neighborhood ?? "", cidade: current?.city ?? "", uf: current?.state ?? "", ibge: current?.ibgeCode ?? "" });
        setCorrectingId(item.partyId); setActionError(null);
      }}>Corrigir endereço</Button> : null}
      {context.permissions?.includes("parties:read") ? <a className="ui-button ui-button--secondary ui-button--md" href="/cadastros/pessoas">Abrir em Pessoas</a> : null}
      {canUpdate && !item.endedAt ? <Button type="button" variant="secondary" disabled={people.saving} onClick={() => setEndingId(item.id)}>Encerrar papel…</Button> : null}
    </div>;
  }

  // Só o proprietário novo precisa do endereço (é quem será notificado); o servidor confere o CEP.
  const needsAddress = role === "OWNER";
  const addressReady = Boolean(newAddress.logradouro.trim() && newAddress.cidade.trim() && newAddress.uf.trim()) && newAddress.cep.replace(/\D/g, "").length === 8 && newAddress.ibge.replace(/\D/g, "").length === 7;
  const newPersonReady = Boolean(name.trim() && document.trim() && (phone.trim() || email.trim()) && (!needsAddress || addressReady));

  function newContacts(): Record<string, string>[] {
    const contacts: Record<string, string>[] = [];
    if (phone.trim()) contacts.push({ kind: "PHONE", source: "OPERATOR", phone: phone.trim() });
    if (email.trim()) contacts.push({ kind: "EMAIL", source: "OPERATOR", email: email.trim() });
    if (needsAddress && addressReady) contacts.push({ kind: "ADDRESS", source: "OPERATOR", street: newAddress.logradouro.trim(), number: newAddress.numero.trim(), complement: newAddress.complemento.trim(), neighborhood: newAddress.bairro.trim(), city: newAddress.cidade.trim(), state: newAddress.uf.trim().toUpperCase(), postal_code: newAddress.cep.replace(/\D/g, ""), ibge_code: newAddress.ibge.replace(/\D/g, "") });
    return contacts;
  }

  async function submit() {
    const body: RegisterProcessPartyBody = selectedParty
      ? { role, party_id: selectedParty.party.id, ...(role === "ATTORNEY" ? { procuracao_reference: procuracao.trim() } : {}) }
      : { role, display_name: name.trim(), document_type: documentType, document: document.trim(), contacts: newContacts(), ...(role === "ATTORNEY" ? { procuracao_reference: procuracao.trim() } : {}) };
    setActionError(null);
    try {
      registrationKey.current ??= newClientActionId();
      await people.register({ ...body, client_action_id: registrationKey.current });
      setFormOpen(false);
      setName("");
      setDocument("");
      setPhone("");
      setEmail("");
      setNewAddress({ cep: "", logradouro: "", numero: "", complemento: "", bairro: "", cidade: "", uf: "", ibge: "" });
      setSelectedParty(null);
      setRegistrySearch("");
      setRegistryResults([]);
      onChanged();
    } catch {
      setActionError("Não foi possível registrar esta pessoa. Confira os dados e tente novamente.");
    }
  }

  async function runRegistrySearch() {
    if (!canSearchRegistry || registrySearch.trim().length < 3 || searchingRegistry) return;
    setSearchingRegistry(true); setRegistryError(null); setSelectedParty(null);
    try {
      const result = await searchPartyRegistry(context, registrySearch);
      setRegistryResults(result.rows);
    } catch {
      setRegistryError("Não foi possível pesquisar o cadastro. Tente novamente.");
      setRegistryResults([]);
    } finally {
      setSearchingRegistry(false);
    }
  }

  const reloadPeople = people.reload;
  const afterLookup = useCallback(() => { void reloadPeople(); onChangedRef.current(); }, [reloadPeople]);

  function openRegistration(nextRole: ProcessPartyRole) {
    registrationKey.current = newClientActionId();
    setRole(nextRole); setSelectedParty(null); setRegistrySearch(""); setRegistryResults([]); setRegistryError(null); setFormOpen(true);
  }

  async function submitCorrection() {
    if (!correctingId || correcting) return;
    setCorrecting(true); setActionError(null);
    try {
      await correctProcessPartyAddress(context, correctingId, { street: addressValue.logradouro.trim(), number: addressValue.numero.trim(), complement: addressValue.complemento.trim(), neighborhood: addressValue.bairro.trim(), city: addressValue.cidade.trim(), state: addressValue.uf.trim().toUpperCase(), postalCode: addressValue.cep.replace(/\D/g, ""), ibgeCode: addressValue.ibge.replace(/\D/g, "") });
      await people.reload();
      setCorrectingId(null);
      onChanged();
    } catch {
      setActionError("Não foi possível corrigir o endereço. Confira os dados e tente novamente.");
    } finally {
      setCorrecting(false);
    }
  }

  const readiness = hasOwner ? (ownerHasAddress ? "Para notificar: endereço do proprietário informado" : "Para notificar: falta o endereço do proprietário") : "Próximo requisito: identificar o proprietário";
  const missingRoleRows = missingRoles.map((option) => <div key={option.value} role="listitem" style={{ minWidth: 0, border: "1px dashed var(--border-subtle)", borderRadius: "var(--radius-8)", padding: "var(--space-12)", background: "var(--surface-panel-muted)" }}>
    <strong>{option.label}</strong><p>Não registrado</p>{canUpdate ? <Button type="button" size="sm" variant="secondary" onClick={() => openRegistration(option.value)}>Registrar {option.label.toLowerCase()}</Button> : null}
  </div>);
  const roleRows = active.map((item) => <div key={item.id} role="listitem" style={{ minWidth: 0, border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-8)", padding: appearance === "A" ? "var(--space-12)" : "var(--space-6)", background: expandedId === item.id ? "var(--surface-panel-muted)" : "var(--surface-panel)" }}>
    <button type="button" style={{ width: "100%", minHeight: appearance === "A" ? 96 : 28, border: 0, padding: 0, background: "transparent", color: "var(--text-primary)", cursor: "pointer", textAlign: "left", overflow: "hidden", display: appearance === "A" ? "flex" : "grid", flexDirection: "column", alignItems: "start", justifyContent: "center", gap: appearance === "A" ? 6 : 4, gridTemplateColumns: appearance === "B" ? "minmax(120px, 1fr) minmax(120px, 1fr) minmax(110px, 1fr) minmax(110px, 1fr)" : "minmax(100px, 1fr) minmax(100px, 1fr) minmax(80px, 1fr)" }} title={`${item.roleLabel} · ${item.snapshot.displayName} · ${item.snapshot.document ?? "sem documento"}`} aria-expanded={expandedId === item.id} onClick={() => setExpandedId((current) => current === item.id ? null : item.id)}>
      {appearance === "A" ? <><small style={{ color: "var(--text-secondary)", textTransform: "uppercase", fontWeight: 700 }}>{item.roleLabel}</small><strong>{item.snapshot.displayName}</strong><span>{item.snapshot.document ?? "sem documento"}</span><small>{currentContact(item.snapshot.contacts, "ADDRESS")?.street ? "com endereço" : "sem endereço"}</small></> : <><strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>{item.roleLabel}</strong><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>{item.snapshot.displayName}</span><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>{item.snapshot.document ?? "sem documento"}</span>{appearance === "B" ? <span>{currentContact(item.snapshot.contacts, "ADDRESS")?.street ? "com endereço" : "sem endereço"}</span> : null}</>}
    </button>
    {appearance !== "A" && expandedId === item.id ? detail(item) : null}
  </div>);

  return <Card title="Pessoas do processo" action={canUpdate && !people.loading && !people.denied && !people.error && missingRoles.length > 0 ? <Button type="button" onClick={() => openRegistration(missingRoles[0].value)}>Registrar pessoa</Button> : undefined}><div data-people-appearance={appearance}>
    {people.loading ? <p role="status">Carregando pessoas…</p> : null}
    {people.denied ? <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar as pessoas deste processo." /> : null}
    {people.error ? <Alert title="Não foi possível carregar" tone="warning">{people.error} <Button type="button" variant="secondary" onClick={() => void people.reload()}>Tentar novamente</Button></Alert> : null}
    {people.stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={() => void people.reload()} /> : null}
    {!people.loading && !people.denied && !people.error ? <>
      {appearance === "B" ? <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-8)" }}>
        <Card title="Papéis ativos">{active.length}</Card><Card title="Pendências">{!hasOwner || !ownerHasAddress ? 1 : 0}</Card><Card title="Fora do normal">{people.insights.filter((entry) => entry.avgRoleDelayHours !== null && active.some((item) => item.partyId === entry.partyId && enteredAt && (new Date(item.effectiveAt).getTime() - new Date(enteredAt).getTime()) / 3_600_000 > entry.avgRoleDelayHours!)).length}</Card><Card title="Encerrados">{ended.length}</Card>
      </div> : null}
      {appearance !== "C" ? <p>{readiness} · Para liberar: escolha quem retira.</p> : null}
      {!hasOwner && canUpdate ? <Button type="button" variant="secondary" onClick={() => openRegistration("OWNER")}>Registrar proprietário</Button> : null}
      {people.items.length === 0 ? <p>Nenhuma pessoa registrada neste processo.</p> : appearance === "C" ? <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-16)", alignItems: "start" }}><div role="list" style={{ display: "grid", gap: "var(--space-4)", alignContent: "start" }}>{roleRows}{missingRoleRows}</div><Card title="Prontidão"><p>{readiness}</p><p>Para liberar: escolha quem retira.</p></Card></div> : <><div role="list" style={{ display: "grid", gridTemplateColumns: appearance === "A" ? "repeat(auto-fit, minmax(180px, 1fr))" : undefined, gap: "var(--space-8)" }}>{appearance === "B" ? <p>Papel · Pessoa · Documento · Situação</p> : null}{roleRows}{missingRoleRows}</div>{appearance === "A" && expandedActive ? <div style={{ marginTop: "var(--space-12)", padding: "var(--space-16)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-8)" }}>{detail(expandedActive)}</div> : null}</>}
      {ended.length > 0 ? <details><summary>Histórico de papéis · {ended.length} encerrado(s)</summary>{ended.map((item) => <div key={item.id}>{item.roleLabel} · {item.snapshot.displayName} · até {item.endedAt ? new Date(item.endedAt).toLocaleDateString("pt-BR") : "—"}{expandedId === item.id ? detail(item) : <Button type="button" variant="ghost" onClick={() => setExpandedId(item.id)}>Ver retrato</Button>}</div>)}</details> : null}
      {canExternalLookup ? <ExternalOwnerLookup key={JSON.stringify([context.tenantId, processId])} context={context} processId={processId} plate={vehiclePlate} hasOwner={hasOwner} peopleStale={people.stale} onApplied={afterLookup} /> : null}
      {financialInstitutionName ? <p>Financiamento: {financialInstitutionName}</p> : null}
      <p>Para trocar uma pessoa, encerre o papel e registre outro. Documento estrangeiro é aceito. Procurador precisa de referência da procuração.</p>
      <small>{context.permissions?.includes("parties:read_personal") ? "Os dados pessoais completos vêm do servidor para este perfil." : "Seu perfil vê nomes e documentos mascarados pelo servidor."}</small>
    </> : null}
    {actionError ? <div role="alert">{actionError}</div> : null}
    {endingId && canUpdate ? <Modal title="Encerrar papel" open={Boolean(endingId)} onClose={() => setEndingId(null)}><p>O retrato deste papel ficará no histórico.</p><Button type="button" variant="secondary" onClick={() => setEndingId(null)}>Cancelar</Button><Button type="button" disabled={people.saving} onClick={() => void people.end(endingId).then(() => { setEndingId(null); onChanged(); }).catch(() => setActionError("Não foi possível encerrar o papel."))}>Confirmar encerramento</Button></Modal> : null}
    {correctingId && context.permissions?.includes("parties:update_address") ? <Modal title="Corrigir endereço" open={Boolean(correctingId)} size="lg" onClose={() => setCorrectingId(null)}>
      <p>Esta correção atualiza o cadastro vigente. O retrato registrado neste processo permanece.</p>
      <CepAddressFields key={correctingId} context={context} value={addressValue} onChange={setAddressValue} disabled={correcting} />
      <div style={{ display: "flex", gap: "var(--space-8)", justifyContent: "flex-end" }}>
        <Button type="button" variant="secondary" onClick={() => setCorrectingId(null)}>Cancelar</Button>
        <Button type="button" disabled={correcting || !addressValue.logradouro.trim() || !addressValue.cidade.trim() || !/^[A-Za-z]{2}$/.test(addressValue.uf.trim()) || (addressValue.cep.trim() !== "" && addressValue.cep.replace(/\D/g, "").length !== 8)} onClick={() => void submitCorrection()}>{correcting ? "Salvando…" : "Salvar endereço"}</Button>
      </div>
    </Modal> : null}
    {formOpen && canUpdate ? <Modal title="Registrar pessoa" open={formOpen} size="lg" onClose={() => setFormOpen(false)}>
        {canSearchRegistry ? <div className="page-stack">
          <label className="ui-field">Buscar pessoa existente<input className="ui-input" value={registrySearch} onChange={(event) => setRegistrySearch(event.target.value)} /></label>
          <div><Button type="button" variant="secondary" disabled={searchingRegistry || registrySearch.trim().length < 3} onClick={() => void runRegistrySearch()}>{searchingRegistry ? "Pesquisando…" : "Pesquisar cadastro"}</Button></div>
          {registryError ? <div role="alert">{registryError}</div> : null}
          {registryResults.length > 0 ? <div role="list" style={{ display: "grid", gap: "var(--space-8)" }}>{registryResults.map((item) => <Button key={item.party.id} type="button" variant={selectedParty?.party.id === item.party.id ? "primary" : "secondary"} onClick={() => setSelectedParty(item)}>Selecionar {item.party.displayName ?? "pessoa"} · {item.party.document ?? "documento protegido"}</Button>)}</div> : null}
          {selectedParty ? <p>Pessoa selecionada: {selectedParty.party.displayName ?? "cadastro protegido"}. <Button type="button" variant="ghost" onClick={() => setSelectedParty(null)}>Cadastrar nova pessoa</Button></p> : null}
        </div> : null}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "var(--space-16)" }}>
          <label className="ui-field">Papel<select className="ui-input" value={role} onChange={(event) => setRole(event.target.value as ProcessPartyRole)}>{roles.map((option) => <option key={option.value} value={option.value} disabled={!missingRoles.some((missing) => missing.value === option.value)}>{option.label}</option>)}</select></label>
          {!selectedParty ? <><label className="ui-field">Nome<input className="ui-input" value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label className="ui-field">Tipo de documento<select className="ui-input" value={documentType} onChange={(event) => setDocumentType(event.target.value as typeof documentType)}><option value="CPF">CPF</option><option value="CNPJ">CNPJ</option><option value="FOREIGN">Documento estrangeiro</option></select></label>
          <label className="ui-field">Documento<input className="ui-input" value={document} onChange={(event) => setDocument(event.target.value)} /><small>Informe apenas os números, inclusive para documento estrangeiro.</small></label>
          <label className="ui-field">Telefone (ou e-mail)<input className="ui-input" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} /></label>
          <label className="ui-field">E-mail<input className="ui-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label></> : null}
          {role === "ATTORNEY" ? <label className="ui-field">Referência da procuração<input className="ui-input" value={procuracao} onChange={(event) => setProcuracao(event.target.value)} /></label> : null}
        </div>
        {!selectedParty && needsAddress ? <CepAddressFields context={context} value={newAddress} onChange={setNewAddress} disabled={people.saving} /> : null}
        {!selectedParty && !phone.trim() && !email.trim() ? <p role="status">Informe um telefone ou um e-mail para salvar a pessoa.</p> : null}
        <p>Para corrigir um retrato, encerre o papel e registre um novo. O histórico permanece.</p>
        <div style={{ display: "flex", gap: "var(--space-8)", justifyContent: "flex-end" }}>
          <Button type="button" variant="secondary" onClick={() => setFormOpen(false)}>Cancelar</Button>
          <Button type="button" disabled={people.saving || (!selectedParty && !newPersonReady) || (role === "ATTORNEY" && !procuracao.trim())} onClick={() => void submit()}>{people.saving ? "Salvando…" : selectedParty ? "Vincular pessoa" : "Salvar pessoa"}</Button>
        </div>
    </Modal> : null}
  </div></Card>;
}
