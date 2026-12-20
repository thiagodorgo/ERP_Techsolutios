# Padrão de cores, ícones e elementos — app de campo e app da entidade

Versão 1 · 14/12/2026 · status: **aprovado pelo dono** (B-APP-TEMAS)

Este padrão vale para os dois aplicativos móveis do Pátio Sul ERP:

- **App de campo:** guincheiro, prestador e técnico de campo. Feito em Flutter, em `mobile/flutter_app/`.
- **App da entidade:** órgão de trânsito, polícia de trânsito ou outra autoridade que use o sistema. Ele pede a remoção
  de um veículo pelo guincho e consulta placas. Ainda não existe e é planejado agora.

Fica abaixo de `DESIGN_SYSTEM.md` e de `COMPONENT_LIBRARY.md`. Onde este arquivo for mais específico (cores e ícones do
celular), é ele que vale para os dois apps. As cores vêm da marca Pátio Sul que já está em produção no portal web: o login
grafite com o amarelo e a sidebar de vidro grafite (`DESIGN_SYSTEM.md`, "Marca Pátio Sul ERP — tokens `--ps-*`").

## 1. Decisões do dono que este padrão aplica

| Decisão | O que diz |
|---|---|
| `D-DONO-2511-MARCA-PATIOSUL` | O sistema se chama Pátio Sul ERP e usa as cores dos logos: grafite e o amarelo da marca. |
| Resposta do dono de 14/12, M10-07 | O app de campo **não** sai em 3 aparências de layout. Cada tela tem **um** layout e um **seletor de cores** com três temas: claro (dia), escuro (noite) e alto contraste. |
| Complemento de 14/12 | A regra vale para **todo o app de campo**, e **cada usuário escolhe** as próprias cores. |
| `D-DONO-1412-AUTORIDADE-MOBILE-FIRST` | Toda tela da autoridade nasce para o celular, entre 360 e 390 px de largura, com a ação principal à vista sem rolar. |
| `D-DONO-1412-AUTORIDADE-API-PARA-APP` | O servidor do portal da autoridade expõe uma API para um futuro app da entidade. |

**Leitura do redator, declarada:** os dois apps seguem as mesmas regras de tema, ícones e elementos. Se o dono quiser o
app da entidade com outra regra (por exemplo, 3 aparências como no portal web), a mudança se faz numa linha da §9.

## 2. Princípios do celular em campo

1. **Ler no sol e no escuro.** Contraste mínimo 4,5:1 em todo texto nos temas claro e escuro, e 7:1 no alto contraste.
   A ação principal fica acima de 7:1 nos três temas.
2. **Tocar com pressa, com luva ou no carro.** O alvo de toque tem no mínimo 48 × 48 dp, e o espaço entre dois alvos é
   de pelo menos 8 dp. A ação principal fica na metade de baixo da tela, ao alcance do polegar.
3. **Cor nunca fala sozinha.** Todo estado (sucesso, atenção, erro, pendente, sem conexão) tem **ícone e texto**, além
   da cor. Isso vale também para quem não distingue cores.
4. **Funcionar sem internet.** O estado offline e a fila de envio aparecem sempre (CLAUDE.md §6 e §7). O tema escolhido
   fica gravado no aparelho e funciona sem rede.
5. **Linguagem de negócio.** Nenhum termo técnico na tela (CLAUDE.md §3): "organização", nunca "tenant"; "perfil",
   nunca "role".

## 3. Os três temas

O usuário escolhe o tema em **Perfil → Aparência**. O padrão de fábrica é o **claro**. A escolha é pessoal: fica no
aparelho, ligada ao usuário que entrou, e vale em todas as telas. O tema não troca sozinho pelo horário.

O app já tem um seletor (`lib/core/theme/theme_mode_notifier.dart`, guardado no armazenamento seguro). Este padrão troca
**as cores** dele, hoje azuis (`lib/shared/theme/erp_mobile_theme.dart`), pelas cores da marca. O bloco `B-APP-TEMAS` faz
essa troca.

### 3.1 Paleta por tema (tokens)

Os nomes seguem o prefixo da marca no web (`ps`). No Flutter eles ficam numa classe só, por exemplo `PsCores`, com uma
instância por tema. Nenhuma tela escreve cor solta: toda cor vem do token.

