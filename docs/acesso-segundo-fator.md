# Segundo fator de acesso

O segundo fator é o código de 6 números que o aplicativo do celular mostra e que o sistema pede depois da senha.
Serve qualquer aplicativo de códigos: Google Authenticator, Microsoft Authenticator, Authy e outros.

O fluxo de ativação e criação de códigos foi atualizado em 01/01/2027. As referências de linha das demais regras são de 28/12/2026.

## Quem é obrigado

É obrigado quem tem um dos perfis da lista fixa **ou** uma das permissões da lista fixa
(`src/modules/auth/services/second-factor-policy.ts:4-11`). A permissão conta tanto pelo perfil quanto dada só àquela
pessoa (`account-security.service.ts`, `resolveLoginSecondFactor`).

- Perfis (linha 4): `platform_admin`, `super_admin`, `tenant_admin`, `manager`, `finance`.
- Permissões (linhas 5 a 11): `users.manage`, `charging:settle`, `charging:reverse_settlement`, `commissions:approve`,
  `financial_period:close`.

O resultado, aplicando a regra ao catálogo de perfis (`src/modules/core-saas/permissions/catalog.ts`):

| Perfil na tela | Obrigado? | Por quê |
|---|---|---|
| Admin Plataforma, Super Admin | Sim | perfil |
| Administrador | Sim | perfil |
| Gestor Operacional | Sim | perfil |
| Financeiro · geral | Sim | perfil |
| Liberação | Sim | recebe pagamento (`charging:settle`) |
| Supervisor de pátio | Sim | recebe e estorna pagamento |
| Gestor de unidade | Sim | administra usuários, recebe e estorna |
| Gestor de unidade — autoridade | Sim | administra usuários |
| Complemento Gestão de usuários | Sim | administra usuários |
| Financeiro · pátio | Não | |
| Operador Logístico, Operação de Campo, Técnico de Campo, Estoque | Não | |
| Operador de pátio, Consulta, Consulta gerencial | Não | |
| Auditor, Visualizador, Suporte e os demais complementos | Não | |

Quem não é obrigado pode ativar por vontade própria em **Minhas configurações → Segurança**. Depois de ativado, o código
passa a ser pedido em toda entrada, seja qual for o perfil (`second-factor-policy.ts:26`).

O cadastro é **por organização**: quem trabalha em duas cadastra duas vezes e tem duas entradas no aplicativo.

## Primeiro acesso, passo a passo

1. Entre com o e-mail e a senha. Aparece a tela **Proteja sua conta**.
2. No celular, abra o aplicativo de códigos, toque em **+** e leia o QR code da tela.
   A entrada aparece no aplicativo como "Pátio Sul", com o seu e-mail.
3. Digite na tela os 6 números que o aplicativo mostra e confirme.
4. A confirmação conclui o cadastro e entra direto, sem lista nem caixa de confirmação de códigos.

Em **Minhas configurações > Segurança**, a ativação termina na mesma confirmação dos 6 números,
fecha a janela e mostra **Segundo fator ativado**.

Se não der para ler o QR code, use **Não consigo ler o QR**: a tela mostra a chave para copiar para o aplicativo.
A chave tem 32 letras e números e vai **no aplicativo**. No campo da tela entram só os 6 números que o aplicativo mostra.

A tela vale por **5 minutos**. Depois disso, entre de novo: o QR code será outro. Apague do aplicativo a entrada antiga,
que não funciona mais.

Quem troca de organização e ainda não tem cadastro na outra digita a senha antes de ver o QR code
(`src/modules/auth/routes/auth.routes.ts:1060`).

O cadastro só é feito pela web. No aplicativo de campo, quem precisa cadastrar recebe o aviso para usar o portal
(`mobile/flutter_app/lib/features/auth/second_factor_screen.dart`).

## Entradas seguintes

1. Entre com o e-mail e a senha.
2. Digite os 6 números do aplicativo. Vale também no aplicativo de campo.

O código muda a cada 30 segundos. O sistema aceita o atual, o anterior e o seguinte. Na entrada, cada código serve uma vez
só. A confirmação do cadastro não conta como uso: o código digitado nela ainda serve na entrada seguinte, enquanto valer.
Enquanto a sessão continua aberta, ele não é pedido de novo.

### Confiar neste navegador por 30 dias

Na tela do código há uma caixa desmarcada, **Confiar neste navegador por 30 dias**. Marcada, as próximas entradas naquele
navegador pedem só o e-mail e a senha. Vale para todos os perfis.

- São 30 dias fixos a partir da marcação: entrar de novo não renova o prazo. Vencido, o código volta a ser pedido.
- A senha continua obrigatória em toda entrada.
- A confiança é de uma pessoa, em uma organização, em um navegador. Trocar para outra organização pede o código dela.
- Entrar com código de recuperação não cria confiança, nem o primeiro cadastro.
- O aplicativo de campo não tem a opção.
- Em computador de uso compartilhado, não marque: quem souber a senha entra sem o código.

A confiança é cancelada, em todos os navegadores da pessoa naquela organização, quando:

