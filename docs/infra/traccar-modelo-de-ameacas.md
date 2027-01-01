# Traccar: modelo de ameaças do ensaio de um aparelho

Rascunho para a junta de cinco (`G-TRC-NLB`), 01/01/2027. Não é aprovação de
porta pública nem prova de infraestrutura implantada. Escopo: G500LS com chip
TIM, uma EC2 de teste arm64 em us-east-1, PostgreSQL dedicado do Traccar,
ponte privada para ERP de teste; Valhalla futuramente na **mesma** EC2.
As referências abaixo foram lidas no código do ramo desta documentação;
nenhum teste de ataque, AWS ou Docker foi executado.

## Fronteiras e bens protegidos

Internet/aparelho → NLB público → TCP GT06 5023 **ou** Eelink 5064 → Traccar →
HTTP de ingestão privado 3200 → ERP de teste → banco ERP de teste. Banco do
Traccar só é acessado pelo Traccar; navegador ERP não fala diretamente com ele.
Operador → IAM/SSM → loopback 8082. Produção fica fora dessa rede e sem credenciais
nessa máquina. Valhalla só recebe chamada privada, com RAM limitada.

Público: somente DNS/EIP do NLB e **uma** porta TCP confirmada, após aprovação.
5055 nunca abre. Painel/REST 8082 só por túnel SSM; banco, ingestão, SSH e
Valhalla não são públicos. Na descoberta, uma janela de até 60 s, uma porta por
vez, aparelho cadastrado, fechamento preparado; não abrir ambas para observar.
Dados sensíveis: identificador do aparelho, trajetos, pontos, horários,
vínculos a veículo/operador, senha do painel e segredo da ponte.

## Tratamento existente e lacunas para decisão

“Existente” significa comportamento no código, não configuração AWS comprovada.

