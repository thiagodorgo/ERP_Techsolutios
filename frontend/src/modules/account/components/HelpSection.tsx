// B-CONFIGURACOES-USUARIO — "Ajuda": os atalhos que funcionam e as perguntas frequentes da organização (para quem pode
// lê-las). Sem pergunta cadastrada, o bloco não aparece.
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import { usePermissions } from "../../../providers/PermissionProvider";
import { listAccountFaq, type AccountContext } from "../account.service";
import { useBlock } from "../useBlock";
import { BlockState } from "./BlockState";

export function HelpSection({ context, showFaq }: { readonly context: AccountContext; readonly showFaq: boolean }) {
  const { permissions } = usePermissions();
  return (
    <>
      <section className="pat-card" aria-labelledby="cfg-atalhos">
        <h2 className="cfg__titulo" id="cfg-atalhos">Atalhos de teclado</h2>
        <dl className="cfg-atalhos">
          <dt><kbd>Ctrl</kbd> + <kbd>K</kbd></dt>
          <dd>Buscar ou ir para outra tela</dd>
          <dt><kbd>Esc</kbd></dt>
          <dd>Fechar a busca</dd>
        </dl>
      </section>
      {showFaq && permissions.includes("faq:read") ? <Faq context={context} /> : null}
    </>
  );
}

function Faq({ context }: { readonly context: AccountContext }) {
  const faq = useBlock(context, listAccountFaq);
  const [open, setOpen] = useState<string | null>(null);

  // Sem pergunta cadastrada (ou sem acesso), o bloco some.
  if (faq.failure === "forbidden" || (!faq.failure && faq.data?.length === 0)) return null;

  return (
    <section className="pat-card" aria-labelledby="cfg-faq">
      <h2 className="cfg__titulo" id="cfg-faq">Perguntas frequentes</h2>
      <BlockState block={faq} label="as perguntas frequentes" />
      {faq.data ? (
        <ul className="cfg-lista">
          {faq.data.map((item) => {
            const expanded = open === item.id;
            return (
              <li key={item.id}>
                <button type="button" className="cfg-lin cfg-lin--texto" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : item.id)}>
                  <span title={item.subject}>{item.subject}</span>
                  <ChevronDown size={16} aria-hidden="true" className="cfg-lin__seta" />
                </button>
                {expanded ? <p className="cfg-det cfg__texto">{item.answer}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
