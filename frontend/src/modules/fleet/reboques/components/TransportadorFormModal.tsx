import { useState, type FormEvent } from "react";

import { StatePanel } from "../../../../components/patterns";
import { Button, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { createTransportador } from "../reboques.service";
import type { ReboquesApiContext, TransportadorCreatePayload, TransportadorOption } from "../reboques.types";

// B-FECHA-BOLETO-TRANSPORTE (F5b) — "Novo transportador". O servidor exige documento, telefone e e-mail e confere o
// documento; a tela não repete a regra, só diz em português o que foi recusado. Pop-up em paisagem.

type Props = {
  readonly context: ReboquesApiContext;
  readonly onClose: () => void;
  readonly onCreated: (created: TransportadorOption) => void;
};

const REASON_TEXT: Record<string, string> = {
  duplicate_document: "Já existe uma pessoa com este documento. Escolha-a na lista de transportadores ou fale com quem cuida de Pessoas.",
  document: "Confira o documento: informe só os números de um documento válido.",
  contacts: "Informe um telefone e um e-mail válidos.",
};

function describe(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.reason && REASON_TEXT[cause.reason]) return REASON_TEXT[cause.reason];
    if (cause.reason?.startsWith("contacts")) return REASON_TEXT.contacts;
    if (cause.status === 403) return "Seu perfil não pode cadastrar transportadores.";
  }
  return "Não foi possível salvar o transportador. Confira os dados e tente novamente.";
}

export function TransportadorFormModal({ context, onClose, onCreated }: Props) {
  const [name, setName] = useState("");
  const [documentType, setDocumentType] = useState<TransportadorCreatePayload["documentType"]>("CPF");
  const [documentValue, setDocumentValue] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const digits = documentValue.replace(/\D/g, "");
    if (!name.trim() || !digits || !phone.trim() || !email.trim()) {
      setError("Informe nome, documento, telefone e e-mail.");
      return;
    }
    setSaving(true);
    try {
      const created = await createTransportador(context, { name: name.trim(), documentType, document: digits, phone: phone.trim(), email: email.trim() });
      if (!created) throw new Error("empty");
      onCreated(created);
    } catch (cause) {
      setError(describe(cause));
      setSaving(false);
    }
  }

  return (
    <Modal size="lg" open title="Novo transportador" onClose={() => { if (!saving) onClose(); }}>
      <form onSubmit={submit} noValidate className="page-stack">
        {error ? (
          <StatePanel embedded tone="error" title="Não foi possível salvar" detail={error} />
        ) : null}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-16)", alignItems: "start" }}>
          <Input id="transporter-name" label="Nome *" value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
          <Select id="transporter-document-type" label="Tipo de documento *" value={documentType} onChange={(event) => setDocumentType(event.target.value as typeof documentType)}>
            <option value="CPF">CPF</option>
            <option value="CNPJ">CNPJ</option>
            <option value="FOREIGN">Documento estrangeiro</option>
          </Select>
          <Input id="transporter-document" label="Documento *" helper="Informe apenas os números." value={documentValue} autoComplete="off" onChange={(event) => setDocumentValue(event.target.value)} />
          <Input id="transporter-phone" label="Telefone *" inputMode="tel" value={phone} autoComplete="off" onChange={(event) => setPhone(event.target.value)} />
          <Input id="transporter-email" label="E-mail *" type="email" value={email} autoComplete="off" onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div className="pat-ab-detail-actions">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" disabled={saving}>{saving ? "Salvando…" : "Salvar transportador"}</Button>
        </div>
      </form>
    </Modal>
  );
}
