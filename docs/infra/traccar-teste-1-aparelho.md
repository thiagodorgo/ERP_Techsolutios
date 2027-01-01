# Traccar: ensaio com um Cantrack G500LS

Roteiro de preparação, 01/01/2027. Não autoriza execução nem gasto. Aplicam-se
D-DONO-3012-TRACCAR-TESTE, D-DONO-0101-VALHALLA-JUNTO-DO-TRACCAR e
D-DONO-0101-GPS-NO-AR-AMANHA. Antes de criar recursos: autorização do dono;
antes de entrada pública: [modelo de ameaças](traccar-modelo-de-ameacas.md),
junta de cinco unânime (`G-TRC-NLB`) e autorização do dono na hora.
Todos os valores entre `<...>` são marcadores, preenchidos em registro privado.
Nenhum identificador real, SMS recebido ou quadro bruto entra no Git.

## 1. Desenho e preparação

Uma EC2 **Linux arm64 em us-east-1**, região do ERP, em VPC de teste própria,
sem peering, VPN, Transit Gateway, papel IAM ou regras que alcancem produção.
Sub-rede privada sem NAT, IPv4 público, rota padrão para internet ou rota IPv6.
Um NLB público, em uma zona para este ensaio, é a entrada do aparelho. Ele não
é outra máquina EC2. Não há alta disponibilidade neste teste.

Começar com `t4g.large` (2 vCPU, 8 GiB), créditos **standard**, EBS gp3
criptografado de 40 GiB, IMDSv2 obrigatório, AMI arm64 atualizada e SSM Agent
atual já instalados. Sem chave SSH nem porta 22. Preparar a AMI e as imagens
fora dessa sub-rede: não instalar pacotes abrindo NAT temporário.

No console, com autorização, criar nesta ordem e registrar os IDs em privado:

1. VPC, DNS privado habilitado, uma sub-rede privada e uma pública; IGW e rota
   padrão **só na pública**. Tags de ambiente de teste em todos os recursos.
2. Endpoints de interface com DNS privado para `ssm`, `ssmmessages`, `ecr.api`,
   `ecr.dkr` e `logs`; endpoint gateway S3 associado à tabela privada. SG dos
   endpoints aceita 443 somente do SG da EC2. Agent atual dispensa `ec2messages`.
   Políticas limitam repositório, bucket e prefixos de teste; acesso às camadas
   de imagem do ECR pelo S3 também precisa ser permitido.
3. Papel da EC2: SSM, pull no ECR de teste, gravação no prefixo de backup e logs
   de teste. Nenhuma credencial de produção. Não conceder leitura de segredos
   do ERP. Saída da EC2 só aos endpoints e ao S3, não a redes de produção.
4. EC2 sem entrada de rede, disco com `DeleteOnTermination`; validar SSM Online.
   Subir inicialmente somente Traccar e seu PostgreSQL dedicado na própria EC2.
   Banco do ERP de teste é outro banco/serviço, com credenciais diferentes.
5. Criar NLB **com SG desde a criação**, IPv4, uma zona e um Elastic IP, sem
   listener por enquanto. EC2 só aceitará a porta confirmada do SG do NLB;
   SG do NLB inicialmente sem entrada. Saúde TCP usa a mesma porta.

O painel/REST 8082 fica publicado somente em loopback do host
(`127.0.0.1:8082:8082`); dentro do contêiner, `web.address=0.0.0.0`.
Não criar listener NLB, regra SG ou proxy público para 8082, 3200, 5432 ou
Valhalla. A API de produção e seu banco não participam nem do teste manual.

### Imagem conferida, sem substituir por latest

Usar exatamente o índice de `docker-compose.traccar.yml:45`:

```text
traccar/traccar:6.16.0@sha256:03ebb7ed2b219d4f25c326873bd022f5062f80bcae622a9d9422846b51951eda
```

Leitura HTTPS do manifesto público em 01/01/2027, sem executar Docker:
`GET https://registry-1.docker.io/v2/traccar/traccar/manifests/sha256:03ebb7ed2b219d4f25c326873bd022f5062f80bcae622a9d9422846b51951eda`,
com Accept OCI index e autenticação anônima do registro. Resultado
`application/vnd.oci.image.index.v1+json`, contendo:

| Plataforma | Manifesto filho |
|---|---|
| linux/arm64 | `sha256:444a4676069c9c6793003ac63d43cb610eb536ab204fe5acacc8dede644f18f4` |
| linux/amd64 | `sha256:a32a4e0a0656a3fc9ba0b23e9e741be2fab76d85c5208b6adfeef7ab473979e8` |

