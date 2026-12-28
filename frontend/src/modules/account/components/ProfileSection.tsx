// B-CONFIGURACOES-USUARIO (F4) — "Meu perfil": foto, apelido e os dados que só quem administra usuários corrige.
import { Camera, FileText, Trash2 } from "lucide-react";
import { useCallback, useRef, useState, type ChangeEvent } from "react";

import { initialsOf } from "../../../components/patterns";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ApiError } from "../../../services/api/client";
import { PHOTO_MAX_SOURCE_BYTES, PHOTO_SOURCE_TYPES, photoErrorMessage } from "../account.labels";
import { announceAccountChanged, getAccountPhone, getOwnSignatureStatus, removeAccountPhoto, uploadAccountPhoto, type AccountContext, type AccountData } from "../account.service";
import { useBlock } from "../useBlock";
import { BlockState } from "./BlockState";
import { PhotoCropModal } from "./PhotoCropModal";

/** A chave que o servidor pede para emitir termo e para ler a assinatura. */
const ISSUE_TERM_PERMISSION = "release:process";
const noPhone = async () => ({ phone: null });
const noSignature = async () => null;

export type ProfileSectionProps = {
  readonly account: AccountData;
  readonly photoUrl: string | null;
  readonly context: AccountContext;
  readonly roleLabel: string;
  /** O console da plataforma não tem pátios, cadastro de profissional nem termo. */
  readonly tenantScope: boolean;
  readonly userId: string;
  readonly nickname: string;
  readonly nicknameError: string | null;
  readonly onNicknameChange: (value: string) => void;
};

export function yardsText(access: AccountData["access"]): string {
  if (access.organizationWide) return "Todos os pátios da organização";
  const names = access.yards.map((yard) => yard.name);
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`;
}

export function ProfileSection({ account, photoUrl, context, roleLabel, tenantScope, userId, nickname, nicknameError, onNicknameChange }: ProfileSectionProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const yards = yardsText(account.access);
  const { permissions } = usePermissions();
  const issuesTerms = tenantScope && permissions.includes(ISSUE_TERM_PERMISSION);
  const phone = useBlock(context, tenantScope ? getAccountPhone : noPhone);
  const loadSignature = useCallback((current: AccountContext) => getOwnSignatureStatus(current, userId), [userId]);
  const signature = useBlock<{ readonly registered: boolean } | null>(context, issuesTerms ? loadSignature : noSignature);

  function closeCrop() {
    if (source) URL.revokeObjectURL(source);
    setSource(null);
  }

  function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!PHOTO_SOURCE_TYPES.includes(file.type)) return setPhotoError(photoErrorMessage("unsupported_media_type"));
    if (file.size > PHOTO_MAX_SOURCE_BYTES) return setPhotoError(photoErrorMessage("file_too_large"));
    setPhotoError(null);
    setSource(URL.createObjectURL(file));
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setPhotoError(null);
    try {
      await action();
      announceAccountChanged();
    } catch (error) {
      setPhotoError(photoErrorMessage(error instanceof ApiError ? error.reason : undefined));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="pat-card" aria-labelledby="cfg-foto">
        <h2 className="cfg__titulo" id="cfg-foto">Foto</h2>
        <p className="cfg__sub">Opcional. Serve para você se reconhecer no menu, e só você a vê.</p>
        <div className="cfg__foto">
          <span className="cfg__retrato">
            {photoUrl ? <img src={photoUrl} alt="Sua foto" /> : <span aria-hidden="true">{initialsOf(account.nickname ?? account.name)}</span>}
          </span>
          <div>
            <div className="cfg__acoes">
              <button type="button" className="pat-btn" disabled={busy} onClick={() => fileRef.current?.click()}>
                <Camera size={16} aria-hidden="true" />
                {account.hasPhoto ? "Trocar foto" : "Escolher foto"}
              </button>
              {account.hasPhoto ? (
                <button type="button" className="pat-btn pat-btn--perigo" disabled={busy} onClick={() => void run(() => removeAccountPhoto(context))}>
                  <Trash2 size={16} aria-hidden="true" />
                  Remover
                </button>
              ) : null}
            </div>
            <p className="cfg__sub">
              JPG ou PNG de até 5 MB. Você recorta antes de guardar.
              {account.hasPhoto ? " Ao remover, sua foto deixa de aparecer." : ""}
            </p>
            {photoError ? <p className="cfg__erro" role="alert">{photoError}</p> : null}
          </div>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png" hidden aria-label="Arquivo da foto" onChange={onFile} />
        </div>
      </section>

      <section className="pat-card" aria-labelledby="cfg-apelido">
        <h2 className="cfg__titulo" id="cfg-apelido">Apelido</h2>
        <p className="cfg__sub">Aparece só no cartão do menu, no lugar do seu nome.</p>
        <label className="ui-field cfg__campo">
          <span className="cfg__rotulo">
            Como quer ser chamado <i>{nickname.length} de 24</i>
          </span>
          <input
            className="ui-input"
            maxLength={24}
            autoComplete="off"
            value={nickname}
            aria-invalid={nicknameError ? true : undefined}
            aria-describedby="cfg-apelido-dica"
            onChange={(event) => onNicknameChange(event.target.value)}
          />
        </label>
        <p id="cfg-apelido-dica" className={nicknameError ? "cfg__erro" : "cfg__sub"} role={nicknameError ? "alert" : undefined}>
          {nicknameError ?? "De 2 a 24 letras. Em branco, aparece o seu nome."}
        </p>
      </section>

      <section className="pat-card" aria-labelledby="cfg-dados">
        <h2 className="cfg__titulo" id="cfg-dados">Seus dados</h2>
        <p className="cfg__sub">Para corrigir algum deles, fale com quem administra os usuários.</p>
        <dl className="cfg__dados">
          <dt>Nome verdadeiro</dt>
          <dd>{account.name}</dd>
          <dt>E-mail</dt>
          <dd>{account.email}</dd>
          <dt>Perfil</dt>
          <dd>{roleLabel}</dd>
          {phone.data?.phone ? (
            <>
              <dt>Telefone</dt>
              <dd>{phone.data.phone}</dd>
            </>
          ) : null}
          {tenantScope && yards ? (
            <>
              <dt>Pátios</dt>
              <dd>{yards}</dd>
            </>
          ) : null}
          {issuesTerms && signature.data ? (
            <>
              <dt>Assinatura para documentos</dt>
              <dd>{signature.data.registered ? "Cadastrada" : "Falta cadastrar. Peça a quem administra os usuários."}</dd>
            </>
          ) : null}
        </dl>
        {phone.failure ? <BlockState block={phone} label="o seu telefone" /> : null}
        {issuesTerms && (signature.failure || !signature.data) ? <BlockState block={signature} label="a situação da sua assinatura" /> : null}
        <p className="cfg__nota">
          <FileText size={16} aria-hidden="true" />
          <span>Recibos, documentos e auditoria usam sempre o seu nome verdadeiro.</span>
        </p>
      </section>

      {source ? (
        <PhotoCropModal
          key={source}
          source={source}
          onCancel={closeCrop}
          onUnreadable={() => {
            closeCrop();
            setPhotoError("Esta imagem não abriu. Escolha outra.");
          }}
          onConfirm={(photo) => {
            closeCrop();
            void run(() => uploadAccountPhoto(context, photo));
          }}
        />
      ) : null}
    </>
  );
}