| Token | Uso | Claro (dia) | Escuro (noite) | Alto contraste |
|---|---|---|---|---|
| `fundo` | fundo da página | `#F7F7F5` | `#1F2222` | `#000000` |
| `superficie` | cartão, folha, campo | `#FFFFFF` | `#2B2E2E` | `#000000` |
| `superficie-2` | linha alternada, chip neutro | `#F1F1EE` | `#34383A` | `#1A1A1A` |
| `borda` | borda de cartão e campo | `#E4E4E0` | `#4C5050` | `#FFFFFF`, com 2 dp |
| `texto` | texto principal | `#232626` | `#ECECE8` | `#FFFFFF` |
| `texto-mudo` | rótulo, texto de apoio | `#585C5C` | `#B4B8B6` | `#FFFFFF` |
| `cabecalho` | barra do topo e barra de baixo | `#3A3E3E` (grafite) | `#2B2E2E` | `#000000`, com borda branca embaixo |
| `sobre-cabecalho` | texto e ícone no cabeçalho | `#FFFFFF` | `#ECECE8` | `#FFFFFF` |
| `acao` | botão principal, item ativo, foco | `#FDC300` (amarelo da marca) | `#FDC300` | `#FFD500` |
| `sobre-acao` | texto sobre o amarelo | `#1A1A1A` | `#1A1A1A` | `#000000` |
| `link` | link de texto | `#7A5C00` | `#FDC300` | `#FFD500`, sublinhado |
| `filete` | assinatura da marca, só decorativa | degradê `#FBB343` → `#B8401E` | igual | não usa |

### 3.2 Cores de estado

O texto do estado sempre acompanha o ícone da §4.3. No claro, o estado é texto escuro sobre um fundo claro da mesma cor;
no escuro e no alto contraste, é texto claro sobre a superfície.

| Estado | Claro: texto / fundo | Escuro: texto sobre `#2B2E2E` | Alto contraste: texto sobre preto |
|---|---|---|---|
| Sucesso, concluído | `#166534` / `#F0FDF4` | `#5BD66B` | `#5CFF6E` |
| Atenção | `#6B4E00` / `#FFF7E0` | `#F5B83D` | `#FFB000` |
| Erro, bloqueado | `#B42318` / `#FDECEA` | `#FF8A7A` | `#FF6B5B` |
| Informação | `#1D4ED8` / `#FFFFFF` | `#7FB2FF` | `#7FC4FF` |
| Pendente, aguardando | `#6D28D9` / `#FFFFFF` | `#C4A8FF` | `#D9B8FF` |
| Contador (pílula com número) | número `#FFFFFF` sobre `#BF0000` | igual | igual |

### 3.3 Contraste medido

Calculado pela fórmula do WCAG 2.1 sobre os valores acima (o aceite do bloco mede de novo na tela renderizada):

| Par | Razão |
|---|---|
| Claro: texto sobre fundo / sobre cartão | 14,22 / 15,25 |
| Claro: texto mudo sobre fundo / sobre cartão | 6,31 / 6,77 |
| Botão: `#1A1A1A` sobre o amarelo `#FDC300` | 10,76 |
| Cabeçalho grafite: branco / amarelo | 10,83 / 6,70 |
| Claro, estados: sucesso / atenção / erro / informação / pendente | 6,81 / 7,23 / 5,75 / 6,70 / 7,10 |
| Escuro: texto sobre fundo / sobre superfície | 13,53 / 11,57 |
| Escuro: texto mudo sobre superfície / amarelo sobre superfície | 6,83 / 8,47 |
| Escuro, estados: sucesso / atenção / erro / informação / pendente | 7,36 / 7,70 / 5,98 / 6,34 / 6,78 |
| Alto contraste: texto / amarelo / botão preto sobre amarelo | 21,00 / 14,77 / 14,77 |
| Alto contraste, estados: sucesso / atenção / erro / informação / pendente | 15,98 / 11,46 / 7,51 / 11,24 / 12,25 |
| Contador: branco sobre `#BF0000` | 6,53 |

Todos passam de 4,5:1, e o alto contraste passa de 7:1 em todos os pares.

### 3.4 O que muda no alto contraste além da cor

- Toda borda tem 2 dp, em branco.
- O foco é um anel amarelo de 3 dp, com 2 dp de folga.
- Sem sombra, sem degradê e sem transparência. Nada de vidro.
- Texto com peso mínimo 500. O tamanho segue o do sistema, sem limite para o aumento de fonte do aparelho.

## 4. Ícones

### 4.1 Família

- **Flutter (os dois apps):** os **Material Icons** que já vêm no Flutter, sempre no estilo **contornado**
  (`Icons.*_outlined`; os **arredondados**, `*_rounded`, quando não houver contornado). Não entra pacote novo de ícones:
  dependência nova exige junta de 5 (CLAUDE.md §C7.1).
