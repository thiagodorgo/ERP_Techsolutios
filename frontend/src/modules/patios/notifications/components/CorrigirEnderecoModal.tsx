import { Check } from "lucide-react";
import { useState } from "react";

import { CepAddressFields, type AddressFormValue } from "../../../../components/patterns";
import { Alert, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatInstantDate } from "../notifications.adapter";
import { correctPartyAddress } from "../notifications.service";
import type { NotificationsApiContext } from "../notifications.types";

// B-LEG-M08-05b (T4) — "Corrigir endereço": modal curto com o componente ÚNICO de endereço da biblioteca
// (`CepAddressFields`), gravando pela rota ESTREITA do PR 743 (`PATCH /parties/:partyId/address`), que guarda o endereço
// anterior com a data e nunca toca nome, documento nem outro dado da pessoa. Quem abre: quem tem a permissão da rota
// (`parties:update_address`); o servidor continua sendo quem recusa. As cartas já enviadas seguem com o endereço que
// foi usado nelas (o envio guarda o contato).

type SaveState =
  | { readonly status: "idle" }
  | { readonly status: "saving" }
  | { readonly status: "saved"; readonly unchanged: boolean; readonly validFrom: string | null }
  | { readonly status: "error"; readonly message: string };

const EMPTY: AddressFormValue = { cep: "", logradouro: "", numero: "", complemento: "", bairro: "", cidade: "", uf: "", ibge: "" };

function digits(value: string): string {
  return value.replace(/\D/g, "");
}

/** O que falta para gravar (a mesma régua do servidor: logradouro, cidade, UF de 2 letras e CEP de 8 dígitos). */
export function addressProblem(value: AddressFormValue): string | null {
  if (!value.logradouro.trim()) return "Informe o logradouro.";
  if (!value.cidade.trim()) return "Informe a cidade.";
  if (!/^[A-Z]{2}$/.test(value.uf.trim())) return "Informe a UF com 2 letras.";
  const cep = digits(value.cep);
  if (cep && cep.length !== 8) return "O CEP tem 8 dígitos.";
  return null;
}

function failure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "O seu perfil não pode corrigir endereços.";
    if (error.status === 404) return "A pessoa não foi encontrada. Atualize a tela.";
    if (error.status === 400) return "Confira os campos do endereço e tente de novo.";
    return error.safeMessage;
  }
  return "Não foi possível gravar agora. Tente de novo.";
}

export function CorrigirEnderecoModal({
  context,
  partyId,
  partyLabel,
  currentAddressLine,
  currentSince,
  open,
  onClose,
  onSaved,
}: {
  readonly context: NotificationsApiContext;
  readonly partyId: string;
  readonly partyLabel: string;
  readonly currentAddressLine: string | null;
  readonly currentSince: string | null;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [value, setValue] = useState<AddressFormValue>(EMPTY);
  const [state, setState] = useState<SaveState>({ status: "idle" });
  const problem = addressProblem(value);
  const saving = state.status === "saving";

  const save = async () => {
    if (problem) return;
    setState({ status: "saving" });
    try {
      const result = await correctPartyAddress(context, partyId, {
        street: value.logradouro.trim(),
        number: value.numero.trim(),
        complement: value.complemento.trim(),
        neighborhood: value.bairro.trim(),
        city: value.cidade.trim(),
        state: value.uf.trim(),
        postalCode: digits(value.cep),
        ibgeCode: digits(value.ibge),
        source: "notification_correction",
      });
      setState({ status: "saved", unchanged: result.unchanged, validFrom: result.validFrom });
      if (!result.unchanged) onSaved();
    } catch (error) {
      setState({ status: "error", message: failure(error) });
    }
  };

  return (
    <Modal title="Corrigir endereço" open={open} onClose={onClose}>
      <div className="nt-modal">
        <p className="nt-modal__sub">{partyLabel} · usado nas cartas deste processo</p>
        {state.status === "saved" ? (
          <div className="nt-aviso nt-aviso--ok" role="status">
            {state.unchanged ? (
              <span>O endereço informado é igual ao atual: nada mudou.</span>
            ) : (
              <span>
                <strong>Endereço corrigido.</strong> Endereço anterior guardado em {formatInstantDate(state.validFrom)}. As cartas já
                enviadas continuam com o endereço usado em cada uma. Próximo passo: faça um novo envio.
              </span>
            )}
          </div>
        ) : null}
        <dl className="nt-end-atual">
          <dt>Endereço atual</dt>
          <dd>{currentAddressLine ?? "sem endereço no cadastro"}</dd>
          {currentSince ? (
            <>
              <dt>Desde</dt>
              <dd>{formatInstantDate(currentSince)}</dd>
            </>
          ) : null}
        </dl>
        <CepAddressFields context={context} value={value} onChange={setValue} disabled={saving || state.status === "saved"} />
        <p className="nt-dica">
          O endereço de hoje não é apagado: ele fica guardado com a data, e as cartas já enviadas continuam mostrando o endereço que
          foi usado nelas.
        </p>
        {state.status === "error" ? (
          <div role="alert">
            <Alert title="Endereço não gravado" tone="danger">
              {state.message}
            </Alert>
          </div>
        ) : null}
        <div className="nt-modal__pe">
          <button type="button" className="pat-btn" onClick={onClose} disabled={saving}>
            {state.status === "saved" ? "Fechar" : "Cancelar"}
          </button>
          {state.status === "saved" ? null : (
            <button
              type="button"
              className="pat-btn pat-btn--primary"
              disabled={saving || problem !== null}
              title={problem ?? undefined}
              aria-busy={saving || undefined}
              onClick={() => void save()}
            >
              <Check size={14} aria-hidden="true" />
              Salvar endereço
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
