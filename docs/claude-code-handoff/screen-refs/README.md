# `screen-refs/` — Galeria de referência visual (alvo pixel a pixel)

**74 telas** do protótipo oficial renderizadas e capturadas direto do runtime
(**35** ERP Web + **39** ERP Mobile). Cada PNG é o **alvo visual exato** da tela no React/Flutter.

> **Recriar, não reinterpretar.** Abra o PNG da tela + leia o **mesmo** trecho no
> código-fonte do protótipo (`ERP Web.dc.html` / `ERP Mobile.dc.html`): o PNG mostra o
> alvo renderizado, o fonte mostra grade, tokens e cópia exatos. As regras completas de
> fidelidade estão em **`../CLAUDE.md` §11**.

> **Substituídos pelo design padronizado (decisão do dono, 2026-10-08, `D-OS-CABECALHO-PADRONIZADO`).** Para as 5
> telas padronizadas — Dashboard, Ordens de Serviço, Usuários, Auditoria e Pátios — a referência visual é
> **`ERP Web - Telas Padronizadas.dc.html`** (raiz do repo; telas `sc_dash`, `sc_os`, `sc_users`, `sc_audit`,
> `sc_patios`; ver `docs/juntas/J-TELAS-PADRONIZADAS.md`), **não** os PNGs `dashboard-operacional.png`,
> `ordens-servico.png`, `usuarios.png` e `auditoria-organizacao.png` (não há PNG de Pátios). Divergência entre esses
> PNGs e o app não é achado de fidelidade. Os PNGs ficam como histórico do protótipo antigo.
>
> **Tamanho real das capturas web: 924×540** (medido nos 35 arquivos em 2026-10-08), não 1440px — por isso alguns
> textos quebram linha no PNG e não no app.

**Padrão-ouro (HTML):** `Cloud Billing.reference.html` é a única tela também exportada como
**HTML estático isolado** — use-a como exemplo do nível de fidelidade esperado em todas as demais.

**Padrão aprovado de painel com lista (HTML):** `financeiro-ab.reference.html`, a tela do Financeiro aprovada pelo
dono em 2026-10-12 (`D-PADRAO-BLOCOS-CLICAVEIS`, CLAUDE.md §4 item 6): indicadores e blocos de resumo clicáveis que
filtram a lista, linhas de uma linha, detalhe que abre embaixo da linha. É a referência do Financeiro no lugar de
`financeiro.png`. A seção escura no rodapé ("camada de revisão") é nota para o dono, não faz parte da tela, e os
números são de exemplo. A página carrega as fontes do Google Fonts; sem rede, cai na fonte do sistema.

**Mapa Operacional com caixas móveis e despacho (HTML; aprovado pelo dono em 2027-01-01, `D-DONO-0101-REDE-E-MAPA`):**
`mapa-operacional-caixas.reference.html` é o alvo do Mapa Operacional, no lugar de `mapa-operacional.png`: mapa em tela cheia,
cinco caixas que se movem e minimizam (Recebidas, Atendimento, Técnicos, Veículos, Despacho), despacho dentro do mapa com
confirmação antes de gravar, e janelas em paisagem. Os dados são de exemplo. O campo Bairro aparece na maquete, mas ainda não
existe no chamado: a tela só o mostra quando o dado existir.

**Pagamento no portal do proprietário (referência para avaliação):**
[owner-portal-payment.reference.html](owner-portal-payment.reference.html) usa o cabeçalho do
PWA público. Abra um item para ver seu detalhe ou escolha uma forma de pagamento para abrir
o diálogo. A captura injeta as cotações do domínio com provedor dublado.
Cada opção mostra o total cotado e a composição identifica a tarifa da forma selecionada.
Sem cotação, a opção aparece indisponível. Para conferir os estados, acrescente `?estado=` seguido de `carregando`, `vazio`,
`erro`, `offline`, `sessao`, `acesso`, `limite`, `desatualizado`, `pendente`, `expirado`,
`cancelado`, `pix-gerado` ou `confirmado`. A referência funciona localmente e o código Pix de
exemplo não é pagável. A apresentação em 07c depende do aceite visual e da composição descrita no plano B-LEG-M03-07.

**Login web da marca Pátio Sul ERP (HTML; decisão do dono, 2026-11-27, `D-DONO-2711-LOGIN-APROVADO-GRAFITE-CARTAO-BRANCO`,
CLAUDE.md §11):** a referência do login web é `login-patiosul.reference.html`, e não o `login.png` da tabela do ERP Mobile
(o login do protótipo antigo do app). Ela traz as 3 cores aprovadas, uma abaixo da outra, cada uma do tamanho da janela:
Grafite (a de fábrica), Branca e Preta (`D-DONO-2711-LOGIN-MAIS-BRANCA-E-PRETA`); os tokens estão no `DESIGN_SYSTEM.md`,
seção "Marca Pátio Sul ERP". Abaixo de 900 px de largura a tela vira uma coluna (a marca em cima, o cartão embaixo). O logo
entra sem a linha do site, porque o repositório é público (`P-MARCA-LOGO-SEM-SITE`): é a única diferença em relação às
imagens aprovadas, além do alvo de 44 px do "Esqueci minha senha".