| Ameaça | O código já trata (arquivo:linha) | Lacuna e ação exigida antes da abertura |
|---|---|---|
| **L-01: falsificação de aparelho** | Vínculo é procurado no servidor em `src/integrations/traccar/traccar-ingestion.repository.ts:93`; resolução e confirmação em transação em `src/integrations/traccar/traccar-ingestion.service.ts:376` | GT06/Eelink neste desenho não autenticam criptograficamente o aparelho. IMEI/identificador pode ser forjado; cadastro prévio e segredo do forward não autenticam o transmissor. Homologar firmware; considerar APN privada/VPN da operadora, detecção de salto/duplicação e resposta. Junta precisa aceitar explicitamente o risco residual do ensaio. Não usar localização isolada para cobrança ou punição. |
| **L-02: desconhecido ou vínculo errado** | `recordQuarantine` guarda episódio, motivo e digest, sem payload/coordenadas, em `src/integrations/traccar/traccar-ingestion.repository.ts:191`; 202 é quarentena em `src/integrations/traccar/traccar-ingest.app.ts:149`; posição exige operador no instante em `src/integrations/traccar/traccar-ingestion.service.ts:430` | Traccar deve ignorar não cadastrado com `database.registerUnknown=false`. O XML DEV em `infra/traccar/dev/traccar.xml:25` tem **true** e não serve ao teste. Cadastrado no Traccar mas sem vínculo válido no ERP vai para quarentena; ignorado no Traccar nem chega nela. Medir configuração efetiva e responsável pela triagem; não atribuir organização a partir do corpo recebido. |
| **L-03: excesso de conexões e mensagens** | Token bucket, concorrência por processo e 429 em `src/integrations/traccar/traccar-rate-limit.ts:25` e `:79`; limite JSON e autenticação antes do processamento em `src/integrations/traccar/traccar-ingest.app.ts:253` | Proteção é da ponte HTTP, não do socket TCP público, parser Java ou banda. Definir limites de conexão/idle do Traccar, RAM/JVM, alarmes NLB e orçamento; validar capacidade com teste autorizado próprio em outro mandato. SG não limita taxa e WAF não filtra este protocolo TCP. Não prometer proteção DDoS completa. |
| **L-04: roubo/reuso do segredo da ponte** | Header único e recusa de Authorization/repetição em `src/integrations/traccar/traccar-forward-auth.ts:63`; SHA-256 e timingSafeEqual em `:74`; rotação previous com vencimento em `:76`; mínimo 32 caracteres e máximo 72 h para previous em `src/config/env.ts:521` e `:534` | Gerar segredo exclusivo de teste, distribuição restrita, arquivo de ambiente protegido ou injeção equivalente, sem histórico/log/Git. Rede privada não substitui autenticação; comprometimento do host compromete ambos os serviços. Ensaiar rotação/revogação sem revelar valor. HTTP privado não oferece sigilo contra comprometimento da rede/host; decidir TLS privado para produção. |
| **L-05: ponto repetido, inválido ou erro com gravação** | Validar fix em `src/integrations/traccar/traccar-ingestion.service.ts:414`; recibos em transação e publicação depois do commit em `:507`; porta de commit implementada em `src/integrations/traccar/traccar-ingest.app.ts:89` | Não confundir recibo idempotente com autenticidade do GPS. Falha/COMMIT ambíguo e reenvio exigem reconciliação medida no ambiente de teste; não afirmar que este documento provou atomicidade em banco. |
| **L-06: vazamento de localização e LGPD** | Logger usa allowlist sem headers/corpo e remove query em `src/integrations/traccar/traccar-ingest.logger.ts:17` e `:42`; quarentena mínima em `src/integrations/traccar/traccar-ingestion.repository.ts:191` | Logs próprios do Traccar, captura de quadros, SSM, backups e telas não herdam essa proteção. Minimizar coleta, finalidade/base legal e informação ao condutor; acesso por função, trilha restrita, criptografia EBS/S3, 90 dias de pontos e 14 de backup com expurgo comprovado. Captura só durante diagnóstico, privada, apagada após classificação; nunca IMEI, coordenada ou hex bruto no repositório. Procedimento de direitos/incidente e transferência de dados para us-east-1 precisa de revisão LGPD. |
| **L-07: painel ou administração públicos** | Listener ERP desligado por padrão e host loopback em `src/config/env.ts:421`; bootstrap usa host configurado em `src/integrations/traccar/traccar-ingest.bootstrap.ts:44` | Nenhuma regra AWS nasce do código. Publicação 8082 só em loopback, SSM por IAM mínimo, conta exclusiva no painel, sem registro público, sem 22. CloudTrail registra API SSM; conteúdo do túnel de portas não é auditado pelo SSM. Validar isolamento sem acessar produção. |
| **L-08: falta de alarme, backup ou desligamento** | Status/eventos no overlay DEV em `docker-compose.traccar.yml:58` são configuração de demonstração, não alarme operacional | Criar/testar alarmes e destinatário; backup diário, restore e retenção 14 dias; falta de sinal não prova furto. Critérios e comandos no roteiro. Sem alarme/restore ou fechamento preparado, não abrir. |
| **L-09: Valhalla derruba o rastreamento** | Não há implantação conjunta neste diff; o overlay atual só descreve Traccar | Mesma EC2 exige redimensionar, limites rígidos por serviço, reserva de SO, tiles de recorte medido e imagens arm64 validadas. API Valhalla privada e opção aberta do app desligada até validação conjunta. Falha de um serviço não deve consumir a RAM do outro. |
| **L-10: dependência externa ou movimento para produção** | Overlay DEV separa redes internas em `docker-compose.traccar.yml:18` e usa variáveis obrigatórias de segredo em `:52` | VM de teste em VPC própria sem NAT/rota de produção, endpoints privados com políticas mínimas e ECR no mesmo digest. Nenhuma permissão/credencial do banco ou API de produção. Provar a cópia de imagem e o isolamento de implantação; código de DEV não prova VPC de produção. |

## Alarmes e resposta

Operador acompanha a volta e recebe alarme testado de ausência de ponto >5 min,
quarentena >0, falhas 401/429/503, alvo NLB não saudável, conexões >20, OOM,
memória/disco >80%, status EC2 e backup atrasado. Esses limiares são iniciais
do ensaio; medir falsos positivos e documentar ajuste. Alarme de orçamento em
80% e 100% não interrompe gasto automaticamente. Não existe automação de
resposta implantada por esta documentação.

Suspeita de spoofing, carga excessiva, vazamento ou porta errada: revogar regra,
apagar listener e parar Traccar/EC2 se houver conexão persistente; revogar
forward e credenciais comprometidas; preservar evidência mínima cifrada e
restrita; acionar responsável de operação/privacidade. Não continuar a volta
para “ver se melhora”. Comandos e inventário de limpeza:
[roteiro, seções 2 e 5](traccar-teste-1-aparelho.md).

## Evidência que a junta deve exigir

1. Firmware/manual e protocolo confirmados, cadastro anterior à abertura,
   porta única e fechamento em até um minuto; 5055 e painel não públicos.
2. Aceite explícito do risco de identificador forjado, limites de conexão e
   tratamento de desconhecidos/quarentena; segredo de teste e revogação.
3. Desenho EC2/Valhalla, RAM e recorte de tiles; VPC sem produção/NAT, imagem
   ECR com digest preservado, SSM e permissões mínimas comprovadas.
4. Alarmes entregues, backup/restore, retenção/expurgo e procedimento LGPD.
5. Ponta a ponta até mapa ERP de teste, sem mocks, e desligamento medido.

L-01 a L-10 continuam lacunas de implantação/validação até essa evidência.
Nenhum voto nem autorização de produção está implícito neste rascunho.
