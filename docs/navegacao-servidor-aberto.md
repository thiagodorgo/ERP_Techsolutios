# Servidor aberto de navegação

A receita `infra/open-routing/compose.yaml` fica desligada e não participa do
deploy do ERP. Nada foi executado nem baixado nesta entrega. O Valhalla é software
livre sob licença MIT; os dados do OpenStreetMap usam ODbL. Preserve o crédito
“© OpenStreetMap contributors” na navegação. Mapa e rota abertos sempre andam juntos.

O Valhalla roda na mesma máquina do Traccar e só será implantado junto com ele.
Até essa implantação, mantenha `OPEN_ROUTING_BASE_URL` vazio: a opção aberta fica
bloqueada no painel. Reserve capacidade para a soma dos dois serviços; a receita
mantém rede, volume, limites de memória e CPU e reinício próprios para o Valhalla.

Antes de executar, valide a versão da imagem fixada no registro e faça a avaliação
operacional do host. Sugestão inicial para o Brasil inteiro: Linux x86-64, 8 CPUs,
32 GB de RAM e SSD com 200 GB livres para construir e conservar duas gerações.
Para servir: 4 CPUs e 16 GB de RAM; ajuste após medir a carga. São estimativas de
capacidade, não garantia. Não copie os dados para o repositório.

## Preparação e partida (pelo operador)

1. No diretório `infra/open-routing`, execute
   `docker compose --profile prepare run --rm build-map`. Somente esse serviço
   temporário tem saída à internet; ele obtém o extrato do Brasil da Geofabrik
   (`brazil-latest.osm.pbf`) e constrói os tiles em `data-next`.
2. Confira o término sem erro e a presença dos tiles e do arquivo de configuração
   gerado. Em primeira instalação, renomeie `data-next` para `data`.
3. Execute `docker compose up -d valhalla`. Confira o healthcheck e faça uma chamada
   de teste a `/route` a partir da rede interna, com `costing: "auto"`,
   `directions_options: { language: "pt-BR", units: "kilometers" }` e dois pontos
   conhecidos. O ERP recebe a geometria e os passos; não registra esses dados.
4. Conecte o backend à rede `routing` desta composição (rede interna, sem publicação
   de porta, proxy público ou acesso direto pelo app). Preencha no servidor
   `OPEN_ROUTING_BASE_URL=http://valhalla:8002`, configure os tetos positivos
   `MOBILE_NAVIGATION_CAP_PER_TENANT_DAY`, `MOBILE_NAVIGATION_CAP_GLOBAL_DAY` e o
   intervalo `MOBILE_NAVIGATION_MIN_INTERVAL_SECONDS`, e reinicie o backend.
   O primeiro teto é por pátio ativo: o ERP multiplica pelo número de pátios ativos
   para obter o limite da organização. O teto global é compartilhado. Os contadores
   viram na data de negócio de São Paulo; o intervalo técnico padrão é 30 segundos.
5. No cabeçalho da plataforma, clique em **Mapa do app** para abrir o cartão de
   configurações. A opção **Mapa aberto (com rota
   aberta)** aparece habilitada. Selecione o grupo, informe o motivo e confirme.
   O app recebe a escolha no próximo bootstrap. Sem URL, o modo aberto permanece
   indisponível. Sem tetos positivos, as solicitações de rota são recusadas com
   limite de uso (429), sem alterar o modo escolhido e sem chamar o fornecedor.

O servidor não deve ter access log de corpos ou URLs contendo pedidos `/route`:
esses pedidos carregam localização. Restrinja o acesso à rede do backend. Não
publique a porta 8002. O healthcheck usa `/status`, sem coordenadas.
O serviço da receita usa o driver de logs `none` para não reter pedidos do motor;
não conecte um coletor de corpos nem habilite logs de acesso com localização.

## Atualização mensal

Agende no procedimento operacional uma atualização no primeiro dia de cada mês.
Execute novamente a etapa de preparação para baixar o extrato atualizado e gerar
`data-next`, enquanto a geração atual continua servindo. Valide `/status` e uma
rota em instância interna de homologação. Numa janela curta, pare `valhalla`,
renomeie `data` para `data-previous`, `data-next` para `data` e inicie `valhalla`.
Se a verificação falhar, volte à geração anterior. Remova a geração anterior apenas
após o aceite operacional. Não há agendamento ou atualização automática ativados
por esta receita.

O modo aberto consome recursos de servidor, disco e tráfego por uso. Tudo AWS
consome consultas de mapa e cálculo de rota por uso. Desligado mantém apenas
“Abrir no GPS”. Não há preço ou contratação implícita nesta configuração.

Para Tudo AWS, `AWS_LOCATION_MOBILE_MAP_KEY` deve ter escopo exclusivo de leitura
do mapa, validade e alarme. A chave que autoriza rotas fica em
`MOBILE_NAVIGATION_AWS_SERVER_KEY`, somente no servidor. Nunca reutilize a mesma chave;
o painel recusa essa configuração e, em produção, o servidor não sobe. O passo a passo
está em `docs/deployment.md`, seção "Navegação do app pela AWS". O escopo das chaves deve ser conferido pelo
operador na configuração do provedor, antes de habilitar o grupo.