- **Portal web:** continua com o `lucide-react` (CLAUDE.md §4). A tabela da §4.3 dá o equivalente nos dois lados, para a
  mesma ação ter a mesma cara no web e no celular.
- **Preenchido** (`Icons.*`, sem sufixo) só no item **ativo** da barra de navegação de baixo.

### 4.2 Tamanhos

| Onde | Tamanho do ícone | Alvo de toque |
|---|---|---|
| Barra de navegação de baixo | 24 dp | 48 dp de altura mínima, com rótulo sempre visível |
| Barra do topo (voltar, ações) | 24 dp | 48 × 48 dp |
| Dentro de botão, ao lado do texto | 20 dp | o do botão (48 dp de altura) |
| Lista, ao lado do texto | 20 dp | a linha inteira, com 56 dp de altura mínima |
| Estado (chip, faixa) | 16 a 18 dp | não é alvo de toque |
| Estado vazio, ilustração | 48 dp | não é alvo de toque |

Todo ícone que é botão tem rótulo de acessibilidade (`Semantics`/`tooltip`) em português. Ícone sozinho, sem texto, só na
barra do topo, e sempre com rótulo de acessibilidade.

### 4.3 Dicionário de ícones (o mesmo significado nos dois apps)

| Significado | Flutter (Material) | Web (lucide) |
|---|---|---|
| Início | `home_outlined` | `House` |
| Ordem de serviço, chamado | `assignment_outlined` | `ClipboardList` |
| Guincho, remoção | `local_shipping_outlined` | `Truck` |
| Pátio | `warehouse_outlined` | `Warehouse` |
| Veículo | `directions_car_outlined` | `Car` |
| Consulta de placa | `manage_search` | `ScanSearch` |
| Vistoria, checklist | `fact_check_outlined` | `ClipboardCheck` |
| Foto, evidência | `photo_camera_outlined` | `Camera` |
| Documento, termo | `description_outlined` | `FileText` |
| Assinatura | `draw_outlined` | `PenLine` |
| Localização, mapa | `location_on_outlined` / `map_outlined` | `MapPin` / `Map` |
| Rota, navegar até | `navigation_outlined` | `Navigation` |
| Ligar | `call_outlined` | `Phone` |
| Despesa, dinheiro | `payments_outlined` | `Banknote` |
| Sincronizar | `sync` | `RefreshCw` |
| Sem conexão | `cloud_off_outlined` | `CloudOff` |
| Na fila para enviar | `schedule_send_outlined` | `Clock` |
| Sucesso, concluído | `check_circle_outlined` | `CircleCheck` |
| Atenção | `warning_amber_outlined` | `TriangleAlert` |
| Erro, bloqueado | `error_outline` | `CircleAlert` |
| Pendente, aguardando | `hourglass_empty` | `Hourglass` |
| Informação | `info_outlined` | `Info` |
| Notificação | `notifications_outlined` | `Bell` |
| Perfil | `person_outlined` | `User` |
| Aparência (tema) | `contrast` | `Contrast` |
| Sair | `logout` | `LogOut` |
| Acesso não permitido | `lock_outlined` | `Lock` |

Ícone novo entra nesta tabela antes de entrar na tela. Um significado tem um ícone só.

## 5. Tipografia

- A fonte é a do sistema do aparelho (Roboto no Android, SF no iOS), sem fonte baixada. Assim funciona sem rede e
  respeita o aumento de fonte do aparelho.
- Escala: título da tela 22 sp, peso 700 · título de cartão 17 sp, peso 600 · corpo 16 sp · rótulo e apoio 14 sp ·
  legenda 12 sp (mínimo; nada menor que isso).
- **Placa:** sempre em caixa alta e fonte monoespaçada, peso 700, com espaço de letras de 0,5 sp (ex.: `ABC1D23`).
- Números de dinheiro e quilometragem com algarismos de largura fixa (`FontFeature.tabularFigures`), alinhados à direita
  nas listas.

## 6. Elementos

