import { useState } from "react";
import type { ReactNode } from "react";

import { Modal } from "../../../../components/ui";
import { formatDateBr } from "./views/leiloes.shared";
import type {
  AuctionClassification,
  AuctionEventListItem,
  AuctionEventSummary,
  CancelAuctionEventInput,
  CreateAuctionEventInput,
  UpdateAuctionEventInput,
} from "../auction.types";
import { newActionId } from "../../../../lib/action-id";

// B-LEG-M06-01 (01c) — as três janelas de ação do leilão (sobre o componente `Modal`): Novo leilão, Corrigir
// dados (pede motivo quando o lote já está preparado) e Cancelar (perigo, exige motivo). A UI NÃO decide a regra: manda o `expectedVersion` e
// delega o 409/403 ao backend (o contêiner traduz o erro). Sem hex — os campos usam tokens no `app.css`.
// Cada janela é REMONTADA pelo contêiner (prop `key`), então o estado inicial nasce dos dados do leilão, sem efeito.
// "Incluir veículos" (com o saldo na data) mora em `components/IncluirVeiculosModal.tsx`.

type BranchOption = AuctionEventSummary["branches"][number];

const CLASSES: readonly { readonly value: AuctionClassification; readonly label: string }[] = [
  { value: "CONSERVED", label: "Conservado" },
  { value: "SCRAP", label: "Sucata" },
  { value: "UNRECOVERABLE", label: "Inservível" },
];

function Field({ label, htmlFor, hint, children, wide = false }: { readonly label: string; readonly htmlFor: string; readonly hint?: string; readonly children: ReactNode; readonly wide?: boolean }) {
  return (
    <label className={wide ? "leiloes-field leiloes-form__campo-largo" : "leiloes-field"} htmlFor={htmlFor}>
      <span className="leiloes-field__label">{label}</span>
      {children}
      {hint ? <span className="leiloes-field__hint">{hint}</span> : null}
    </label>
  );
}

function FormError({ error }: { readonly error: string | null }) {
  if (!error) return null;
  return (
    <p className="leiloes-form__erro" role="alert">
      {error}
    </p>
  );
}

function Footer({ onClose, busy, submitLabel, danger, disabled }: { readonly onClose: () => void; readonly busy: boolean; readonly submitLabel: string; readonly danger?: boolean; readonly disabled?: boolean }) {
  return (
    <div className="leiloes-form__footer">
      <button type="button" className="pat-btn" onClick={onClose} disabled={busy}>
        Fechar
      </button>
      <button type="submit" className={danger ? "pat-btn pat-btn--perigo" : "pat-btn pat-btn--primary"} disabled={busy || disabled}>
        {busy ? "Salvando…" : submitLabel}
      </button>
    </div>
  );
}

function BranchSelect({ id, value, onChange, branches, emptyLabel }: { readonly id: string; readonly value: string; readonly onChange: (value: string) => void; readonly branches: readonly BranchOption[]; readonly emptyLabel: string }) {
  return (
    <select id={id} value={value} required={id === "leilao-filial"} onChange={(event) => onChange(event.target.value)}>
      <option value="">{emptyLabel}</option>
      {branches.map((branch) => (
        <option key={branch.id ?? branch.name ?? ""} value={branch.id ?? ""}>
          {branch.name ?? "Filial"}
        </option>
      ))}
    </select>
  );
}

function ClassSelect({ id, value, onChange }: { readonly id: string; readonly value: AuctionClassification | ""; readonly onChange: (value: AuctionClassification | "") => void }) {
  return (
    <select id={id} value={value} onChange={(event) => onChange(event.target.value as AuctionClassification | "")}>
      <option value="">A definir</option>
      {CLASSES.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  );
}

// ─────────────────────────────── Novo leilão ───────────────────────────────

export function LeilaoCadastroModal({ open, branches, busy, error, onClose, onSubmit }: { readonly open: boolean; readonly branches: readonly BranchOption[]; readonly busy: boolean; readonly error: string | null; readonly onClose: () => void; readonly onSubmit: (input: CreateAuctionEventInput) => void }) {
  const [name, setName] = useState("");
  const [auctionOn, setAuctionOn] = useState("");
  const [edictOn, setEdictOn] = useState("");
  const [classification, setClassification] = useState<AuctionClassification | "">("");
  const [branchId, setBranchId] = useState(branches.length === 1 ? branches[0]?.id ?? "" : "");
  const [clientActionId] = useState(newActionId);
  const selectedBranch = branches.some((branch) => branch.id === branchId) ? branchId : branches.length === 1 ? branches[0]?.id ?? "" : "";
  const canSubmit = name.trim().length > 0 && auctionOn.length > 0 && edictOn.length > 0 && selectedBranch.length > 0;
  return (
    <Modal title="Novo leilão" open={open} onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-cadastro-janela"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          onSubmit({ name: name.trim(), auctionOn, edictOn, classification: classification || null, branchId: selectedBranch, clientActionId });
        }}
      >
        <div className="leiloes-form__grade-janela">
          <Field wide label="Nome do leilão" htmlFor="leilao-nome">
            <input id="leilao-nome" value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required />
          </Field>
          <Field label="Data do leilão" htmlFor="leilao-data">
            <input id="leilao-data" type="date" value={auctionOn} onChange={(event) => setAuctionOn(event.target.value)} required />
          </Field>
          <Field label="Data do edital" htmlFor="leilao-edital" hint="obrigatória; informe a data de publicação">
            <input id="leilao-edital" type="date" value={edictOn} onChange={(event) => setEdictOn(event.target.value)} required />
          </Field>
          <Field label="Classificação" htmlFor="leilao-classe" hint="defina antes de preparar o lote">
            <ClassSelect id="leilao-classe" value={classification} onChange={setClassification} />
          </Field>
          <Field label="Filial" htmlFor="leilao-filial" hint={branches.length ? "obrigatória" : "Nenhuma filial disponível para escrita. Peça ao administrador para conferir seu alcance."}>
              <BranchSelect id="leilao-filial" value={selectedBranch} onChange={setBranchId} branches={branches} emptyLabel="Escolha a filial" />
            </Field>
        </div>
        <FormError error={error} />
        <Footer onClose={onClose} busy={busy} submitLabel="Cadastrar leilão" disabled={!canSubmit} />
      </form>
    </Modal>
  );
}

