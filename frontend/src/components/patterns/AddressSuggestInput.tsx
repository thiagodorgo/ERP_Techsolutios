import type { KeyboardEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { Input } from "../ui";
import { ApiError, apiData } from "../../services/api/client";
import { isMockMode } from "../../config/env";
import type { CepApiContext } from "../../modules/registry/geo/cep.types";

// B-MAPA-AWS F7 — campo de endereço com sugestões (GET /geo/address-suggestions). A sugestão só preenche o texto:
// nada é gravado até o formulário salvar, e o campo continua livre para digitar. Resposta de texto, organização ou
// pessoa que já mudaram é descartada.

export const ADDRESS_SUGGEST_MIN_CHARS = 4;
export const ADDRESS_SUGGEST_DEBOUNCE_MS = 300;

type Suggestion = { readonly suggestionId: string; readonly label: string };
type Answer = { readonly suggestions: readonly Suggestion[]; readonly reason?: "disabled" | "daily_cap" | "unavailable" };

const UNAVAILABLE = "Não foi possível sugerir agora. Digite o endereço completo.";

export function addressSuggestNote(answer: Answer): string {
  if (answer.reason === "disabled") return "";
  if (answer.reason === "daily_cap") return "O limite de sugestões de hoje acabou. Digite o endereço completo.";
  if (answer.reason === "unavailable") return UNAVAILABLE;
  return answer.suggestions.length === 0 ? "Nenhum endereço encontrado. Confira o que foi digitado." : "";
}

export function addressSuggestFailureNote(cause: unknown, online: boolean): string {
  if (!online) return "Sem conexão. Digite o endereço completo.";
  if (cause instanceof ApiError && cause.status === 403) return "O seu acesso não inclui sugestões de endereço. Digite o endereço completo.";
  return UNAVAILABLE;
}

export function fetchAddressSuggestions(context: CepApiContext | undefined, query: string, signal?: AbortSignal): Promise<Answer> {
  return apiData<Answer>(`/geo/address-suggestions?q=${encodeURIComponent(query)}`, { ...context, signal });
}

export function AddressSuggestInput({
  context,
  label,
  value,
  onChange,
  suggest = true,
}: {
  /** Falso (acesso sem sugestão de endereço): campo comum, sem consulta, lista nem aviso. */
  readonly suggest?: boolean;
  readonly context?: CepApiContext;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const listId = useId();
  const [items, setItems] = useState<readonly Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  // Só o que a pessoa DIGITOU busca: abrir com endereço pronto, escolher ou preencher pelo CEP não gasta consulta.
  const [typed, setTyped] = useState("");
  const contextRef = useRef(context);
  contextRef.current = context;
  const owner = `${context?.tenantId ?? ""}|${context?.token ?? ""}`;

  function close() {
    setItems([]);
    setActive(-1);
    setNote("");
    setLoading(false);
  }

  useEffect(() => {
    close();
    const query = typed.trim();
    if (!suggest || query.length < ADDRESS_SUGGEST_MIN_CHARS || isMockMode()) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      fetchAddressSuggestions(contextRef.current, query, controller.signal).then(
        (answer) => {
          if (controller.signal.aborted) return;
          setLoading(false);
          setItems(answer.suggestions);
          setNote(addressSuggestNote(answer));
        },
        (cause: unknown) => {
          if (controller.signal.aborted) return;
          setLoading(false);
          setNote(addressSuggestFailureNote(cause, typeof navigator === "undefined" || navigator.onLine !== false));
        },
      );
    }, ADDRESS_SUGGEST_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [typed, owner, suggest]);

  function choose(item: Suggestion) {
    setTyped("");
    close();
    onChange(item.label);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && (items.length > 0 || note)) {
      event.preventDefault();
      event.stopPropagation(); // fecha só a lista, não o pop-up em volta
      setTyped("");
      close();
    } else if (items.length === 0) {
      return;
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current) => (current < 0 && step < 0 ? items.length - 1 : (current + step + items.length) % items.length));
    } else if (event.key === "Enter" && items[active]) {
      event.preventDefault();
      choose(items[active]);
    }
  }

  const open = items.length > 0;
  if (!suggest) return <Input label={label} value={value} onChange={(event) => onChange(event.target.value)} />;
  return (
    <div className="address-suggest">
      <Input
        label={label}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        onChange={(event) => {
          setTyped(event.target.value);
          onChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setTyped("");
          close();
        }}
      />
      <ul id={listId} role="listbox" aria-label={`Sugestões para ${label.toLowerCase()}`} className="address-suggest__list" hidden={!open}>
        {items.map((item, index) => (
          <li
            key={item.suggestionId}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === active}
            className="address-suggest__option"
            // mousedown, não click: o click chegaria depois do blur, com a lista já fechada.
            onMouseDown={(event) => {
              event.preventDefault();
              choose(item);
            }}
          >
            {item.label}
          </li>
        ))}
      </ul>
      <small className="address-suggest__note" role="status">{loading ? "Procurando endereços…" : note}</small>
    </div>
  );
}