Portanto arm64 está disponível. O operador deve espelhar **o índice e todos os
filhos** no ECR privado, preservando os bytes/digest, antes do ensaio. Comparar
o digest devolvido pelo ECR com o índice acima; diferença bloqueia o deploy.
Usar `<ECR_TRACCAR>@sha256:03ebb7ed2b219d4f25c326873bd022f5062f80bcae622a9d9422846b51951eda`
e `platform: linux/arm64`. Se uma futura imagem não contiver arm64, registrar a
evidência e usar AMI x86/`t3.large`, recalculando custo; sem emulação silenciosa.

### Configuração do serviço

Criar um Compose **de teste**, sem reutilizar o overlay DEV como está. Ele
habilita apenas OsmAnd e cadastro automático (`infra/traccar/dev/traccar.xml:17`
e `:27`), que não servem a este ensaio. O artefato de implantação deve conter:

| Serviço | Limite rígido de RAM inicial | Rede e persistência |
|---|---:|---|
| Traccar | 1536 MiB, JVM `-Xmx1024m` | ECR no digest acima; XML somente leitura; logs rotativos |
| PostgreSQL do Traccar | 768 MiB | volume EBS; 5432 só na rede interna; usuário exclusivo |
| API ERP de teste, se instalada nesta EC2 | 1024 MiB | 3200 só da ponte; imagem arm64 validada |
| PostgreSQL ERP de teste, se local | 768 MiB | volume próprio; nunca credencial do Traccar |
| Redis e web de teste, se locais | 128 MiB cada | sem publicação fora de loopback |
| SO, agentes e reserva | restante, pelo menos 2 GiB | alarme de memória; não usar swap como capacidade |

Em Compose usar `mem_limit` em cada serviço; verificar `HostConfig.Memory` após
subir. Serviços com `restart: unless-stopped`, rotação de logs (`max-size: 10m`,
`max-file: 3`), sem modo privileged, socket Docker ou credencial AWS montados.
Traccar e banco em rede `internal: true`; espelhamento/pull ocorre pelo host.
No XML de teste, JDBC PostgreSQL dedicado, `database.registerUnknown=false`,
`protocols.enable=gt06` **ou** `eelink`, porta correspondente (5023 ou 5064),
`geocoder.enable=false`. Publicar **somente** a porta do protocolo escolhido.
Não publicar 5055 nem usar OsmAnd, inclusive para conferir o ensaio.

Base executável para salvar como `compose.teste.yml` na EC2 autorizada, depois
de espelhar também PostgreSQL arm64 no ECR por digest. O arquivo de ambiente
local, modo 0600, fornece `IMAGEM_TRACCAR`, `IMAGEM_POSTGRES`, `SENHA_DB`,
`PROTOCOLO` e `PORTA`. `IMAGEM_TRACCAR` é a referência ECR exata acima;
`PROTOCOLO/PORTA` só podem ser `gt06/5023` ou `eelink/5064`, conforme a seção 2.
Não iniciar antes de preencher e revisar esses marcadores em privado.

```yaml
services:
  db:
    image: ${IMAGEM_POSTGRES:?imagem ECR arm64 presa por digest}
    platform: linux/arm64
    restart: unless-stopped
    mem_limit: 768m
    environment:
      POSTGRES_DB: traccar
      POSTGRES_USER: traccar
      POSTGRES_PASSWORD: ${SENHA_DB:?segredo local de teste}
      TZ: UTC
    volumes: [pgdata:/var/lib/postgresql/data]
    networks: [privada]
    logging:
      options: {max-size: 10m, max-file: "3"}
  traccar:
    image: ${IMAGEM_TRACCAR:?referencia ECR com o digest 03ebb7ed completo}
    platform: linux/arm64
    restart: unless-stopped
    mem_limit: 1536m
    environment:
      JAVA_TOOL_OPTIONS: -Xmx1024m
      CONFIG_USE_ENVIRONMENT_VARIABLES: "true"
      DATABASE_DRIVER: org.postgresql.Driver
      DATABASE_URL: jdbc:postgresql://db:5432/traccar
      DATABASE_USER: traccar
      DATABASE_PASSWORD: ${SENHA_DB:?segredo local de teste}
      DATABASE_REGISTER_UNKNOWN: "false"
      PROTOCOLS_ENABLE: ${PROTOCOLO:?gt06 ou eelink}
      GT06_PORT: "5023"
      EELINK_PORT: "5064"
      WEB_ADDRESS: 0.0.0.0
      WEB_PORT: "8082"
      GEOCODER_ENABLE: "false"
      TZ: UTC
    ports:
      - "127.0.0.1:8082:8082"
      - "${PORTA:?porta confirmada}:${PORTA:?porta confirmada}/tcp"
    networks: [privada]
    logging:
      options: {max-size: 10m, max-file: "3"}
networks:
  privada: {internal: true}
volumes:
  pgdata: {}
```