// ─────────────────────────────── Corrigir dados ───────────────────────────────

export function LeilaoCorrigirModal({ open, event, branches, busy, error, onClose, onSubmit }: { readonly open: boolean; readonly event: AuctionEventListItem; readonly branches: readonly BranchOption[]; readonly busy: boolean; readonly error: string | null; readonly onClose: () => void; readonly onSubmit: (input: UpdateAuctionEventInput) => void }) {
  const [name, setName] = useState(event.name);
  const [auctionOn, setAuctionOn] = useState(event.auctionOn);
  const [edictOn, setEdictOn] = useState(event.edictOn ?? "");
  const [classification, setClassification] = useState<AuctionClassification | "">(event.classification ?? "");
  const [branchId, setBranchId] = useState("");
  const [reason, setReason] = useState("");
  const published = event.status === "PUBLISHED";
  const canSubmit = name.trim().length > 0 && auctionOn.length > 0 && (!published || reason.trim().length > 0);
  return (
    <Modal title="Corrigir dados do leilão" open={open} onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-cadastro-janela"
        onSubmit={(formEvent) => {
          formEvent.preventDefault();
          if (!canSubmit) return;
          onSubmit({ expectedVersion: event.version, name: name.trim(), auctionOn, edictOn: edictOn || null, classification: classification || null, branchId: branchId || undefined, reason: reason.trim() || undefined });
        }}
      >
        <div className="leiloes-form__grade-janela">
          <Field wide label="Nome do leilão" htmlFor="corrigir-nome">
            <input id="corrigir-nome" value={name} onChange={(formEvent) => setName(formEvent.target.value)} maxLength={160} required />
          </Field>
          <Field label="Data do leilão" htmlFor="corrigir-data">
            <input id="corrigir-data" type="date" value={auctionOn} onChange={(formEvent) => setAuctionOn(formEvent.target.value)} required />
          </Field>
          <Field label="Data do edital" htmlFor="corrigir-edital">
            <input id="corrigir-edital" type="date" value={edictOn} onChange={(formEvent) => setEdictOn(formEvent.target.value)} />
          </Field>
          <Field label="Classificação" htmlFor="corrigir-classe">
            <ClassSelect id="corrigir-classe" value={classification} onChange={setClassification} />
          </Field>
          {branches.length > 0 ? (
            <Field label="Filial" htmlFor="corrigir-filial" hint="deixe em branco para manter">
              <BranchSelect id="corrigir-filial" value={branchId} onChange={setBranchId} branches={branches} emptyLabel="Manter" />
            </Field>
            ) : null}
          {published ? (
            <Field wide label="Motivo da correção" htmlFor="corrigir-motivo" hint="o lote já está preparado; o motivo fica no histórico">
              <textarea id="corrigir-motivo" value={reason} onChange={(formEvent) => setReason(formEvent.target.value)} rows={2} maxLength={240} required />
            </Field>
          ) : null}
        </div>
        <FormError error={error} />
        <Footer onClose={onClose} busy={busy} submitLabel="Salvar correção" disabled={!canSubmit} />
      </form>
    </Modal>
  );
}

// ─────────────────────────────── Cancelar ───────────────────────────────

export function LeilaoCancelarModal({ open, event, busy, error, onClose, onSubmit }: { readonly open: boolean; readonly event: AuctionEventListItem; readonly busy: boolean; readonly error: string | null; readonly onClose: () => void; readonly onSubmit: (input: CancelAuctionEventInput) => void }) {
  const [reason, setReason] = useState("");
  const canSubmit = reason.trim().length > 0;
  return (
    <Modal title="Cancelar leilão" open={open} onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-cadastro-janela"
        onSubmit={(formEvent) => {
          formEvent.preventDefault();
          if (!canSubmit) return;
          onSubmit({ expectedVersion: event.version, reason: reason.trim() });
        }}
      >
        <div className="leiloes-form__grade-janela">
          <dl className="leiloes-cancelamento__resumo">
            <dt>Leilão</dt>
            <dd>{event.name}</dd>
            <dt>Data do leilão</dt>
            <dd>{formatDateBr(event.auctionOn)}</dd>
          </dl>
          <Field wide label="Motivo do cancelamento" htmlFor="cancelar-motivo">
            <textarea id="cancelar-motivo" value={reason} onChange={(formEvent) => setReason(formEvent.target.value)} rows={3} maxLength={240} required />
          </Field>
        </div>
        <p className="leiloes-form__aviso">
          O histórico e os veículos ficam guardados. Uma venda efetiva impede o cancelamento.
        </p>
        <FormError error={error} />
        <Footer onClose={onClose} busy={busy} submitLabel="Cancelar o leilão" danger disabled={!canSubmit} />
      </form>
    </Modal>
  );
}
