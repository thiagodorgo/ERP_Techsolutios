import { Gavel, LogOut, PencilLine, Scale, Search, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent, type ReactNode, type TextareaHTMLAttributes } from "react";

import { DetailProp, StatePanel } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { formatDateTime } from "../../processes/processes.adapter";
import { holdProcess, ImpoundActionError, releaseProcessHold, searchPartyRegistry } from "../../processes/processes.service";
import type { ActiveHold, PartyRegistrySearchItem, ProcessDetail, ProcessPartyDto } from "../../processes/processes.types";
import { useProcessPeople } from "../../processes/useProcessPeople";
import { AuctionActionError, authorizeAuctionPickup, correctAuctionWinner, recordAuctionPickup, replaceAuctionPickupAuthorization } from "../auction.service";
import type { AuctionApiContext, AuctionPickupAuthorization, AuctionPickupAuthorizationInput, AuctionPickupModality, AuctionView } from "../auction.types";
import { AuctionDocumentError, listAuctionCommitmentTerms } from "../auction-document.service";
import { AUCTION_TERM_PERMISSIONS, type AuctionDocumentRef } from "../auction-document.types";
import { AuctionTermPreviewDialog } from "./AuctionTermPreviewDialog";

// B-LEG-M06-05 (F2) — retirada do veículo pelo arrematante, na ficha: autorizar, corrigir, ordem judicial e registrar a
// saída. A permissão só molda a tela; quem decide é o servidor, e a recusa dele aparece na janela sem apagar o que foi
// escrito. A ordem judicial usa o bloqueio do processo: com a venda encerrada, ele mantém a venda e só impede a saída.
type PickupDialog = "authorize" | "replace" | "record" | "hold" | "release";
type Problem = { readonly text: string; readonly reason: string | null };
type RunAction = (action: () => Promise<void>) => void;

const WINNER_HIMSELF = "winner";
const MODALITY_LABELS: Record<AuctionPickupModality, string> = { DRIVEN: "Rodando", TOWED: "Rebocado", CARRIER: "Em caminhão ou cegonha" };






function describeProblem(error: unknown): Problem {
  if (error instanceof AuctionActionError) {
    // Com a venda encerrada não há mais inadimplência a registrar: a frase da etapa anterior não serve aqui.
    if (error.reason === "sale_author_unknown") {
      return { reason: error.reason, text: "Este arremate não tem registro de quem o fez, por isso a retirada não pode seguir. Procure o administrador da organização." };
    }
    return { reason: error.reason, text: error.message };
  }
  if (error instanceof ImpoundActionError) return { reason: null, text: error.message };
  return { reason: null, text: "Não foi possível confirmar se a ação foi gravada. Confira a situação da retirada antes de tentar de novo." };
}