Usar PostgreSQL **16** espelhado por digest (não trocar a versão principal com
volume existente). Na sessão SSM, no diretório desses arquivos: `docker compose
--env-file teste.env -f compose.teste.yml config --quiet`; depois subir somente
`db` com `up -d db`, conferir `docker compose --env-file teste.env -f
compose.teste.yml exec -T db pg_isready -U traccar -d traccar`, e então `up -d
traccar` com os mesmos argumentos. Não imprimir `config` sem `--quiet`, pois
expandiria a senha. Conferir logs sem exportá-los e o painel via túnel antes
da janela de rede. `stop traccar` com os mesmos argumentos interrompe o serviço;
não usar `down -v` como rotina de parada: apagaria o banco.

Essa base ainda precisa ser validada na implantação B-TRC-06, assim como a AMI;
não foi executada nesta entrega. A ponte só é ligada após incluir a API de
teste na rede privada e seus parâmetros de forward, descritos na seção 3.

### Painel somente pelo SSM

No computador autorizado, com AWS CLI e Session Manager plugin, abrir o túnel:

```bash
aws ssm start-session --region us-east-1 --target <EC2_TESTE> \
  --document-name AWS-StartPortForwardingSession \
  --parameters '{"portNumber":["8082"],"localPortNumber":["18082"]}'
```

Abrir `http://127.0.0.1:18082`, criar administrador exclusivo com senha aleatória,
desativar registro público e cadastrar o aparelho antes de qualquer abertura.
Fechar o terminal encerra o túnel. CloudTrail registra StartSession; o conteúdo
de um túnel de portas não é gravado pelo Session Manager. Auditoria do painel
precisa ser tratada separadamente. Não copiar senha para comandos ou diário.

## 2. Confirmar o protocolo sem abrir duas portas

O G500LS pode vir com firmware GT06 ou Eelink. O rótulo comercial não prova o
protocolo. **Tentar primeiro GT06/5023**, pois foi o protocolo inicialmente
informado na D-DONO-3012-TRACCAR-TESTE; a decisão de janeiro reabriu a confirmação.
Se o manual/fornecedor do firmware indicar Eelink antes do teste, começar por
5064 e registrar essa evidência. SMS aceito não prova o protocolo da conexão.

Preferir observar a primeira conexão numa rede de bancada isolada antes de
abrir internet. Se depender da rede móvel, a junta precisa autorizar uma janela
diagnóstica de **até 60 segundos**, com o aparelho já cadastrado. Abrir só TCP
5023 no NLB e no alvo, programar o aparelho para `<ENDERECO_TESTE>,<PORTA>` e
observar o primeiro payload. Não abrir UDP nem intervalos de portas.

Pela sessão SSM no host, durante a janela (não publicar o resultado):

```bash
sudo timeout 45 tcpdump -i any -nn -s 96 -c 8 -XX 'tcp dst port 5023'
```

É captura do próprio aparelho de teste, sem gerar tráfego. SYN/ACK sem payload
não basta: remontar o início do fluxo se segmentado e confrontar com o decoder
da versão. GT06 inicia tipicamente `78 78` (há variante `79 79`); Eelink `67 67`.
Validar também comprimento/tipo e decodificação no Traccar. Nunca colar o hex
inteiro: ele pode conter identificador e localização. Registrar só protocolo,
hora UTC e sucesso/erro. Desligar o log de diagnóstico depois da observação.

**Se der Eelink, ou nada conclusivo em 45 s, fechar 5023 no mesmo minuto**:
executar a revogação abaixo, apagar o listener e confirmar a remoção da regra.
Só depois trocar XML/publicação/target group para 5064 e repetir a janela,
com nova autorização se necessária. Não deixar ambas abertas para descobrir.
Quadro desconhecido mantém tudo fechado e exige manual do firmware.