- a senha ou o e-mail muda, por qualquer caminho;
- o segundo fator é redefinido;
- a própria pessoa encerra um acesso ou **os outros acessos** em **Minhas configurações**, ou o gestor encerra um acesso dela;
- a pessoa é desativada, sai do grupo ou se desvincula;
- a organização é suspensa. Reativar não devolve a confiança.

Sair do sistema, a sessão vencer e mudar de perfil ou permissão não cancelam.

## Códigos de recuperação

- A ativação não cria códigos. A resposta mantém `recovery_codes: []` para compatibilidade.
- Sem códigos, **Minhas configurações > Segurança** mostra **Nenhum código de reserva** e **Criar códigos de reserva**.
- A criação é opcional: exige a senha atual **e** um código de 6 números do aplicativo; código de reserva não substitui o aplicativo.
- São 10 por pedido explícito. Cada um vale uma vez.
- Aparecem uma única vez: o sistema guarda só o resumo deles e não consegue mostrá-los de novo.
- Para usar: na tela do código, escolha **Usar um código de recuperação**.
- Quantos restam aparece em **Minhas configurações → Segurança**.
- **Criar novos códigos de reserva** substitui todos os anteriores de uma só vez, mantendo o aplicativo cadastrado.
- Contas que já têm códigos continuam usando-os; esta mudança não apaga códigos existentes.
- Depois de um reinício pelo administrador, o novo cadastro elimina os códigos antigos e começa sem códigos de reserva.
- A tela pública de entrada mantém **Usar um código de recuperação**: o desafio não revela a quantidade de códigos disponíveis.
- Quem perder o celular sem ter criado códigos depende da redefinição por outro administrador. Não há envio por e-mail.

## Tentativas, bloqueios e prazos

| O quê | Valor | Onde |
|---|---|---|
| Tela do código ou do cadastro | 5 minutos, um uso | `account-security.service.ts:37` |
| Códigos errados na entrada | no 5º, bloqueio de 15 minutos | `anonymous-login.constants.ts:22-23` |
| Pedidos por endereço de internet | 30, repostos a cada 5 minutos | `anonymous-login.constants.ts:35` |

- O contador de erros só zera quando a pessoa acerta ou quando o segundo fator é redefinido. Passados os 15 minutos,
  **um** erro novo já bloqueia por mais 15.
- Código de recuperação errado conta igual.
- No cadastro, código errado não bloqueia a pessoa. Valem o prazo da tela e o limite por endereço.
- O limite por endereço é dividido entre a senha e o segundo fator e é contado por servidor.
- Trocar ou recuperar a senha fecha a tela do código que estiver aberta. O cadastro do segundo fator continua valendo.

## Celular perdido ou trocado

**Ainda com o celular antigo e trocando de aparelho:** transfira as contas pelo próprio aplicativo de códigos, se ele
tiver essa função. O sistema não tem tela para trocar de aparelho sozinho.

**Sem o celular, com um código de recuperação:** entre com ele e peça a quem administra os usuários para redefinir o seu
segundo fator. A redefinição encerra as suas sessões e o cadastro novo é feito na entrada seguinte.

**Sem o celular e sem os códigos:** só com a redefinição por outra pessoa. "Esqueci minha senha" não ajuda: troca a senha e
mantém o segundo fator.

Ninguém redefine o próprio segundo fator (`identity-link.service.ts:1040`). O administrador que perde o celular precisa de
outro administrador.

## Como redefinir o de outra pessoa

1. Confirme por outro meio que o pedido é mesmo da pessoa.
2. Em **Usuários**, abra a pessoa em **Editar usuário** e use **Redefinir 2º fator**.
3. Confirme. A tela mostra quantos cadastros foram anulados, quantas sessões foram encerradas e quantos pátios foram atingidos.
4. Avise a pessoa para apagar a entrada antiga do aplicativo. Se for obrigada, ela cadastra de novo na próxima entrada.

A permissão é `users.manage` (`auth.routes.ts:1317-1335`). Além dela:

- o Administrador e a plataforma alcançam os usuários da organização; os outros, só quem está abaixo deles na hierarquia;
- quem tem perfil de plataforma não é redefinido por aqui;
- o gestor de um grupo de organizações só é redefinido pela plataforma;
- a pessoa precisa estar ativa;
- conta ligada a outra organização fora do grupo é recusada;
- em organizações do mesmo grupo, a redefinição vale para todos os pátios da pessoa.

A redefinição anula o cadastro, os códigos de recuperação e as telas abertas, encerra as sessões e fica registrada na
auditoria (`user.second_factor_reset`).

## O que o servidor guarda

| Dado | Como fica no banco |
|---|---|
| Chave do aplicativo | cifrada (AES-256-GCM), em `mfa_enrollments` |
| Códigos de recuperação | só o resumo SHA-256, em `mfa_recovery_codes` |
| Passe da tela de 5 minutos | só o resumo SHA-256, em `mfa_login_challenges` |
| Último código usado, erros e bloqueio | em `mfa_enrollments` |
| Confiança do navegador | só o resumo SHA-256, com criação, vencimento, último uso e cancelamento, em `trusted_browsers` |