**Sidebar da marca Pátio Sul ERP no shell da organização (HTML; decisão do dono, 2026-11-27,
`D-DONO-2711-SIDEBAR-MODELO-VIDEO`, e a V4 escolhida em 2026-11-28, CLAUDE.md §11):** a referência da sidebar é
`sidebar-patiosul.reference.html`: painel de vidro grafite, solto da borda, sem barra de cima (a busca e o sino ficam na
sidebar), aberta (236 px) e recolhida (74 px, com `#recolhida` no fim do endereço), com os 7 grupos do menu do administrador.
A sidebar e o fundo do shell ficam em grafite nas 3 cores do sistema até as aparências Branca e Preta da sidebar serem
aprovadas (`P-MARCA-SIDEBAR-BRANCA-PRETA`). Os nomes e os números são de exemplo; a "camada de revisão" no rodapé é nota
para quem confere e não faz parte da tela.

**Custo da nuvem (decisão do dono, 2026-11-27, resposta `sb-08`):**
a tela Custo da nuvem é a que as três referências chamam Cloud Billing; o título dentro delas e o nome dos arquivos ficam como estão; na tela vale o rótulo novo.
As três são `Cloud Billing.reference.html`, `platform-cloud-billing-3opcoes.reference.html` e `web/cloud-billing.png`.

**Tela de uma opção só, aprovada em lote:** `painel-do-grupo.reference.html` — Painel do grupo (B-GRUPO-GESTOR-1b, maquete do Claude; lote aprovado pelo dono com os 8 itens ajustados e a resposta "tudo já", Emenda 2 do plano): blocos clicáveis que ordenam a lista de pátios, 6 meses de recebido × pago, comparação entre pátios e a linha que abre o detalhe do pátio. Onde a maquete diverge, valem as emendas: sem o seletor de mês (Emenda 1 §5.1), com o tempo de chegada e os funcionários na 1ª entrega (Emenda 2 §2.4); o quadro de itens à direita é nota para o dono e os números são de exemplo.

**Toda tela passa por 3 opções (`D-TELAS-TRES-OPCOES`, CLAUDE.md §4 item 7):** antes do dev, uma maquete com as opções A, B e C no padrão do sistema; a escolhida pelo dono entra nesta pasta como referência da tela.