```bash
aws ec2 revoke-security-group-ingress --region us-east-1 \
  --group-id <SG_NLB_TESTE> --protocol tcp --port 5023 --cidr <CIDR_AUTORIZADO>
aws elbv2 delete-listener --region us-east-1 --listener-arn <LISTENER_5023_TESTE>
aws ec2 revoke-security-group-ingress --region us-east-1 \
  --group-id <SG_EC2_TESTE> --protocol tcp --port 5023 --source-group <SG_NLB_TESTE>
```

Deixar esses comandos preenchidos em privado e um operador pronto **antes** da
janela; se não conseguir fechar, parar a EC2. Não depender só do SG para cortar
conexões existentes. Para Eelink, usar 5064 e os IDs próprios. Abertura definitiva:
um target group TCP e um listener na porta confirmada, SG NLB só nessa porta,
SG EC2 só do NLB. Preferir CIDR de saída móvel confirmado; se a operadora usar
endereços variáveis, exposição ampla precisa constar na aprovação da junta.
8082, 3200, 5432, 22, 5055 e a porta descartada permanecem fechadas.

## 3. Lista do carro e SMS

- Chip TIM com dados/SMS ativos, APN confirmada no contrato do chip, PIN
  desativado conforme manual; alimentação OBD e cobertura 4G verificadas.
- Registrar em privado modelo, firmware e manual exato. Cadastrar no painel
  Traccar o identificador real e, no ERP **de teste**, instância, vínculo da
  viatura e operador no período da volta, antes de abrir a porta.
- Conferir com o manual do firmware cada SMS abaixo. São **modelos de sintaxe
  da família**, não comandos certificados do G500LS deste ensaio: não enviar
  por tentativa. Se a sintaxe divergir, usar a do manual e anexar a confirmação
  em registro privado. Não inferir comando SMS a partir de GT06/Eelink.

| Intenção | Modelo `COMANDO,...#` a validar antes de enviar |
|---|---|
| APN | `APN,<APN_TIM>,<USUARIO_APN>,<SENHA_APN>#` (campos opcionais conforme manual) |
| Servidor TCP | `SERVER,1,<ENDERECO_TESTE>,<PORTA_CONFIRMADA>,0#` (significado de 1 e 0 depende do firmware) |
| Intervalo inicial em movimento | `TIMER,60#` (confirmar unidade e eventual segundo intervalo) |
| Fuso UTC | `GMT,E,0#` (confirmar representação de UTC) |
| Reinício | `RESET,<PARAMETROS_SE_EXIGIDOS>#` (há firmware que usa `RESET#`) |

`<ENDERECO_TESTE>` é o DNS do NLB se firmware aceitar DNS, ou o único EIP do
teste se exigir endereço numérico. `<PORTA_CONFIRMADA>` é 5023 **ou** 5064.
Guardar configuração anterior em privado; enviar um SMS por vez, esperar ACK,
consultar configuração pelo comando do manual e só reiniciar por último.
Não enviar reset de fábrica nem comando de corte de motor. Enquanto o manual
não for confirmado, SMS/volta ficam bloqueados; os exemplos não substituem essa
confirmação. Limites adaptativos do ERP são outra validação, não parte do SMS.

Volta curta em local seguro: passageiro acompanha, motorista não opera tela.
Esperar fix GNSS ao ar livre, registrar início/fim UTC, conferir 2–3 pontos,
sentido, velocidade/unidade, atualização no intervalo combinado, parada e
retomada. Comparar painel do Traccar e mapa ERP de teste; posição antiga,
sem fix ou sem operador não vira pin válido por artifício.

### Como chega ao mapa ERP

Traccar decodifica o TCP e envia JSON para
`http://<API_PRIVADA_TESTE>:3200/ingest/traccar/v1/positions`, com
`X-Traccar-Forward-Token` gerado para este teste (mínimo 32 caracteres). Eventos
usam `/ingest/traccar/v1/events` e o mesmo segredo. `FORWARD_TYPE=json`, retry
ligado; segredo entra por ambiente protegido, nunca URL/XML/Git. Ligar
`TRACCAR_INGEST_ENABLED=true` e `ERP_VEHICLE_TRACKING_ENABLED=true`, definir host **privado**, instância e segredo
somente na API de teste. Banco ERP de teste usa migrações e papel próprios.
Se o ERP for em outra infraestrutura, ela deve ser **de teste**, com caminho
privado aprovado; nunca liberar a EC2 para a API de produção para completar o ensaio.