As tabelas são separadas por organização. A chave em claro sai do servidor uma única vez, na resposta do cadastro, com
`Cache-Control: no-store`; cada cadastro novo gera outra chave. O QR code é desenhado no navegador: a chave não vai a outro
serviço, ao endereço da página, a log nem ao armazenamento do navegador. Ela fica na memória da página enquanto a tela do
cadastro vale e é descartada quando a tela vence, quando a pessoa volta e quando a confirmação conclui o cadastro e encaminha a entrada.

A chave aparece num endereço só: o link **Abrir neste celular** (`otpauth://`), oferecido no celular dentro de **Não consigo
ler o QR**. Ele tem o mesmo conteúdo do QR code, é entregue ao aplicativo de códigos do próprio aparelho e não passa pela
rede. Quem copia esse link copia a chave.

A auditoria registra o cadastro (`auth.mfa.activated`), a criação explícita dos códigos (`auth.mfa.recovery_codes.created`, só a quantidade), o pedido do segundo fator na entrada
(`auth.login.second_factor_required`) e a redefinição, sem chave nem código. A confiança do navegador gera `auth.trusted_browser.created`, `.used` e `.revoked`,
com o vencimento, o motivo e a quantidade; nunca o segredo, o resumo ou o nome do cookie.

O segredo da confiança vive num cookie que a página não consegue ler (`HttpOnly`, `Secure`, `SameSite=Strict`), só para
`/api/v1/auth`, e nunca sai no corpo da resposta.

## Variáveis de ambiente

- `JWT_SECRET`: dela sai a chave que cifra a chave do aplicativo. Em produção exige 32 caracteres ou mais.
  **Trocar esse valor invalida os cadastros existentes**: os códigos do aplicativo param de funcionar e cada pessoa precisa
  de redefinição. Os códigos de recuperação continuam servindo para entrar.
- `CORE_SAAS_PERSISTENCE`: o segundo fator só é cobrado com `prisma`, valor obrigatório em produção.
- `BILLING_WEBHOOK_TRUSTED_PROXY_HOPS`: diz quantos intermediários existem na frente do servidor. Errado, o limite por
  endereço junta todo mundo num endereço só.

## Solução de problemas

| Sintoma | O que fazer |
|---|---|
| "O código não confere" no cadastro | Digite os 6 números do aplicativo, não a chave. Com mais de uma entrada, use a mais nova. |
| O código nunca confere | Ligue a hora automática no celular: mais de 30 segundos de diferença já pode recusar. |
| O mesmo código foi recusado na segunda entrada | Na entrada, cada um serve uma vez. Espere o próximo. |
| "O tempo acabou" | Apague a entrada nova do aplicativo e entre de novo. |
| "Muitas tentativas. Tente de novo em 15 minutos." | Espere os 15 minutos e confira a hora do celular antes: um erro novo bloqueia outra vez. |
| "Muitas tentativas. Aguarde alguns minutos…" | É o limite por endereço, dividido por quem usa a mesma internet. Espere 5 minutos. |
| Ninguém consegue confirmar o código | Veja se `JWT_SECRET` mudou e se o banco responde. |
| O botão Redefinir 2º fator não aparece | Ele só aparece para quem vê a empresa inteira. Peça ao Administrador. |
| O aplicativo de campo manda usar o portal | Faça o cadastro pela web e entre de novo no aplicativo. |

## Para quem desenvolve

- Tela: `frontend/src/pages/login/SecondFactorEnrollmentStep.tsx` (cadastro) e `SecondFactorStep.tsx` (entrada).
- QR code: `frontend/src/components/QrCode.tsx`, o componente único do sistema.
- Rotas em `/api/v1/auth`: `mfa/challenge/enroll`, `mfa/challenge/confirm`, `mfa/verify`, `mfa/enroll` e `mfa/confirm`, com
  contrato em `API_CONTRACTS.md`. `POST mfa/recovery-codes` exige sessão, senha atual e código do aplicativo; aceita saldo zero e substitui os códigos anteriores em transação, com auditoria.
- Redefinição: `users/:userId/reset-second-factor`, também em `/api/v1/auth`. Ainda não tem contrato próprio em
  `API_CONTRACTS.md`, que só a cita na linha de `reset-password`, pela mesma regra de hierarquia. Até lá, vale o código:
  `auth.routes.ts:1317` e `resetSecondFactorByAdmin` em `identity-link.service.ts`.
- Confiança do navegador: `trusted-browser-cookie.ts` (cookie e origem), `openTrustedBrowserLogin` em
  `account-security.service.ts` e `repositories/trusted-browser-revocation.ts`, o único lugar que a cancela. Todo encerramento
  de sessão em lote diz se a cancela em `tests/b-mfa-confiar-30-guard.test.ts`.
- Publicação na ordem **migração, API, site**: com o site novo e a API antiga o navegador recusa a resposta da entrada.
- Regras: `second-factor-policy.ts`, `account-security.service.ts` e `account-security.crypto.ts`, em `src/modules/auth/services/`.