function PickupWindow({ title, submitLabel, busy, submitDisabled = false, danger = false, problem, onSubmit, onClose, children }: {
  readonly title: string;
  readonly submitLabel: string;
  readonly busy: boolean;
  readonly submitDisabled?: boolean;
  readonly danger?: boolean;
  readonly problem: string | null;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const close = useRef(onClose);
  // Durante a gravação a janela não fecha: a pessoa precisa ver se valeu.
  close.current = busy ? () => undefined : onClose;

  useEffect(() => {
    form.current?.querySelector<HTMLElement>("[data-foco]")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
      if (event.key !== "Tab") return;
      const dialog = form.current?.closest("[role='dialog']");
      const stops = [...(dialog?.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])") ?? [])];
      if (stops.length === 0) return;
      const inside = stops.includes(document.activeElement as HTMLElement);
      const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
      if (inside && document.activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <Modal title={title} open size="lg" onClose={() => close.current()}>
      <form
        ref={form}
        className="rp-janela"
        noValidate
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!submitDisabled && !busy) onSubmit();
        }}
      >
        {problem ? (
          <div role="alert">
            <Alert title="Não foi possível concluir" tone="danger">
              {problem}
            </Alert>
          </div>
        ) : null}
        <div className="rp-janela__campos">{children}</div>
        <footer className="rp-janela__rodape">
          <Button type="button" variant="secondary" onClick={() => close.current()} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} disabled={busy || submitDisabled}>
            {busy ? "Registrando…" : submitLabel}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

function TextArea({ label, wide = true, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { readonly label: string; readonly wide?: boolean }) {
  return (
    <label className={wide ? "ui-field rp-janela__largo" : "ui-field"}>
      <span>{label}</span>
      <textarea className="ui-input" rows={2} maxLength={500} {...props} />
    </label>
  );
}

type PersonOption = { readonly partyId: string; readonly label: string };

/** As pessoas ativas do processo, uma linha por pessoa, com os papéis que ela já tem. Ninguém é presumido arrematante. */
function processPeopleOptions(people: readonly ProcessPartyDto[]): PersonOption[] {
  const byParty = new Map<string, { name: string; roles: string[] }>();
  for (const person of people) {
    if (person.endedAt) continue;
    const known = byParty.get(person.partyId) ?? { name: person.party.displayName ?? person.party.name ?? person.snapshot.displayName, roles: [] };
    if (!known.roles.includes(person.roleLabel)) known.roles.push(person.roleLabel);
    byParty.set(person.partyId, known);
  }
  return [...byParty].map(([partyId, { name, roles }]) => ({ partyId, label: `${name} · ${roles.join(", ")}` }));
}

function onlyActive(people: readonly ProcessPartyDto[], role: ProcessPartyDto["role"]): ProcessPartyDto | null {
  const found = people.filter((person) => person.role === role && !person.endedAt);
  return found.length === 1 ? found[0] : null;
}

const personName = (person: ProcessPartyDto) => person.party.displayName ?? person.party.name ?? person.snapshot.displayName;

function PersonOptions({ process, registry }: { readonly process: readonly PersonOption[]; readonly registry: readonly PersonOption[] }) {
  const known = new Set(process.map((option) => option.partyId));
  const extra = registry.filter((option) => !known.has(option.partyId));
  return (
    <>
      {process.length > 0 ? (
        <optgroup label="Pessoas do processo">
          {process.map((option) => <option key={option.partyId} value={option.partyId}>{option.label}</option>)}
        </optgroup>
      ) : null}
      {extra.length > 0 ? (
        <optgroup label="Encontradas no cadastro">
          {extra.map((option) => <option key={option.partyId} value={option.partyId}>{option.label}</option>)}
        </optgroup>
      ) : null}
    </>
  );
}

function WinnerCorrectionWindow({ processId, context, currentPartyId, busy, problem, onClose, onSubmit }: {
  readonly processId: string; readonly context: AuctionApiContext; readonly currentPartyId?: string;
  readonly busy: boolean; readonly problem: string | null; readonly onClose: () => void;
  readonly onSubmit: (partyId: string, reason: string) => void;
}) {
  const { can } = usePermissions();
  const people = useProcessPeople(context, processId);
  const [partyId, setPartyId] = useState(currentPartyId ?? "");
  const [reason, setReason] = useState("");
  const [search, setSearch] = useState("");
  const [registry, setRegistry] = useState<PersonOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  async function findPeople() {
    if (search.trim().length < 3) { setSearchNote("Escreva ao menos 3 letras ou números."); return; }
    const reading = ++request.current;
    setSearching(true); setSearchNote(null);
    try {
      const found = await searchPartyRegistry(context, search.trim());
      if (reading !== request.current) return;
      setRegistry((before) => [...before.filter((item) => item.partyId === partyId), ...found.rows.filter(({ party }) => party.id !== partyId).map(({ party }) => ({ partyId: party.id, label: [party.displayName, party.document].filter(Boolean).join(" · ") }))]);
      setSearchNote(found.total ? "Escolha o arrematante na lista." : "Nenhuma pessoa encontrada. Confira o nome ou o documento.");
    } catch { if (reading === request.current) setSearchNote("Não foi possível buscar no cadastro. Tente novamente."); }
    finally { if (reading === request.current) setSearching(false); }
  }
  return <PickupWindow title="Corrigir arrematante" submitLabel="Registrar correção" busy={busy} problem={problem} submitDisabled={!partyId || !reason.trim() || people.loading || people.stale || people.denied || Boolean(people.error)} onClose={onClose} onSubmit={() => onSubmit(partyId, reason)}>
    <p className="rp-janela__largo">A venda anterior fica preservada. Outra pessoa deverá autorizar a retirada. Se já houver autorização, ela precisará ser trocada para o arrematante correto.</p>
    {people.loading ? <Skeleton lines={1} /> : null}
    {people.error || people.stale || people.denied ? <Alert title="Pessoas do processo indisponíveis" tone="warning">Confira seu acesso ou tente novamente. {people.denied ? null : <Button type="button" variant="secondary" onClick={() => void people.reload()}>Tentar novamente</Button>}</Alert> : null}
    <Select label="Arrematante correto *" data-foco="" value={partyId} onChange={(event) => setPartyId(event.target.value)} required>
      <option value="">Escolha a pessoa</option><PersonOptions process={processPeopleOptions(people.items)} registry={registry} />
    </Select>
    {can("parties:read") ? <div className="rp-janela__largo ondas-auctionpickuppanel-1"><Input label="Buscar no cadastro" value={search} onChange={(event) => setSearch(event.target.value)} /><Button type="button" variant="secondary" disabled={searching || busy} onClick={() => void findPeople()}><Search size={15} aria-hidden />{searching ? "Buscando…" : "Buscar"}</Button></div> : null}
    {searchNote ? <p role="status">{searchNote}</p> : null}
    <TextArea label="Motivo da correção *" value={reason} onChange={(event) => setReason(event.target.value)} required maxLength={1000} />
  </PickupWindow>;
}

export function AuctionWinnerCorrection({ processId, context, auction, onChanged }: { readonly processId: string; readonly context: AuctionApiContext; readonly auction: AuctionView; readonly onChanged: () => Promise<void> }) {
  const { can } = usePermissions();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const submitting = useRef(false), opener = useRef<HTMLButtonElement>(null);
  if (!can("auction:record_result") || !can("impound:transition") || auction.pickup || !["AUCTIONED", "AUCTION_CLOSED"].includes(auction.status)) return null;
  function close() { if (!submitting.current) { setOpen(false); opener.current?.focus(); } }
  async function submit(partyId: string, reason: string) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setProblem(null);
    try {
      await correctAuctionWinner(context, processId, partyId, reason);
      setOpen(false); setNotice("Arrematante corrigido. Confira a autorização de retirada."); opener.current?.focus();
      await onChanged();
    } catch (error) { setProblem(describeProblem(error).text); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <Card title="Arrematante da venda">
    {notice ? <p role="status">{notice}</p> : null}
    <Button type="button" variant="secondary" onClick={(event) => { opener.current = event.currentTarget; setProblem(null); setNotice(null); setOpen(true); }}><PencilLine size={15} aria-hidden />Corrigir arrematante</Button>
    {open ? <WinnerCorrectionWindow processId={processId} context={context} currentPartyId={auction.saleWinner?.partyId} busy={busy} problem={problem} onClose={close} onSubmit={(partyId, reason) => void submit(partyId, reason)} /> : null}
  </Card>;
}

function AuthorizationWindow({ current, people, canSearch, needsOwnReason, busy, problem, context, onClose, onSubmit }: {
  /** Preenchida na correção: a versão que será substituída. */
  readonly current: AuctionPickupAuthorization | null;
  readonly people: ReturnType<typeof useProcessPeople>;
  readonly canSearch: boolean;
  readonly needsOwnReason: boolean;
  readonly busy: boolean;
  readonly problem: string | null;
  readonly context: AuctionApiContext;
  readonly onClose: () => void;
  readonly onSubmit: (input: AuctionPickupAuthorizationInput, reason: string) => void;
}) {
  const registeredWinner = onlyActive(people.items, "AUCTION_WINNER");
  const [winnerChoice, setWinnerChoice] = useState("");
  const [collector, setCollector] = useState(current && !current.collectorIsWinner ? "" : WINNER_HIMSELF);
  const [relationship, setRelationship] = useState(current?.collectorRelationship ?? "");
  const [documentReference, setDocumentReference] = useState("");
  const [modality, setModality] = useState<AuctionPickupModality | "">(current?.transport.modality ?? "");
  const [plate, setPlate] = useState("");
  const [carrier, setCarrier] = useState("");
  const [observation, setObservation] = useState("");
  const [reason, setReason] = useState("");
  const [ownReason, setOwnReason] = useState("");
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [registry, setRegistry] = useState<readonly PersonOption[]>([]);
  const searchRequest = useRef(0);

  const winner = registeredWinner?.partyId ?? winnerChoice;
  const third = collector !== WINNER_HIMSELF && collector !== winner;
  const transported = modality === "TOWED" || modality === "CARRIER";
  // Com mais de um texto, eles ficam lado a lado: a janela cabe inteira em 1366x768.
  const sideBySide = current !== null || needsOwnReason;
  const options = processPeopleOptions(people.items);
  const incomplete = !winner || !collector || (third && (!relationship.trim() || !documentReference.trim()))
    || (current !== null && !reason.trim()) || (needsOwnReason && !ownReason.trim());

  async function findPeople() {
    if (search.trim().length < 3) {
      setSearchNote("Escreva ao menos 3 letras ou números.");
      return;
    }
    const request = ++searchRequest.current;
    setSearching(true);
    setSearchNote(null);
    try {
      const result = await searchPartyRegistry(context, search);
      if (request !== searchRequest.current) return;
      const found = result.rows.map(({ party }: PartyRegistrySearchItem) => ({ partyId: party.id, label: [party.displayName ?? "Sem nome", party.document].filter(Boolean).join(" · ") }));
      // Quem já foi escolhido continua na lista, mesmo que a busca nova não o traga.
      setRegistry((before) => [...before.filter((option) => (option.partyId === winnerChoice || option.partyId === collector) && !found.some((item) => item.partyId === option.partyId)), ...found]);
      setSearchNote(found.length === 0 ? "Ninguém encontrado. Cadastre a pessoa em Cadastros e busque de novo." : `${result.total === 1 ? "1 pessoa encontrada" : `${result.total} pessoas encontradas`}. Escolha nas listas acima.`);
    } catch {
      if (request === searchRequest.current) setSearchNote("Não foi possível buscar no cadastro. Tente novamente.");
    } finally {
      if (request === searchRequest.current) setSearching(false);
    }
  }

  function submit() {
    if (incomplete) return;
    onSubmit({
      winnerPartyId: winner,
      collectorPartyId: third ? collector : winner,
      ...(third ? { collectorRelationship: relationship, authorizationDocumentReference: documentReference } : {}),
      ...(modality ? { transportModality: modality } : {}),
      ...(transported ? { transportPlate: plate } : {}),
      ...(transported ? { transportCarrierName: carrier } : {}),
      observation,
      ...(needsOwnReason ? { samePersonReason: ownReason } : {}),
    }, reason);
  }

  return (
    <PickupWindow
      title={current ? "Corrigir a autorização da retirada" : "Autorizar a retirada"}
      submitLabel={current ? "Salvar correção" : "Autorizar retirada"}
      busy={busy}
      submitDisabled={incomplete || people.loading}
      problem={problem}
      onSubmit={submit}
      onClose={onClose}
    >
      {current ? (
        <p className="rp-nota rp-janela__largo">A autorização anterior fica guardada no histórico. Escreva de novo o documento e os dados do transporte.</p>
      ) : null}
      {people.loading ? <div className="rp-janela__largo"><Skeleton lines={2} /></div> : null}
      {people.error || people.denied || people.stale ? (
        <div className="rp-janela__largo">
          <Alert title="Pessoas do processo não atualizadas" tone="warning">
            {people.denied ? "Você não tem acesso às pessoas deste processo. " : "Não foi possível carregar as pessoas deste processo. "}
            {people.denied ? null : <Button type="button" size="sm" variant="secondary" onClick={() => void people.reload()}>Tentar novamente</Button>}
          </Alert>
        </div>
      ) : null}
      {registeredWinner ? (
        <Input label="Arrematante" value={personName(registeredWinner)} readOnly />
      ) : (
        <Select label="Arrematante *" data-foco="" required value={winnerChoice} onChange={(event) => setWinnerChoice(event.target.value)}>
          <option value="">Escolha a pessoa</option>
          <PersonOptions process={options} registry={registry} />
        </Select>
      )}
      <Select label="Quem retira *" data-foco="" required value={collector} onChange={(event) => setCollector(event.target.value)}>
        {current && !current.collectorIsWinner ? <option value="">Escolha a pessoa</option> : null}
        <option value={WINNER_HIMSELF}>O próprio arrematante</option>
        <PersonOptions process={options.filter((option) => option.partyId !== winner)} registry={registry.filter((option) => option.partyId !== winner)} />
      </Select>
      <Select label="Como sai do pátio" value={modality} onChange={(event) => setModality(event.target.value as AuctionPickupModality | "")}>
        <option value="">Não informado</option>
        {(Object.keys(MODALITY_LABELS) as AuctionPickupModality[]).map((key) => <option key={key} value={key}>{MODALITY_LABELS[key]}</option>)}
      </Select>
      {canSearch ? (
        <div className="rp-janela__largo ondas-auctionpickuppanel-1" >
          <div style={{ flex: 1 }}>
            <Input
              label="Pessoa fora das listas? Busque no cadastro"
              placeholder="Nome ou documento"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                void findPeople();
              }}
            />
          </div>
          <Button type="button" variant="secondary" className="ui-button ui-button--secondary ui-button--md ondas-auctionpickuppanel-6"  onClick={() => void findPeople()} disabled={searching}>
            <Search size={15} aria-hidden /> {searching ? "Buscando…" : "Buscar"}
          </Button>
        </div>
      ) : null}
      {searchNote ? <p className="rp-nota rp-janela__largo" role="status">{searchNote}</p> : null}
      {third ? (
        <>
          <Input label="Relação com o arrematante *" required maxLength={120} placeholder="Ex.: procurador, funcionário" value={relationship} onChange={(event) => setRelationship(event.target.value)} />
          <Input label="Documento da autorização *" required maxLength={120} placeholder="Ex.: procuração nº 123" value={documentReference} onChange={(event) => setDocumentReference(event.target.value)} />
        </>
      ) : null}
      {transported ? (
        <>
          <Input label="Placa do transporte" maxLength={10} value={plate} onChange={(event) => setPlate(event.target.value.toUpperCase())} />
          <Input label="Transportadora" maxLength={120} value={carrier} onChange={(event) => setCarrier(event.target.value)} />
        </>
      ) : null}
      <TextArea label="Observação" wide={!sideBySide} value={observation} onChange={(event) => setObservation(event.target.value)} />
      {current ? <TextArea label="Motivo da correção *" wide={false} required value={reason} onChange={(event) => setReason(event.target.value)} /> : null}
      {needsOwnReason ? <OwnReason wide={false} value={ownReason} onChange={setOwnReason} /> : null}
    </PickupWindow>
  );
}

function OwnReason({ value, onChange, wide }: { readonly wide?: boolean; readonly value: string; readonly onChange: (value: string) => void }) {
  return <TextArea label="Você registrou este arremate. Motivo de agir sozinho *" wide={wide} required value={value} onChange={(event) => onChange(event.target.value)} />;
}

function RecordWindow({ needsOwnReason, summary, busy, problem, onClose, onSubmit }: {
  readonly needsOwnReason: boolean;
  readonly summary: ReactNode;
  readonly busy: boolean;
  readonly problem: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (ownReason: string) => void;
}) {
  const [checked, setChecked] = useState(false);
  const [ownReason, setOwnReason] = useState("");
  return (
    <PickupWindow title="Registrar a retirada" submitLabel="Confirmar retirada" busy={busy} submitDisabled={!checked || (needsOwnReason && !ownReason.trim())} problem={problem} onClose={onClose} onSubmit={() => onSubmit(ownReason)}>
      <div className="rp-janela__largo">{summary}</div>
      <div className="rp-janela__largo">
        <Alert title="A saída encerra a guarda do veículo" tone="warning">
          Antes de confirmar, veja se a liquidação do valor arrematado já foi distribuída. Depois da saída, ela não pode mais ser feita.
        </Alert>
      </div>
      <label className="ui-checkbox rp-janela__largo ondas-auctionpickuppanel-2" >
        <input type="checkbox" data-foco="" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        <span>Conferi o documento de quem está retirando o veículo.</span>
      </label>
      {needsOwnReason ? <OwnReason value={ownReason} onChange={setOwnReason} /> : null}
    </PickupWindow>
  );
}

function HoldWindow({ busy, problem, onClose, onSubmit }: { readonly busy: boolean; readonly problem: string | null; readonly onClose: () => void; readonly onSubmit: (foundation: string) => void }) {
  const [foundation, setFoundation] = useState("");
  return (
    <PickupWindow title="Registrar ordem judicial" submitLabel="Registrar ordem" danger busy={busy} submitDisabled={!foundation.trim()} problem={problem} onClose={onClose} onSubmit={() => onSubmit(foundation)}>
      <p className="rp-nota rp-janela__largo">A venda fica como está. O veículo não sai do pátio até o levantamento da ordem.</p>
      <TextArea label="Fundamento da ordem *" data-foco="" required maxLength={2000} rows={3} placeholder="Ex.: número do processo, vara e data" value={foundation} onChange={(event) => setFoundation(event.target.value)} />
    </PickupWindow>
  );
}

function ReleaseWindow({ busy, problem, onClose, onSubmit }: { readonly busy: boolean; readonly problem: string | null; readonly onClose: () => void; readonly onSubmit: (reason: string, documentReference: string) => void }) {
  const [reason, setReason] = useState("");
  const [documentReference, setDocumentReference] = useState("");
  return (
    <PickupWindow title="Levantar ordem judicial" submitLabel="Levantar ordem" busy={busy} submitDisabled={!reason.trim() || !documentReference.trim()} problem={problem} onClose={onClose} onSubmit={() => onSubmit(reason, documentReference)}>
      <TextArea label="Motivo do levantamento *" data-foco="" required maxLength={2000} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
      <div className="rp-janela__largo">
        <Input label="Documento que levanta a ordem *" required maxLength={280} placeholder="Ex.: ofício nº 45/2026" value={documentReference} onChange={(event) => setDocumentReference(event.target.value)} />
      </div>
    </PickupWindow>
  );
}

function AuthorizationSummary({ authorization, people }: { readonly authorization: AuctionPickupAuthorization; readonly people: readonly ProcessPartyDto[] }) {
  const winner = onlyActive(people, "AUCTION_WINNER");
  const recipient = onlyActive(people, "RECIPIENT");
  const collector = authorization.collectorIsWinner
    ? "O próprio arrematante"
    : [recipient ? personName(recipient) : null, authorization.collectorRelationship].filter(Boolean).join(" · ") || "Outra pessoa";
  const { modality, plate, hasCarrier } = authorization.transport;
  const transport = [modality ? MODALITY_LABELS[modality] : "Não informado", plate ? `placa ${plate}` : null, hasCarrier ? "transportadora informada" : null].filter(Boolean).join(" · ");
  return (
    <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
      <div className="pat-ab-detail-col">
        <DetailProp label="Arrematante">{winner ? personName(winner) : "—"}</DetailProp>
        <DetailProp label="Quem retira">{collector}</DetailProp>
        {authorization.collectorIsWinner ? null : <DetailProp label="Documento da autorização">{authorization.hasAuthorizationDocument ? "Informado" : "Não informado"}</DetailProp>}
      </div>
      <div className="pat-ab-detail-col">
        <DetailProp label="Autorizada em">{formatDateTime(authorization.authorizedAt)}</DetailProp>
        <DetailProp label="Transporte">{transport}</DetailProp>
        {authorization.version > 1 ? <DetailProp label="Versão">{`${authorization.version}ª, corrigida`}</DetailProp> : null}
      </div>
    </div>
  );
}

function AuctionCommitmentTerms({ context, processId }: { readonly context: AuctionApiContext; readonly processId: string }) {
  const [load, setLoad] = useState<
    | { readonly status: "loading" | "error" | "forbidden" }
    | { readonly status: "ready"; readonly documents: readonly AuctionDocumentRef[] }
  >({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<AuctionDocumentRef | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });
    listAuctionCommitmentTerms(context, processId).then(
      (documents) => { if (!cancelled) setLoad({ status: "ready", documents }); },
      (error: unknown) => { if (!cancelled) setLoad({ status: error instanceof AuctionDocumentError && error.status === 403 ? "forbidden" : "error" }); },
    );
    return () => { cancelled = true; };
  }, [context, processId, attempt]);

  return (
    <div>
      {load.status === "loading" ? <div role="status" aria-label="Carregando os termos de compromisso"><Skeleton lines={1} /></div> : null}
      {load.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não pode consultar os termos deste processo." /> : null}
      {load.status === "error" ? <Alert title="Não foi possível carregar os termos" tone="danger"><Button type="button" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>Tentar de novo</Button></Alert> : null}
      {load.status === "ready" && load.documents.length === 0 ? <p>Nenhum termo de compromisso emitido.</p> : null}
      {load.status === "ready" ? load.documents.map((document, index) => (
        <Button key={`${document.documentId}:${document.version}`} type="button" variant="secondary" onClick={() => setSelected(document)}>
          Termo de compromisso{load.documents.length > 1 ? ` ${index + 1} · versão ${document.version}` : ""}
        </Button>
      )) : null}
      {selected ? <AuctionTermPreviewDialog key={`${selected.documentId}:${selected.version}`} context={context} document={selected} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}

export function AuctionPickupPanel({ process, auction, activeHold, context, onChanged }: {
  readonly process: ProcessDetail;
  readonly auction: AuctionView;
  /** Ordem judicial ativa, derivada dos eventos da custódia que a ficha já lê. */
  readonly activeHold: ActiveHold | null;
  readonly context: AuctionApiContext;
  readonly onChanged: () => Promise<void>;
}) {
  const { can, permissions } = usePermissions();
  const people = useProcessPeople(context, process.id);
  const [dialog, setDialog] = useState<PickupDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const running = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const pickupOpenerRef = useRef<HTMLButtonElement | null>(null);

  const pickupState = { authorization: auction.pickupAuthorization ?? null, pickup: auction.pickup ?? null, hasActiveCourtOrder: activeHold !== null };
  const { authorization, pickup } = pickupState;
  const blockedByCourt = pickupState.hasActiveCourtOrder;
  const canOperate = can("auction:pickup") && can("impound:transition") && Boolean(auction.saleWinner) && auction.saleWinner?.blockedForReader !== true;
  // Estas duas chaves nascem bloqueadas até para o administrador: valem só se estiverem escritas na sessão.
  const canReplace = canOperate && permissions.includes("auction:pickup_authorization_revoke") && auction.pickupReplacementBlockedForReader === false;
  const canHold = permissions.includes("impound:hold");
  const canPickup = canOperate && !blockedByCourt;
  const needsOwnReason = auction.samePersonExceptionAvailable === true || problem?.reason === "same_person_reason_required";

  function openDialog(event: MouseEvent<HTMLButtonElement>, next: PickupDialog) {
    pickupOpenerRef.current = event.currentTarget;
    setProblem(null);
    setNotice(null);
    setDialog(next);
  }

  function closeDialog() {
    setProblem(null);
    setDialog(null);
    pickupOpenerRef.current?.focus();
  }

  const run = (done: string): RunAction => (action) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem((before) => (before?.reason === "same_person_reason_required" ? before : null));
    void (async () => {
      try {
        await action();
        setDialog(null);
        setProblem(null);
        setNotice(done);
        // O botão que abriu a janela some com a situação nova: o foco vai para o cartão.
        panelRef.current?.focus();
      } catch (error) {
        setProblem(describeProblem(error));
      }
      // Vale nos dois casos: depois de uma recusa, a situação pode ter mudado por outra pessoa.
      try {
        await Promise.all([onChanged(), people.reload()]);
      } finally {
        running.current = false;
        setBusy(false);
      }
    })();
  };

  const summary = authorization ? <AuthorizationSummary authorization={authorization} people={people.items} /> : null;

  return (
    <div ref={panelRef} tabIndex={-1} data-painel="retirada-arrematante">
      <Card title="Retirada pelo arrematante">
        <div className="ondas-auctionpickuppanel-3" >
          {notice ? <div role="status"><Alert title={notice} tone="info">{pickup ? "O veículo saiu do pátio." : "A situação abaixo já está atualizada."}</Alert></div> : null}

          {pickup ? (
            <Alert title="Retirado pelo arrematante" tone="info">Saída registrada em {formatDateTime(pickup.pickedUpAt)}.</Alert>
          ) : (
            <p className="ondas-auctionpickuppanel-4" >
              <Gavel size={14} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} />
              {authorization ? "Retirada autorizada. " : "Venda consumada. "}
              {canOperate
                ? authorization ? "Confira o documento de quem veio buscar e registre a saída." : "Autorize quem vai retirar o veículo; a saída é registrada depois, na entrega."
                : authorization ? "A saída ainda não foi registrada." : "A retirada ainda não foi autorizada."}
            </p>
          )}

          {!pickup && blockedByCourt && activeHold ? (
            <Alert title="Ordem judicial ativa" tone="danger">
              Registrada em {formatDateTime(activeHold.since)}. O veículo não pode sair do pátio até o levantamento.
            </Alert>
          ) : null}

          {authorization && authorization.restrictionLabels.length > 0 ? (
            <Alert title="Restrições na data da autorização" tone="warning">
              {authorization.restrictionLabels.join(", ")}.{pickup ? "" : " Não impedem a retirada; avise o arrematante."}
            </Alert>
          ) : null}

          {summary}
          {AUCTION_TERM_PERMISSIONS.every((permission) => can(permission)) ? (
            <AuctionCommitmentTerms key={`${context.tenantId ?? ""}:${context.branchId ?? ""}:${process.id}`} context={context} processId={process.id} />
          ) : null}
          {!pickup && !auction.saleWinner ? <Alert title="Confirme o arrematante" tone="warning">Informe ou confira a pessoa do arrematante antes de autorizar ou registrar a retirada.</Alert> : null}
          {!pickup && auction.saleWinner?.blockedForReader ? <Alert title="Outra pessoa deve autorizar a retirada" tone="info">Você registrou o arrematante vigente. Peça a outra pessoa para conferir a autorização e registrar a saída.</Alert> : null}

          {!pickup && (canOperate || canHold) ? (
            <div className="ondas-auctionpickuppanel-5" >
              {canOperate && !authorization ? (
                <Button type="button" className="ui-button ui-button--primary ui-button--md ondas-auctionpickuppanel-6"  disabled={busy} onClick={(event) => openDialog(event, "authorize")}>
                  <ShieldCheck size={15} aria-hidden /> Autorizar retirada
                </Button>
              ) : null}
              {canOperate && authorization ? (
                <Button type="button" className="ui-button ui-button--primary ui-button--md ondas-auctionpickuppanel-6"  disabled={!canPickup || busy} onClick={(event) => openDialog(event, "record")}>
                  <LogOut size={15} aria-hidden /> Registrar retirada
                </Button>
              ) : null}
              {canReplace && authorization ? (
                <Button type="button" variant="secondary" className="ui-button ui-button--secondary ui-button--md ondas-auctionpickuppanel-6"  disabled={busy} onClick={(event) => openDialog(event, "replace")}>
                  <PencilLine size={15} aria-hidden /> Corrigir autorização
                </Button>
              ) : null}
              {canHold ? (
                <Button type="button" variant="secondary" className="ui-button ui-button--secondary ui-button--md ondas-auctionpickuppanel-6"  disabled={busy} onClick={(event) => openDialog(event, blockedByCourt ? "release" : "hold")}>
                  <Scale size={15} aria-hidden /> {blockedByCourt ? "Levantar ordem judicial" : "Registrar ordem judicial"}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>

      {dialog === "authorize" || (dialog === "replace" && authorization) ? (
        <AuthorizationWindow
          key={dialog}
          current={dialog === "replace" ? authorization : null}
          people={people}
          canSearch={can("parties:read")}
          needsOwnReason={needsOwnReason}
          busy={busy}
          problem={problem?.text ?? null}
          context={context}
          onClose={closeDialog}
          onSubmit={(input, reason) =>
            dialog === "replace" && authorization
              ? run("Autorização corrigida")(() => replaceAuctionPickupAuthorization(context, process.id, authorization.id, { ...input, reason }))
              : run("Retirada autorizada")(() => authorizeAuctionPickup(context, process.id, input))
          }
        />
      ) : null}
      {dialog === "record" ? (
        <RecordWindow
          needsOwnReason={needsOwnReason}
          summary={summary}
          busy={busy}
          problem={problem?.text ?? null}
          onClose={closeDialog}
          onSubmit={(ownReason) => run("Retirada registrada")(() => recordAuctionPickup(context, process.id, needsOwnReason ? ownReason : undefined))}
        />
      ) : null}
      {dialog === "hold" ? (
        <HoldWindow busy={busy} problem={problem?.text ?? null} onClose={closeDialog} onSubmit={(foundation) => run("Ordem judicial registrada")(() => holdProcess(context, process.id, { foundation }))} />
      ) : null}
      {dialog === "release" ? (
        <ReleaseWindow
          busy={busy}
          problem={problem?.text ?? null}
          onClose={closeDialog}
          onSubmit={(reason, documentReference) => run("Ordem judicial levantada")(() => releaseProcessHold(context, process.id, { reason, documentReference }))}
        />
      ) : null}
    </div>
  );
}

export default AuctionPickupPanel;