| Elemento | Regra |
|---|---|
| **Barra do topo** | Cor `cabecalho`, título à esquerda, até 2 ícones de ação à direita. A marca (ícone Pátio Sul) só na tela de Início. |
| **Barra de navegação de baixo** | No máximo 5 destinos, sempre com ícone e rótulo. Item ativo com ícone preenchido e uma pílula `acao` atrás do ícone. |
| **Botão principal** | Preenchido em `acao` com texto `sobre-acao`, 48 dp de altura, cantos de 10 dp, largura total no rodapé da tela. **Um por tela.** |
| **Botão secundário** | Contornado, borda `texto`, mesmo tamanho. |
| **Botão de perigo** | Contornado em `erro`. Sempre pede confirmação. |
| **Cartão** | `superficie`, borda `borda`, cantos de 14 dp, sem sombra nos temas claro e alto contraste, sombra leve no escuro. |
| **Linha de lista** | 56 dp de altura mínima, uma linha de título e uma de apoio, sem botão dentro. Tocar na linha abre o detalhe (regra dos blocos clicáveis, CLAUDE.md §4 item 6). |
| **Indicador (KPI) clicável** | Cartão pequeno com número grande e rótulo. Tocar filtra a lista, e o filtro aparece num chip que sai com um toque. |
| **Chip de estado** | Ícone de 16 dp com texto, cores da §3.2, cantos de 999 dp. |
| **Campo de formulário** | Rótulo sempre visível acima do campo, nunca só como texto de exemplo. Erro em texto embaixo, com ícone. Teclado certo para cada campo: placa em caixa alta, número, telefone. |
| **Faixa de sem conexão** | Fixa no topo, em `atencao`, com `cloud_off_outlined` e o número de envios na fila. Não some sozinha. |
| **Folha de baixo (bottom sheet)** | Para escolher e confirmar. A ação principal fica no rodapé dela. |
| **Pop-up** | Só para confirmar ação de perigo, com 2 botões: o de perigo e "Cancelar". |
| **Esqueleto (carregando)** | Blocos em `superficie-2`, sem animação no alto contraste. |

**Estados obrigatórios** em toda tela (CLAUDE.md §7): carregando, vazio, erro, acesso não permitido, sem conexão / fila
de envio, e dado desatualizado. Cada um com ícone da §4.3, texto e, quando houver, a ação para sair dele.

## 7. Espaçamento e grade

- Grade de 4 dp. Margem lateral da tela de 16 dp. Espaço entre cartões de 12 dp. Dentro do cartão, 16 dp.
- Largura de referência de 360 a 390 dp, como o portal da autoridade. Em tablet, o conteúdo fica centralizado com no
  máximo 600 dp de largura.

## 8. App de campo

- **Quem usa:** guincheiro, prestador e técnico de campo (`field_technician`).
- **Navegação de baixo:** Início · Chamados · Pátio · Despesas · Perfil. O que cada perfil vê vem da permissão do
  servidor, e a tela só esconde o que ele já recusa (CLAUDE.md §2.4).
- **Tema:** os três da §3, escolha pessoal.
- **Telas existentes com 3 aparências** (pastas `ui/aparencias/`): entram como estão e são convertidas para um layout
  com tema pelo bloco `B-APP-TEMAS`.
- **Bloco dono:** `B-APP-TEMAS` troca as cores do tema, cria o `PsCores` e converte as telas. Os blocos do módulo M10
  usam este padrão daqui para a frente.

## 9. App da entidade

- **Quem usa:** o agente do órgão de trânsito, da polícia de trânsito ou de outra autoridade que contrate o serviço.
- **Faz duas coisas:**
  1. **Pedir a remoção** de um veículo pelo guincho: placa, local pelo GPS, motivo, fotos e o número do auto ou
     documento da autoridade.
  2. **Consultar uma placa:** se o veículo está no pátio, desde quando, em que situação e o que falta para a liberação,
     dentro do que a autoridade pode ver.
- **Navegação de baixo:** Pedir remoção · Consultar placa · Meus pedidos · Perfil.
- **Mesmo padrão da §2 à §7:** marca Pátio Sul, três temas, mesmos ícones e elementos. A identificação da entidade (nome
  e brasão do órgão) aparece no cabeçalho do Início e no perfil, e nunca troca as cores da marca.
- **Servidor:** usa a API do portal da autoridade (`D-DONO-1412-AUTORIDADE-API-PARA-APP`). A organização e o órgão vêm
  da sessão do usuário, nunca do que o app manda (CLAUDE.md §2.8).
- **Texto neutro:** a tela fala "autoridade" ou o nome do órgão cadastrado, nunca um nome fixo de corporação.

## 10. Respostas do dono (14/12)

1. O app da entidade segue a mesma regra do app de campo: um layout e os três temas pessoais. **Respondida: sim**
   (o dono foi na recomendação).
2. A entidade pode pôr o brasão dela no app, só no cabeçalho do Início e no perfil, sem trocar as cores da marca.
   **Respondida: sim** (o dono foi na recomendação).
3. Os campos e as permissões definitivos dos dois apps vêm da análise de um vídeo do sistema legado que o dono vai
   gravar. **Em aberto até o vídeo**: as §8 e §9 serão completadas por emenda depois dessa análise.