**As 3 opções ficam todas, como aparências por usuário (`D-APARENCIA-POR-USUARIO`, 2026-10-14):** o dono aprovou as 3 opções de cada tela; cada usuário vai escolher a sua em Configurações, e desde 2026-10-14 toda tela implementada sai com as 3 (`D-TELAS-SAEM-COM-TRES`). Referências com as 3 aprovadas (maquetes feitas pelo Claude, `D-DESIGN-SO-CLAUDE`; troque a opção no seletor do topo; o quadro de notas no rodapé não faz parte da tela, e os números são de exemplo):
- `patios-3opcoes.reference.html` — Pátios: lista → vagas (`OccupancyMap`) → dossiê do veículo em 8 abas, janela fixa, fotos em linha com quebra, Mover · Liberar · Editar numa linha. Preferida do dono: B (Analítica).
- `dashboard-3opcoes.reference.html` — Dashboard: A fiel, B analítica, C central de prioridades.
- `ordens-de-servico-3opcoes.reference.html` — Ordens de Serviço: A fiel, B analítica (com SLA vencido), C fila por agenda; lista → resumo → detalhe da OS.
- `usuarios-3opcoes.reference.html` — Usuários (2026-10-14), BI nas três: A fiel com indicadores e barras, B analítica (entradas por dia, perfis, último acesso), C saúde do acesso (nota 0–100, mapa de calor dia × hora, matriz perfil × módulo).
- `auditoria-3opcoes.reference.html` — Auditoria (2026-10-15), BI nas três: A fiel com indicadores e eventos sensíveis, B analítica (comparação com o período anterior, "O que mudou?"), C radar de risco (Crítico, Atenção, Rotina e trilha de investigação).
- `financeiro-3opcoes.reference.html` — Financeiro (2026-10-16), parte da `financeiro-ab.reference.html` aprovada: A fiel com BI, B analítica (fluxo de caixa de 6 meses, aging em 7 faixas, recebido × pago), C agenda de caixa (15 dias com saldo projetado e a mesa do dia); a baixa em janela fixa com as mensagens do plano do B-SAN3-12.
- `estoque-3opcoes.reference.html` — Estoque (2026-10-16): A fiel com BI (onde está o estoque, movimentações por tipo), B analítica (saúde do estoque, curva ABC, quem está com o estoque), C mapa de custódia (grade item × Base, profissional e viatura).
- `despachos-3opcoes.reference.html` — Despachos (2026-10-17, aprovada pelo dono: *"aprovado o despacho"*), BI nas três: A fiel com indicadores que filtram (sem técnico, atribuídos, a caminho, no local, em atendimento, atrasados) e tempo até chegar, B analítica (% no prazo, tempo até chegar em 14 dias, técnicos por situação, carga por técnico), C quadro por etapa com os técnicos ao lado. Reflete `D1-07c`, `D2-07c` e `D-07CB-SUPERIOR-UNICO`. **As 5 perguntas da camada de revisão foram respondidas DEPOIS da maquete (`D-DESP-*`, 17/10) e a maquete não foi redesenhada**: onde ela diverge (o Técnico de Campo na tela web, a escolha da aparência "em Configurações"), valem as decisões (`D-DESP-TECNICO-SEM-TELA-WEB`, `D-APARENCIA-RESPOSTAS` (c)). A camada de revisão lista 10 defeitos do sistema de hoje.
- `financeiro-baixa-conta-conciliacao-3opcoes.reference.html` — Financeiro: baixas, contas e conciliação (B-SAN3-12; aprovada pelo dono em 24/10: *"Aprovo as 3"*). A: abas do Financeiro com 6 indicadores que filtram. B: trilho de contas, ponte do saldo e rosca de conciliação. C: 3 passos, com cheques a compensar e barras de 14 dias. A baixa não oferece cheque (`D-SAN3-20`). O 12b entrega a A e o 12c entrega a B e a C.
- `troca-senha-3opcoes.reference.html` — Troca de senha da sessão provisória, web e app de campo (B-USERS-ACESSO-SEG, conserto do #527; aprovada pelo dono em 10/11: *"Aprovo as 3"*). A: Padrão fiel, o cartão do login com outro título. B: Com guia, requisitos que se marcam enquanto a pessoa digita e medidor de força. C: Em duas etapas, primeiro a provisória e depois a nova. A linha "Entrando como <e-mail>" fica nas seis vistas. Na web a sessão restrita abre sempre na A (*"Sim, sempre na A"*); no app entra só a A até existir o seletor de aparência do app (*"Só a A agora; B e C depois"*). Emenda 4 do plano do conserto.
- `cheques-3opcoes.reference.html` — Cheques (B-SAN3-24, maquete do Claude; aprovada pelo dono em 11/11 com as 3 opções, `D-DONO-TODAS-RECOMENDACOES-1111`). A: abas do Financeiro, com indicadores que filtram (a receber e a pagar pendentes, vinculados) e a lista por situação; B: visão analítica (pendentes por direção, esteira por situação, pendentes por conta); C: agenda do bom para, mesa de hoje e lista por prazo. A confirmação de compensar e devolver mostra o sentido do caixa pela direção do cheque.
- `fechamento-periodo-3opcoes.reference.html` — Fechamento do mês (B-SAN3-24, maquete do Claude; aprovada pelo dono em 11/11 com as 3 opções). A: lista de competências; B: visão analítica; C: o ano mês a mês e o checklist. As 3 têm o "Fechar mesmo assim" em 2 passos, com motivo obrigatório, e a reabertura com motivo.
- `prestador-atendimento-3opcoes.reference.html` — Atendimento do prestador no app de campo: estoque do técnico, detalhe da OS e conclusão (B-SAN3-15b, itens 35 e 36; maquete do Claude; aprovada pelo dono em 13/11, as 3, pelas recomendações: *"minhas decisoes vao todas nas recomendacoes"*). A: a tela de hoje, com os filtros Todas, Selecionadas e Última unidade, a linha de uma linha que abre o detalhe, "Diagnóstico e peças" em contorno logo abaixo de "Continuar atendimento" e a conclusão com o cartão "Comissão" só com o texto. B: resumo no topo, com três blocos que filtram e as ações numa barra fixa. C: abas com a contagem e, antes de concluir, a revisão do que vai para o histórico. No app entra só a A até existir o seletor de aparência do app (`P-APARENCIA-APP-SELETOR`). Onde a maquete mostra a linha "Equipamento" na conclusão (marcada como falta no backend), vale a decisão 1.D de 13/11: a linha sai até o dado existir.
- `platform-cloud-billing-3opcoes.reference.html` — Cloud Billing, o custo e a margem da plataforma (B-ASS-10b, T5 do item 61; maquete do Claude `maq-t5-cl`; aprovada pelo dono em 14/11: *"aprovo as telas de custos"*). A: fiel ao padrão-ouro, 8 indicadores, 3 gráficos e "O que pede atenção" ao lado da lista; B: analítica (dispersão assinatura × custo, situação, margem por faixa, 6 meses em barras); C: fechamento do mês e grupos (ponte da assinatura à margem, lista de fechamento, margem mês a mês, painel de grupos). A lista tem 3 visões (por organização, por grupo e global). As marcas âmbar "falta no backend" e o quadro de notas são só da maquete.
- `minha-assinatura-3opcoes.reference.html` — Minha assinatura, a tela do cliente (B-ASS-11, item 62; maquete v3 do Claude, com 15 situações nas 3 opções; aprovada pelo dono em 14/11, sem ajuste, `D-ASS11-MAQUETE-APROVADA`: *"aprovo suas recomendacoes"*, depois de ver as capturas das 3). A: padrão fiel, os cartões Plano, Usuários, Espaço e Situação no padrão de Configurações. B: analítica, as duas pizzas grandes com a faixa de situação acima. C: situação primeiro, a faixa grande com o "Como pagar" em destaque e as pizzas menores abaixo. A P12 manda: só plano, uso da franquia em pizza cheia, situação e "como pagar"; nenhum valor em dinheiro, módulo, veículo ou tendência. O "Como pagar" mostra só os meios que o servidor manda; sem nenhum, orienta a pagar com a equipe e oferece "Copiar dados da fatura". Não há "Baixar nota fiscal" nem contato nominal.
- `localizacao-consentimento-3opcoes.reference.html` — Localização no app de campo, Perfil › Privacidade › Localização, com o aviso do Início e a linha do Perfil (B-SAN3-17, maquete do Claude retocada em 14/11, md5 `f221c6da`; aprovada pelo dono em 13/11 com as 3 opções e os ajustes, `D-DONO-1311-RECOMENDACOES`; conferida pelo orquestrador em 14/11). A: Cartões de hoje (três cartões, as ações logo abaixo e a lista que abre o detalhe); B: Como o protótipo; C: Resumo e ações fixas. No app entra só a A até existir o seletor de aparência do app (6.5 (a), `P-APARENCIA-APP-SELETOR`). No app a linha da lista tem 48 de altura (alvo do Android), e a maquete desenha 44: desvio declarado.
- `localizacao-bloqueio.reference.html` — Localização no app de guincho, tela de bloqueio (rota `/location-gate`, B-LOC-GATE-APP): sem o aceite do aviso e sem a localização exata permitida no aparelho, o app não abre. UMA aparência (a B da referência acima), 11 estados e 4 variações de rodapé (maquete do Claude `maq-loc-bloqueio-cl-163`, md5 `a6251d25`; aprovada pelo orquestrador em 04/12 com 3 ajustes de texto: singular/plural da fila, "Conferindo" na forma neutra sem rodapé, "Aceite guardado…" só depois do aceite).
- `os-detalhe-app-3opcoes.reference.html` — Detalhe da OS no app de campo (B-GUI-FID1, maquete do Claude de 16/11; aprovada pelo dono em 17/11 com as 3 opções, `D-APARENCIA-POR-USUARIO`). A: fiel ao desenho aprovado `os-detalhe.png` (bloco branco com código, prioridade, serviço e cliente; Veículo; Local e agendamento; o prazo; Contato; "Mais desta OS"; a barra fixa com "Mapa" e "Iniciar atendimento"), a aparência padrão; B: prazo preso no topo, as 5 etapas e o próximo passo na barra; C: blocos clicáveis e linhas que abrem o detalhe. "Iniciar atendimento" abre o check-in na execução, sem mudar a situação. No app, o que o servidor não tem (o tipo do veículo, a distância, o tempo, o fim da janela) não aparece, e sem veículo, prazo ou telefone o cartão some (F2 do plano); o veículo e o prazo chegam com o B-GUI-D1. Chave `detalhe-os`.
- `checkin-app-3opcoes.reference.html` — Check-in e chegada no app de campo, a 1ª etapa da execução do guincho (B-GUI-FID1, maquete do Claude de 16/11; aprovada pelo dono em 17/11 com as 3 opções). A: fiel ao desenho aprovado `checkin-chegada.png` (título da fase, os 6 passos, a faixa do local, o cartão da OS com o veículo, o contato, a barra com os passos curtos e um botão só); B: por fases, com a linha do tempo da chegada; C: painel da chegada, com a lista do que falta e o botão dentro dela. A placa é confirmada no diálogo de hoje nas três. No app, a faixa do mapa vira a faixa do local, sem distância nem tempo, e "Ir para a coleta" chega com o B-GUI-15. Segue a escolha da execução do guincho (`execucao-guincho`).
- `os-vistorias-3opcoes.reference.html` — Vistorias da OS na web: o operador escolhe o modelo da coleta e, se quiser, o da entrega (B-GUI-02; maquete do Claude, aprovada pelo dono em 17/11, `D-DONO-1711-RETOMADA-APROVA-TUDO` item 3). A: na ficha da OS, o painel em Informações gerais com 4 blocos e a lista de modelos. B: duas vagas, Coleta e Entrega no topo de uma seção Vistorias, e a lista agrupada por tipo. C: como o app vai ver, 3 passos e a prévia do app do guincheiro.
- `leiloes-3opcoes.reference.html` — Leilões na web (B-LEG-M06-01, fatia 01c; a mesma referência serve à fatia 02b do B-LEG-M06-02, a inclusão em massa dos aptos). Maquete do Claude, aprovada pelo Claude em 11/12 por delegação do dono (*"vc que julga"*), com as 3 opções e a A como aparência inicial (`D-CLAUDE-APROVA-MAQUETES-LOTE1-1112`). A: lista padrão com indicadores; B: lista com painel analítico; C: agenda do leilão. Indicador, gráfico e lista fecham entre si (dezembro: 2 leilões, 28 + 41 = 69 veículos).
- `notificacoes-ar-3opcoes.reference.html` — Notificações e AR na web (B-LEG-M08-05, fatia 05b; mesma aprovação). A: lista de hoje, com os envios no detalhe; B: painel analítico das cartas; C: fila de trabalho pelo próximo passo. Uma busca só, os aguardando somam por faixa (9 = 3 + 2 + 2 + 2) e o detalhe abre abaixo da linha; inclui a seção no dossiê, a carta, a correção de endereço e a reapresentação.
- `acervo-legado-3opcoes.reference.html` — Acervo do sistema velho na web, recorte Pessoas e perfis (B-LEG-M11-08, fatia 08b; mesma aprovação). A: lista padrão com indicadores; B: lista com painel analítico; C: conferência da migração. Os totais fecham (214), sem termo técnico, e "Segurança da migração" aparece como aviso.
- `vistoria-correcao-3opcoes.reference.html` — Correção de vistoria concluída pela web (B-LEG-M02-10, fatia 10d; aprovada pelo Claude em 11/12 por delegação do dono, `D-CLAUDE-APROVA-MAQUETES-LOTE2-1112`). A: nas abas de hoje, ação no cartão; B: indicadores, linha das versões e comparação; C: blocos clicáveis e linhas que abrem. Ressalva para o dev: o painel "Correções no pátio" da C tem o selo "Exemplo" porque a contagem por semana ainda não existe no servidor; na tela de produção ele só entra com o dado real (`P-VISTORIA-CORRECOES-POR-SEMANA`).
- `outros-destinos-ordens-judiciais-3opcoes.reference.html` — Saídas do pátio: as filas Outros destinos e Ordens judiciais e a saída na ficha (B-LEG-M01-01, fatia 01c; mesma aprovação do lote 2). A: lista padrão com indicadores; B: lista com painel analítico; C: fila do que falta depois da saída. Todos os totais fecham em 106 (por destino, por mês, por faixa de dias e por pátio).
- `nfse-3opcoes.reference.html` — Nota fiscal de serviço (NFS-e) do pátio na web (B-LEG-M07-02, fatia 02c; mesma aprovação do lote 2). A: painel na ficha e janela como a do sistema anterior; B: indicadores, andamento de cada nota e emissão em passos; C: fila fiscal e emissão dentro da ficha. Os valores fecham (3 notas = R$ 848,02; com frete e desconto, R$ 934,44 quitados). As cores novas de situação ficam aceitas (ciano para "Parada na prefeitura", cinza-escuro para "Sem confirmação"); o roxo segue reservado a receita.
- `relatorios-3opcoes.reference.html` — Relatórios do pátio na web, "Entradas e saídas de veículos" (B-LEG-M13-02, fatia 02b; a maquete traz também Remoções e guarda). Maquete do Claude, aprovada pelo Claude em 11/12 por delegação do dono (*"vc que julga"*), com as 3 opções e a A como aparência inicial (`D-CLAUDE-APROVA-MAQUETE-RELATORIOS-1112`). A: lista com blocos; B: painel analítico; C: conferência do período. Os números fecham: tipos 60 + 34 + 20 + 9 + 4 + 2 = 129 movimentados (A); saídas por tipo 36 + 20 + 8 + 7 + 3 + 1 = 75 e por pátio 38 + 24 + 13 = 75 (B); balanço 289 + 91 − 75 = 305 (C). Ressalva para o dev: o botão "Colunas" só entra se o seletor de colunas existir na biblioteca; senão, sai (`P-LEILOES-SELETOR-COLUNAS`).
- `platform-cobranca-3opcoes.reference.html` — Cobrança da plataforma, a operação (B-ASS-10c-OPERACAO; maquete do Claude, aprovada pelo dono em 20/11 com as 3 opções: *"3 completo"*): demonstrativos por organização, emitir e cancelar cobrança, baixa manual e estorno, fila de revisão, notas fiscais e o canal do provedor, com o mesmo fluxo nas três (indicador ou gráfico filtra a lista, linha de 1 linha, detalhe embaixo, ações com confirmação na própria janela). A: fiel ao console, com indicadores, gráficos e a lista larga; B: mesa de revisão, com o que pede ação sempre à vista; C: por organização, com a rotina do mês e os meses de cada uma. Os indicadores contam, nunca somam dinheiro. A frase da "Nota emitida sem pagamento" segue a tela pela Q1 (b) (conserto da junta J-612, C3-03): a nota só é cancelada quando todo o dinheiro for devolvido.
- `platform-nova-organizacao.reference.html` — Organizações da plataforma e nascimento em quatro passos (`B-PLAT-ORG-REAL`, PR-b): seis colunas de conteúdo mais terminal de 22 px, linha de sistema inerte, indicador que filtra, detalhe sob a linha e fluxo Grupo → Organização → Plano → Administrador. Usa uma composição compatível com tokens; a verificação da mesma tela nas três bases pessoais da marca permanece dependente de `P-MARCA-DESIGN-SYSTEM`, sem seletor ou paleta local nesta referência.
- `processos-3opcoes.reference.html` — Processos do pátio na web (B-LEG-M01-04b; maquete do Claude de 11/12, aprovada com as 3 opções e a A como aparência inicial, `D-CLAUDE-APROVA-MAQUETES-M0104B-M0203C`). A: cabeçalho padrão, 5 indicadores que filtram, abas de fila, linha de 1 linha com o motivo da restrição em texto e o detalhe embaixo. B: a mesma lista com gráficos que filtram (tempo no pátio, entradas e saídas em 14 dias, restrições por tipo) e tendência. C: fila de trabalho por etapa, com "próximo passo sugerido" e painel por pátio e por tipo. Restrição vazia fica neutra ("Nada registrado"), nunca "Sem restrição"; o número do processo judicial fica só na ficha.
- `processo-dossie-3opcoes.reference.html` — Ficha do processo na web (B-LEG-M01-04b; mesma aprovação). A: a página de hoje, com as seções empilhadas e os cartões novos "Restrições legais" e "Perfil operacional". B: 5 indicadores que abrem as abas. C: blocos clicáveis, seções numa linha que abre embaixo e "O que falta para liberar" sempre à vista.
- `consulta-veicular-dossie-3opcoes.reference.html` — Consulta externa do veículo pela placa na Ficha do processo (B-LEG-M01-13, fatia 13b). Maquete do Claude, aprovada pelo Claude em 18/12 por delegação do dono (`D-DONO-1812-TELAS-CLAUDE`, EM-MAQ-13b), com as 3 opções e a A como aparência inicial; segue a aparência da Ficha (`processo-dossie`). A: cartão com saldo, botão, última consulta (ficha × consulta e restrições informadas) e histórico. B: indicadores clicáveis e abas. C: resumo que abre e saldo à vista. Sem custo nem moeda; nunca "sem restrição". Na implementação o cartão mora na Identificação da Ficha (na A, logo depois de Restrições legais e Perfil operacional).
- `vistoria-patio-sem-os-3opcoes.reference.html` — Vistoria de pátio sem OS no app de campo (B-LEG-M02-03c; mesma aprovação). A: lista de cartões das custódias com busca. B: a placa em destaque e as três etapas. C: blocos que filtram e linhas que abrem com "Começar vistoria". Os passos de itens (S/N/A, km e combustível "não informado") e de assinaturas (duas ou a recusa) são os mesmos nas três.
- `pessoas-3opcoes.reference.html` — Pessoas do processo (ficha) e blocos de pessoas na lista (B-LEG-M08-03b, fatia 03b-b). Maquete do Claude, aprovada pelo Claude em 11/12 por delegação do dono, com as 3 opções e a A como aparência inicial (`D-CLAUDE-APROVA-MAQUETE-PESSOAS-1112`). A: um cartão por papel, retrato da entrada ao lado do cadastro atual; B: tabela com indicadores clicáveis e tempos de registro; C: lista que abre o detalhe, com painel de prontidão. Nome e documento mascarados; o que o servidor ainda não dá aparece como "ainda não disponível".
- `reboques-autorizacao.reference.html` — Reboques com a autorização de transporte (B-FECHA-BOLETO-TRANSPORTE, fatias F4 e F5a). Maquete do Claude, **uma aparência** (`D-DONO-2112-TELAS-UMA-APARENCIA`): blocos clicáveis do cadastro e os 4 de validade (Vigente, Vencendo, Vencida, Sem autorização), gráfico "Vencimentos nos próximos 7 dias" que filtra, linha de uma altura que abre o detalhe com "Renovar por 7 dias", e o pop-up "Informar validade" em lote em paisagem (só desenhado). Os botões acima da tela mostram cada estado; a faixa escura embaixo é nota para o dono. Dados fictícios, hoje = 22/12/2026.
- `frota-danos-3opcoes.reference.html` — Frota · Danos na web (B-FROTA-DANO-APROVACAO, fatia F2). Maquete do Claude de 18/12, com as 3 opções (`D-DONO-1812-TELAS-CLAUDE`); a F2 implementa a A (emenda E-F2-REF do plano). A: "Operacional fiel", cinco blocos que filtram (com "Aguardando decisão"), faixa de custos, lista de uma linha com o motorista e o selo do desconto, e o detalhe embaixo com "Cobrar do motorista" e "Não cobrar". B: rosca do desconto e barras de custo por viatura, que filtram. C: filas de trabalho, com "Aguardando decisão" primeiro e os dois botões ao lado do dano. Quem registrou o dano não decide (botões desligados, com a explicação). Os anexos e o motivo pronto "Responsabilidade de terceiro (ver anexo)" são da fatia F3; o motivo de "Não cobrar" segue o servidor (3 a 500 caracteres), não os 10 da maquete. A sidebar da maquete não vale: a tela usa a de produção.
- `logistica-3opcoes.reference.html` — Operação · Logística na web (B-LOGISTICS-REAL, fatia F0), que substitui a `/logistics` de exemplo (`P-LOGISTICS-MOCK`). Maquete do Claude de 21/12, com as 3 opções, aprovada e mostrada pelo Claude (`D-DONO-1812-TELAS-CLAUDE`); padrão = A. A: "Operacional fiel", seis blocos que filtram (viaturas livres, em atendimento e sem sinal; OS sem técnico, com prazo estourado e vencendo em 2 h), duas faixas clicáveis e a lista com as abas Viaturas e OS em aberto, linha de uma altura e detalhe embaixo. B: analítica (tempo desde a última posição, rosca das OS por prazo, OS atendidas hoje por viatura), tudo filtrando. C: quadro por fila (prazo estourado, vence em 2 h, sem técnico) com as viaturas ao lado. O conteúdo é a recomendação A da P-LOG-2 marcada como PROPOSTA no quadro, com as perguntas P-LOG-1 a P-LOG-4 em aberto; os limiares (2 h, 30 min) são sugestão. Sem "carga %", endereço ou coordenada: a posição gravada não tem endereço. A sidebar é o menu do Gestor gerado de `appSidebarNav.ts`; a entrada "Logística" em OPERAÇÃO é proposta da F4.
- `conferencia-periodo.reference.html` — Conferência do sistema antigo, aba de Liberações na web (B-LEG-M03-CONFERENCIA-PERIODO, fatia F3). UMA aparência (`D-DONO-2112-TELAS-UMA-APARENCIA`), retirada da tela implementada, com dados sintéticos: 4 cartões e barras por pátio que filtram, linha que abre o detalhe.
- `pagina-do-caixa.reference.html` — Pátios · Caixa na web (B-PAGINA-DO-CAIXA, fatia F2). Maquete do Claude, **uma aparência** (`D-DONO-2112-TELAS-UMA-APARENCIA`), com dados sintéticos: 4 blocos, faixa por forma de pagamento que filtra e linha que abre o detalhe. Traz também "Receber" e as abas "Caixas anteriores" e "Pátio por pátio", que entram em fatias próprias.

---

## ERP Web — 35 telas · fonte `ERP Web.dc.html`
Navegação no protótipo: estado `screen` (+ `role`, que define a sidebar). Agrupadas por papel:

### Plataforma · `role: platform`
| Arquivo | Tela | `screen` |
|---|---|---|
| `visao-geral-plataforma.png` | Visão Geral da Plataforma | `platformDashboard` |
| `organizacoes.png` | Organizações (console) | `console` |
| `organizacao-detalhe.png` | Organização · detalhe | `tenantDetail` |
| `planos-e-modulos.png` | Planos e Módulos | `plans` |
| `cloud-billing.png` ★ | Cloud Billing *(ver também o HTML)* | `cloudBilling` |
| `auditoria-plataforma.png` | Auditoria Global | `auditPlatform` |
| `health-sistema.png` | Health do Sistema | `platformHealth` |
| `apis-credenciais.png` | APIs e Credenciais | `apis` |
| `config-plataforma.png` | Configurações (Plataforma) | `platformSettings` |

### Operação · `role: gestor`
| Arquivo | Tela | `screen` |
|---|---|---|
| `dashboard-operacional.png` *(substituído pelo design padronizado)* | Dashboard Operacional | `dashboard` |
| `ordens-servico.png` *(substituído pelo design padronizado)* | Ordens de Serviço (lista) | `workOrders` |
| `os-detalhe.png` | Ordem de Serviço · detalhe | `workOrderDetail` |
| `mapa-operacional.png` *(captura atual, 1440×900, renderizada de `/operations/map` no frontend real com dados de demonstração do seed injetados pela camada de API: a geração antiga desta imagem está superada — `D-MAPA-PIXEL` e `D-DONO-2811-MAPA-SEM-TITULO`)* | Mapa Operacional | `opsMap` |
| `despachos.png` | Despachos | `dispatches` |
| `aprovacoes-fila.png` | Fila de Aprovações | `approvals` |
| `aprovacao-detalhe.png` | Aprovação · detalhe | `approvalDetail` |
| `estoque.png` | Estoque | `estoque` |
| `estoque-detalhe.png` | Estoque · detalhe | `estoqueDetail` |
| `checklists-operacionais.png` | Checklists Operacionais | `checklistsOps` |
| `checklist-execucao.png` | Execução de Checklist | `checklistRun` |
| `pedidos-compra.png` | Pedidos de Compra | `pedidos` |
| `rotas-logisticas.png` | Rotas Logísticas | `logisticsRoutes` |
| `relatorios.png` | Relatórios | `reports` |

### Despacho · `role: dispatcher`
| Arquivo | Tela | `screen` |
|---|---|---|
| `console-tempo-real.png` | Console Tempo Real | `dispatchConsole` |
| `tecnicos-disponibilidade.png` | Técnicos · Disponibilidade | `dispatchTechs` |
| `operadores-campo.png` | Operadores de Campo | `fieldOperators` |

### Administração · `role: admin`
| Arquivo | Tela | `screen` |
|---|---|---|
| `builder-checklists.png` | Builder de Checklists | `adminChecklists` |
| `usuarios.png` *(substituído pelo design padronizado)* | Usuários | `users` |
| `config-organizacao.png` | Configurações da Organização | `settings` |
| `auditoria-organizacao.png` *(substituído pelo design padronizado)* | Auditoria (organização) | `auditTenant` |
| `notificacoes.png` | Notificações | `notifications` |

### Financeiro · `role: finance`
| Arquivo | Tela | `screen` |
|---|---|---|
| `financeiro.png` *(substituído por `financeiro-ab.reference.html`)* | Financeiro | `financeiro` |
| `cobrancas.png` | Cobranças | `charges` |
| `faturas.png` | Faturas | `invoices` |
| `pagamentos.png` | Pagamentos | `payments` |

---

## ERP Mobile — 39 telas · fonte `ERP Mobile.dc.html`
Navegação: estado `screen` (+ `serviceType`: `guincho`/`prestador`, e `entregaMode` para coleta × entrega).

### Sessão & navegação
| Arquivo | Tela | `screen` |
|---|---|---|
| `splash.png` | Splash | `splash` |
| `login.png` | Login | `login` |
| `selecao-organizacao.png` | Seleção de Organização | `tenant` |
| `home.png` | Home operacional | `home` |
| `os-lista.png` | Lista de OS | `osList` |
| `os-detalhe.png` | Detalhe da OS | `osDetail` |
| `mapa-campo.png` | Mapa · Em campo | `map` |
| `perfil.png` | Perfil | `profile` |
| `perfil-editar.png` | Editar perfil | `profileEdit` |
| `notificacoes.png` | Notificações | `notifications` |
| `chat-lista.png` | Chat · lista | `chatList` |
| `chat-conversa.png` | Chat · conversa | `chatThread` |
| `diagnostico.png` | Diagnóstico do app | `diagnostics` |

### Fluxo Guincho · `serviceType: guincho`
| Arquivo | Tela | `screen` |
|---|---|---|
| `checkin-chegada.png` | Check-in / chegada | `checkin` |
| `status-localizacao.png` | Status de localização | `locStatus` |
| `ocr-placa.png` | Leitura de placa (OCR) | `ocr` |
| `consentimento-lgpd.png` | Consentimento LGPD | `consent` |
| `checklist-coleta.png` | Checklist de Coleta | `checklist` |
| `evidencias.png` | Evidências / fotos | `evidence` |
| `assinatura.png` | Assinatura *(modo paisagem)* | `signature` |
| `sincronizacao.png` | Sincronização (fila offline) | `sync` |
| `conclusao-guincho.png` | Conclusão (Guincho) | `conclusao` |
| `entrega-inicio.png` | Entrega · início | `entrega` (`entregaMode`) |
| `checklist-entrega.png` | Checklist de Entrega | `checklist` (`entregaMode`) |
| `materiais-pecas.png` | Materiais / peças | `materials` |

### Fluxo Prestador · `serviceType: prestador`
| Arquivo | Tela | `screen` |
|---|---|---|
| `prestador-diagnostico.png` | Diagnóstico | `atDiag` |
| `prestador-execucao.png` | Execução do atendimento | `atExec` |
| `prestador-estoque-tecnico.png` | Estoque do técnico | `atStock` |
| `prestador-resumo.png` | Resumo do atendimento | `atResumo` |
| `conclusao-prestador.png` | Conclusão (Prestador) | `conclusao` |

### Aprovação · Despesas (RDV) · Comissões
| Arquivo | Tela | `screen` |
|---|---|---|
| `aprovacoes.png` | Aprovações | `approvals` |
| `despesas-lista.png` | Despesas · lista | `rdvList` |
| `despesa-nova.png` | Nova despesa | `rdvCreate` |
| `despesas-relatorio.png` | Relatório de despesas | `rdvReport` |
| `rdv-novo-item.png` | RDV · novo item | `rdvNew` |
| `rdv-item.png` | RDV · item | `rdvItem` |
| `rdv-recibo.png` | RDV · recibo | `rdvReceipt` |
| `rdv-enviar.png` | RDV · enviar | `rdvSubmit` |
| `comissoes.png` | Comissões | `comStats` |

---

## Notas de captura (para leitura correta das imagens)
- **Web:** shell renderizado a **1440px**; a barra de andaime de dev (URL falsa / PAPEL / TEMA) foi **ocultada** — o que se vê é só o app.
- **Mobile:** aparelho **390×812** escalado para caber inteiro sobre fundo escuro; cada PNG mostra a **dobra inicial** da tela (telas longas rolam dentro do aparelho no protótipo).
- **Estados:** telas de *detalhe* usam a **seleção padrão** do protótipo (ex.: `OS-2891`, item de estoque `Resistor 10kΩ`). A `assinatura` aparece **em paisagem** — é a UX real (assinar girando o aparelho).
- **Fonte da verdade:** onde PNG e código divergirem, o **código-fonte** do protótipo vence para tokens/medidas; o PNG vence para *layout e intenção visual*.