O código resolve o vínculo e o operador no instante do fix; grava localização
e recibo na mesma transação; publica `field_location.updated`. Conferir 204,
o carro na coordenada em `GET /api/v1/operations/vehicle-positions` com sessão de teste (a
organização precisa de Frota, telemetria e rastreamento contratado) e o carro no mapa real,
com mocks desligados. `GET /api/v1/field-locations/latest` é só do celular: não traz o rastreador.
202 significa quarentena, **não** aprovação do ponto. Conferir motivo; sem
operador/vínculo no instante, corrigir o cadastro e gerar novo ponto.

Desfazer: fechar listener e regras, interromper Traccar/forward, retirar o
aparelho OBD com carro parado e restaurar por SMS a configuração anterior
conforme manual. Revogar vínculo e segredo de teste. Não apontar para servidor
público de demonstração nem manter rastreamento após a volta sem finalidade.

## 4. Valhalla, operação e custo aberto

**Valhalla vai na mesma EC2, implantado junto com o Traccar**, conforme decisão
nova; não criar segunda máquina. Antes da implantação conjunta, parar e trocar
para `r7g.xlarge` (4 vCPU/32 GiB), manter discos e aumentar gp3 para 120 GiB
apenas após medir o recorte de mapas. Reservar 20 GiB para Valhalla, 2 GiB para
Traccar, 1 GiB para cada banco, 2 GiB para API e até 256 MiB para Redis/web,
com pelo menos 4 GiB para SO e reserva. Validar imagens arm64 de **todos** os
serviços. Construir tiles fora da EC2; importação, recorte, digest da imagem e
licença/atualização dos mapas são lacunas de implantação. Não prometer que
Brasil inteiro cabe. Se o recorte exceder limite, aumentar o tipo da **mesma**
EC2 e revisar custo antes de ligar. HTTP do Valhalla só na rede privada;
opção aberta do app fica desabilitada até a implantação conjunta validada.

Backup: PostgreSQL do Traccar dedicado, `pg_dump -Fc` diário para prefixo S3 de
teste cifrado, acesso mínimo, retenção **14 dias**. Backup também antes de
atualização; testar restore em banco descartável e medir RPO <=24 h/RTO alvo
2 h antes da volta. Falha de backup bloqueia o teste. Localizações têm expurgo
90 dias, backups até 14 depois do expurgo; programar e provar o expurgo, não
confundir rotação do log com retenção do banco. No fim do teste, destinação do
backup e prazo de exclusão entram no registro LGPD. Nunca snapshot da produção.

Atualizar em janela: fechar entrada, parar forward, backup/restore conferido,
espelhar novo índice ECR preservado, revisar notas/migração, atualizar serviço,
testar aparelho e ponte antes de reabrir. Rollback usa imagem anterior **e**
restore compatível se houve migração. AMI/patches por substituição controlada,
sem NAT; preservar banco e testar recuperação. Nunca atualizar por `latest`.

Alarmes antes da abertura: status EC2 != OK, memória >80% por 5 min, disco >80%,
OOM/restart, saúde NLB sem alvo, conexões ativas anormais (>20 neste ensaio),
401/429/503 da ingestão, quarentena >0, aparelho sem ponto por >5 min durante a
volta, backup sem sucesso em 26 h e orçamento em 80%/100%. CloudWatch Agent é
necessário para memória/disco; limite da ponte não limita socket do aparelho.
Notificação deve ter destinatário privado confirmado e teste de entrega.
Se excesso, spoofing ou localizações suspeitas: fechar listener, parar serviço,
preservar evidência mínima restrita e acionar responsável; não testar ataque.

Estimativa pública ilustrativa, USD, 730 h/mês, us-east-1, Linux On-Demand,
**preços em 01/01/2027: a conferir com a conta aberta**. Não inclui impostos,
câmbio, chip/plano móvel ou créditos; não é preço contratado. Antes do “pode”,
conferir calculadora, conta, tipo, recorte e consumo e registrar a aprovação.

| Componente | Conta mensal ilustrativa | USD |
|---|---|---:|
| EC2 t4g.large | 730 × 0,0672 | 49,06 |
| gp3 40 GiB | 40 × 0,08 | 3,20 |
| 5 endpoints de interface, 1 AZ | 5 × 730 × 0,01 | 36,50 |
| NLB 1 AZ | 730 × 0,0225 | 16,43 |
| Reserva 1 NLCU contínua | 730 × 0,006 | 4,38 |
| 1 IPv4 público do NLB | 730 × 0,005 | 3,65 |
| Logs, alarmes, ECR, S3/backups e tráfego | provisão, ajustar ao volume real | 10,00 |
| **Total único do cenário inicial** | soma arredondada | **123,22** |

S3 gateway sem hora cobrada; interface endpoints e NLB continuam cobrando com
EC2 parada. Valhalla: substituir a linha EC2 por `730 × 0,2142 = 156,37` e gp3
por `120 × 0,08 = 9,60`: total conjunto ilustrativo **236,93/mês, a conferir**,
antes de tráfego/tiles adicional. Não somar os dois cenários. Sem ALB, NAT ou
RDS neste orçamento de ensaio; isso não muda a decisão de banco dedicado de
produção. Desenho final de produção, disponibilidade e custo passam pela junta.

## 5. Desligar e apagar o ambiente

Com IDs verificados e exclusivamente de teste, primeiro fechar a porta como
na seção 2 (usar 5064 se confirmada); então parar os serviços na sessão SSM e
guardar somente a evidência autorizada. Comandos de infraestrutura abaixo são
para o operador autorizado, não foram executados na preparação documental.

```bash
aws ec2 stop-instances --region us-east-1 --instance-ids <EC2_TESTE>
```

Parar EC2 corta serviço, mas **não** encerra custo de disco/NLB/endpoints. Para
desmontar, depois da decisão de retenção LGPD e backup final necessário:

```bash
aws elbv2 delete-load-balancer --region us-east-1 --load-balancer-arn <NLB_TESTE>
aws elbv2 wait load-balancers-deleted --region us-east-1 --load-balancer-arns <NLB_TESTE>
aws elbv2 delete-target-group --region us-east-1 --target-group-arn <TG_TESTE>
aws ec2 release-address --region us-east-1 --allocation-id <EIP_TESTE>
aws ec2 terminate-instances --region us-east-1 --instance-ids <EC2_TESTE>
aws ec2 wait instance-terminated --region us-east-1 --instance-ids <EC2_TESTE>
aws ec2 delete-volume --region us-east-1 --volume-id <VOLUME_TESTE_REMANESCENTE>
aws ec2 delete-snapshot --region us-east-1 --snapshot-id <SNAPSHOT_TESTE_EXPIRADO>
aws ecr batch-delete-image --region us-east-1 --repository-name <REPO_EXCLUSIVO_TESTE> --image-ids imageDigest=<DIGEST_TESTE>
aws ecr delete-repository --region us-east-1 --repository-name <REPO_EXCLUSIVO_TESTE>
aws logs delete-log-group --region us-east-1 --log-group-name <LOG_GROUP_TESTE>
aws cloudwatch delete-alarms --region us-east-1 --alarm-names <ALARMES_TESTE>
aws ec2 delete-vpc-endpoints --region us-east-1 --vpc-endpoint-ids <ENDPOINTS_EXCLUSIVOS_TESTE>
```

Apagar cada objeto/versão S3 pelo ID exato após retenção (`aws s3api
delete-object --bucket <BUCKET_TESTE> --key <CHAVE_EXATA> --version-id
<VERSAO_EXATA>`); conferir também delete markers e uploads incompletos antes de
`aws s3api delete-bucket --bucket <BUCKET_TESTE> --region us-east-1`. Sem exclusão
recursiva/curinga. No console, conferir por tags e remover, nesta ordem, ENIs
já liberadas dos endpoints/NLB, regras/SGs, rotas/tabelas privadas, sub-redes,
IGW desanexado e VPC exclusiva; perfil/papel IAM, políticas, notificações e
orçamento exclusivos. Aguardar liberação das dependências em vez de forçar.
Não apagar recurso compartilhado. Conferir discos, EIPs, snapshots, versões S3,
ECR e cobrança residual; recursos sob retenção ficam listados com prazo e dono.

## 6. O que falta para produção

Implantação/AMI/Compose de teste validados; manual e SMS do firmware confirmados;
chip ativo; autorização de gasto/abertura; junta de cinco e tratamento das
lacunas do modelo de ameaças; restauração, expurgo e alarmes medidos; validação
da ponte/mapa sem mocks e do Valhalla conjunto. Para produção também: decisão
de disponibilidade/banco dedicado, reconciliação, perfis/comandos homologados,
revisão LGPD e isolamento operacional, migração aprovada e credenciais próprias.
Um ensaio bem-sucedido não libera apontar o forward para produção.
