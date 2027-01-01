import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../../core/navigation/navigation_launcher.dart' as gps;
import '../../../core/network/connectivity_repository.dart';
import '../../../core/sync/sync_models.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../domain/work_order_models.dart';
import '../domain/work_order_steps.dart';
import 'abrir_no_gps_button.dart';

/// B-GUI-FID1 — o que a vista do detalhe da OS recebe pronto da tela
/// (`work_order_detail_screen.dart`), pela maquete aprovada
/// `os-detalhe-app-3opcoes.reference.html`.
///
/// A vista SÓ desenha: a permissão, a ação principal e o que aparece chegam
/// decididos pela tela. Nada é inventado (F2): sem veículo, sem prazo ou sem
/// telefone, o cartão some; não há tipo do veículo, distância nem tempo (o
/// servidor não tem nenhum dos três).

/// O veículo atendido, como o B-GUI-D1 o entrega ao app: a placa SEM os 2
/// caracteres finais (os que o guincheiro digita na chegada), o modelo e a cor.
/// Hoje o app não recebe o veículo (a lista não o manda), e o cartão some.
class DetalheOsVeiculo {
  const DetalheOsVeiculo({required this.plate, this.model, this.color});

  final String plate;
  final String? model;
  final String? color;
}

/// A ação da barra fixa.
enum DetalheOsAcao {
  /// A iniciar: abre o check-in na execução, sem mudar a situação.
  iniciar,

  /// Em rota, no local, em atendimento ou pausada: abre a execução.
  continuar,

  /// OS que não muda mais: abre o histórico.
  verHistorico,

  /// Sem permissão de mudar a situação: só o "Mapa".
  nenhuma,
}

/// A vistoria da OS, pronta para a linha "Vistoria".
class DetalheOsVistoria {
  const DetalheOsVistoria({
    required this.title,
    this.statusLabel,
    required this.tone,
    required this.onOpen,
  });

  final String title;

  /// Nulo: a OS não tem vistoria vinculada (a linha abre a lista de vistorias).
  final String? statusLabel;
  final PillTone tone;
  final VoidCallback onOpen;
}

/// Tudo o que o detalhe desenha. A tela calcula uma vez.
class DetalheOsViewProps {
  const DetalheOsViewProps({
    required this.wo,
    required this.now,
    required this.onBack,
    required this.onMap,
    required this.acao,
    required this.historico,
    required this.localizacao,
    this.vehicle,
    this.slaDueAt,
    this.offline = false,
    this.pendingSync = false,
    this.stale = false,
    this.onRefresh,
    this.conflictPanel,
    this.towIntakeRevision,
    this.onAcao,
    this.onUnableToStart,
    this.onServiceDoor,
    this.onApprovalRequest,
    this.vistoria,
    this.atribuicao,
    this.fotosAutoridade,
    this.gpsEntrega = false,
  });

  final WorkOrder wo;

  /// O relógio da tela (o prazo restante); os testes fixam.
  final DateTime now;

  /// Chegam com o B-GUI-D1; hoje nulos, e os cartões somem.
  final DetalheOsVeiculo? vehicle;
  final DateTime? slaDueAt;

  // As faixas: sem sinal, alterações aguardando envio, dados desatualizados.
  final bool offline;
  final bool pendingSync;
  final bool stale;
  final VoidCallback? onRefresh;

  /// O cartão de conflito de hoje, com as 3 saídas (ou "Chegada não
  /// confirmada"), no alto do corpo.
  final Widget? conflictPanel;
  final Widget? towIntakeRevision;

  final VoidCallback onBack;
  final VoidCallback onMap;
  final DetalheOsAcao acao;
  final VoidCallback? onAcao;

  /// "Não foi possível iniciar" (em rota, com permissão de mudar a situação).
  final VoidCallback? onUnableToStart;

  /// "Diagnóstico e peças" (OS de socorro em atendimento ou pausada).
  final VoidCallback? onServiceDoor;

  /// "Solicitar aprovação" (OS que ainda muda, com permissão de pedir).
  final VoidCallback? onApprovalRequest;

  final DetalheOsVistoria? vistoria;

  /// A OS está na perna de entrega: o pátio e o "Abrir no GPS" até ele.
  final bool gpsEntrega;

  /// O histórico: nulo enquanto carrega.
  final List<WorkOrderTimelineEvent>? historico;

  /// As peças de hoje, prontas: a localização operacional e a atribuição de
  /// viatura e equipe (só para quem atribui).
  final Widget localizacao;
  final Widget? atribuicao;

  /// As fotos do pedido da autoridade (só para quem pode ver).
  final Widget? fotosAutoridade;

  String? get phone {
    final p = wo.customerPhone?.trim();
    return p == null || p.isEmpty ? null : p;
  }
}

// ---------------------------------------------------------------------------
// Os textos (com acento) e os tons
// ---------------------------------------------------------------------------

/// A situação no selo do cabeçalho ("A iniciar" para agendada e despachada,
/// como no desenho aprovado).
String detalheOsSituacao(WorkOrderStatus s) => switch (s) {
  WorkOrderStatus.scheduled || WorkOrderStatus.dispatched => 'A iniciar',
  WorkOrderStatus.enRoute => 'A caminho',
  WorkOrderStatus.arrived => 'No local',
  WorkOrderStatus.inService => 'Em atendimento',
  WorkOrderStatus.paused => 'Pausada',
  WorkOrderStatus.pendingApproval => 'Aguardando aprovação',
  WorkOrderStatus.completed => 'Concluída',
  WorkOrderStatus.approved => 'Aprovada',
  WorkOrderStatus.rejected => 'Rejeitada',
  WorkOrderStatus.exception => 'Exceção',
  WorkOrderStatus.cancelled => 'Cancelada',
};

PillTone detalheOsSituacaoTom(WorkOrderStatus s) => switch (s) {
  WorkOrderStatus.scheduled || WorkOrderStatus.dispatched => PillTone.scheduled,
  WorkOrderStatus.enRoute => PillTone.purple,
  WorkOrderStatus.arrived || WorkOrderStatus.inService => PillTone.local,
  WorkOrderStatus.completed || WorkOrderStatus.approved => PillTone.done,
  WorkOrderStatus.rejected ||
  WorkOrderStatus.exception ||
  WorkOrderStatus.cancelled => PillTone.danger,
  _ => PillTone.warning,
};

String detalheOsPrioridade(WorkOrderPriority p) => switch (p) {
  WorkOrderPriority.low => 'Prioridade Baixa',
  WorkOrderPriority.normal => 'Prioridade Normal',
  WorkOrderPriority.high => 'Prioridade Alta',
  WorkOrderPriority.critical => 'Prioridade Crítica',
};

/// "Alta" e "Crítica" em vermelho, como no desenho aprovado.
PillTone detalheOsPrioridadeTom(WorkOrderPriority p) => switch (p) {
  WorkOrderPriority.low => PillTone.neutral,
  WorkOrderPriority.normal => PillTone.info,
  WorkOrderPriority.high || WorkOrderPriority.critical => PillTone.danger,
};

/// O selo do serviço: o tipo que o servidor manda e o título da OS.
String detalheOsServico(WorkOrder wo) {
  final tipo = switch (wo.serviceType) {
    WorkOrderServiceType.tow => 'Guincho',
    WorkOrderServiceType.provider => 'Socorro',
    null => null,
  };
  final titulo = wo.title.trim();
  if (tipo == null) return titulo;
  if (titulo.isEmpty) return tipo;
  return '$tipo · $titulo';
}

String _two(int n) => n.toString().padLeft(2, '0');

String detalheOsHora(DateTime at) {
  final l = at.toLocal();
  return '${_two(l.hour)}:${_two(l.minute)}';
}

String detalheOsDiaHora(DateTime at) {
  final l = at.toLocal();
  return '${_two(l.day)}/${_two(l.month)} · ${_two(l.hour)}:${_two(l.minute)}';
}

/// A janela de atendimento: o início marcado e, no mesmo dia, o prazo
/// ("13/06 · 10:00–12:00"). Sem horário marcado, nulo (a linha some).
String? detalheOsJanela(DateTime? inicio, DateTime? prazo) {
  if (inicio == null) return null;
  final base = detalheOsDiaHora(inicio);
  if (prazo == null) return base;
  final a = inicio.toLocal();
  final b = prazo.toLocal();
  final mesmoDia = a.year == b.year && a.month == b.month && a.day == b.day;
  return mesmoDia ? '$base–${detalheOsHora(prazo)}' : base;
}

/// "1h48", "52 min".
String detalheOsDuracao(Duration d) {
  final min = d.inMinutes.abs();
  if (min < 60) return '$min min';
  return '${min ~/ 60}h${_two(min % 60)}';
}

/// O prazo, pronto: o texto inteiro, o curto (blocos), a linha de baixo e o tom.
class DetalheOsPrazo {
  const DetalheOsPrazo({
    required this.texto,
    required this.curto,
    required this.sub,
    required this.tone,
    required this.usado,
    required this.vencido,
  });

  /// "Janela até 12:00 · 1h48 restante".
  final String texto;

  /// "1h48" / "Vencido" / "No prazo".
  final String curto;

  /// "restante" / "há 25 min" / "às 11:42".
  final String sub;
  final PillTone tone;

  /// De 0 a 1: quanto da janela já passou.
  final double usado;
  final bool vencido;
}

/// O prazo da OS, ou nulo sem `slaDueAt` (o cartão some).
DetalheOsPrazo? detalheOsPrazo(
  WorkOrder wo, {
  required DateTime? slaDueAt,
  required DateTime now,
}) {
  final prazo = slaDueAt;
  if (prazo == null) return null;
  final ate = 'Janela até ${detalheOsHora(prazo)}';
  final fim = wo.completedAt;
  if (wo.status.isFinal && fim != null) {
    final noPrazo = !fim.isAfter(prazo);
    return DetalheOsPrazo(
      texto: noPrazo
          ? 'Concluída às ${detalheOsHora(fim)}, dentro do prazo'
          : 'Concluída às ${detalheOsHora(fim)}, fora do prazo',
      curto: noPrazo ? 'No prazo' : 'Fora do prazo',
      sub: 'às ${detalheOsHora(fim)}',
      tone: noPrazo ? PillTone.done : PillTone.danger,
      usado: 1,
      vencido: !noPrazo,
    );
  }
  final resta = prazo.difference(now);
  final inicio = wo.scheduledAt;
  double usado = 0;
  if (inicio != null && prazo.isAfter(inicio)) {
    final total = prazo.difference(inicio).inSeconds;
    final passou = now.difference(inicio).inSeconds;
    usado = (passou / total).clamp(0, 1).toDouble();
  }
  if (resta.isNegative) {
    final ha = detalheOsDuracao(resta);
    return DetalheOsPrazo(
      texto: '$ate · vencida há $ha',
      curto: 'Vencido',
      sub: 'há $ha',
      tone: PillTone.danger,
      usado: 1,
      vencido: true,
    );
  }
  final dur = detalheOsDuracao(resta);
  final palavra = resta.inMinutes < 60 ? 'restantes' : 'restante';
  return DetalheOsPrazo(
    texto: '$ate · $dur $palavra',
    curto: dur,
    sub: palavra,
    tone: PillTone.warning,
    usado: usado,
    vencido: false,
  );
}

/// O rótulo de cada evento do histórico, com acento.
String detalheOsEvento(WorkOrderTimelineEventType t) => switch (t) {
  WorkOrderTimelineEventType.created => 'Criada',
  WorkOrderTimelineEventType.statusChanged => 'Situação alterada',
  WorkOrderTimelineEventType.assigned => 'Atribuída',
  WorkOrderTimelineEventType.arrivedOnSite => 'Chegada ao local',
  WorkOrderTimelineEventType.serviceStarted => 'Atendimento iniciado',
  WorkOrderTimelineEventType.paused => 'Pausada',
  WorkOrderTimelineEventType.resumed => 'Retomada',
  WorkOrderTimelineEventType.approvalRequested => 'Aprovação solicitada',
  WorkOrderTimelineEventType.approvalGranted => 'Aprovada',
  WorkOrderTimelineEventType.approvalDenied => 'Reprovada',
  WorkOrderTimelineEventType.completed => 'Concluída',
  WorkOrderTimelineEventType.cancelled => 'Cancelada',
  WorkOrderTimelineEventType.exceptionRaised => 'Exceção registrada',
  WorkOrderTimelineEventType.note => 'Observação',
};

/// A linha de apoio do histórico ("Atribuída · 09:05", "3 registros").
String detalheOsHistoricoResumo(List<WorkOrderTimelineEvent>? eventos) {
  if (eventos == null) return 'Carregando o histórico…';
  if (eventos.isEmpty) return 'Nenhum registro ainda';
  final ultimo = eventos.reduce(
    (a, b) => a.occurredAt.isAfter(b.occurredAt) ? a : b,
  );
  return '${detalheOsEvento(ultimo.eventType)} às ${detalheOsHora(ultimo.occurredAt)}';
}

/// As iniciais do contato ("IA" para "Indústria Alfa").
String detalheOsIniciais(String nome) {
  final partes = nome
      .trim()
      .split(RegExp(r'\s+'))
      .where((p) => p.isNotEmpty)
      .toList();
  if (partes.isEmpty) return '?';
  final a = partes.first.substring(0, 1);
  final b = partes.length > 1 ? partes[1].substring(0, 1) : '';
  return '$a$b'.toUpperCase();
}

const kDetalheOsSemConexao =
    'Sem conexão. O que você fizer fica salvo no aparelho e é enviado quando '
    'o sinal voltar.';
const kDetalheOsPendente =
    'Esta OS tem alterações salvas no aparelho, aguardando envio.';
const kDetalheOsDesatualizada =
    'Não foi possível atualizar esta OS agora. Os dados podem estar '
    'desatualizados.';

// ---------------------------------------------------------------------------
// As peças do detalhe
// ---------------------------------------------------------------------------

/// O cabeçalho: "Detalhe da OS", "Somente leitura" e o selo da situação.
class DetalheOsHeader extends StatelessWidget {
  const DetalheOsHeader({required this.props, super.key});

  final DetalheOsViewProps props;

  @override
  Widget build(BuildContext context) {
    final wo = props.wo;
    return LayoutBuilder(
      builder: (context, constraints) => MobileScreenHeader(
        key: const Key('detalhe-os-cabecalho'),
        title: 'Detalhe da OS',
        subtitle: 'Somente leitura',
        onBack: props.onBack,
        trailing: ConstrainedBox(
          // O selo pode quebrar linha sem ocupar o espaço inteiro do título.
          constraints: BoxConstraints(maxWidth: constraints.maxWidth / 3),
          child: MobilePill(
            key: const Key('detalhe-os-situacao'),
            label: detalheOsSituacao(wo.status).toUpperCase(),
            tone: detalheOsSituacaoTom(wo.status),
          ),
        ),
      ),
    );
  }
}

/// O caminho da OS no topo (tDetalhe `.eta`): um passo por etapa do serviço
/// (guincho 6 / prestador 4), com o passo já passado cheio, o atual em
/// destaque e os demais apagados. Etapa = `buildWorkOrderSteps` (a regra que o
/// app já usa hoje).
class DetalheOsEtapas extends StatelessWidget {
  const DetalheOsEtapas({required this.props, super.key});

  final DetalheOsViewProps props;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final steps = buildWorkOrderSteps(props.wo.serviceType, props.wo.status);
    return Container(
      key: const Key('detalhe-os-etapas'),
      color: c.superficie,
      padding: const EdgeInsets.fromLTRB(8, 14, 8, 12),
      child: LayoutBuilder(
        builder: (context, limites) {
          // Cada coluna recebe a largura da sua maior palavra, para nenhuma
          // sair partida; se a soma não couber, todas encolhem por igual.
          final escala = MediaQuery.textScalerOf(context);
          final estilo = DefaultTextStyle.of(context).style;
          double maiorPalavra(WorkOrderStepInfo step) {
            var maior = 0.0;
            for (final palavra in step.label.split(' ')) {
              final medida = TextPainter(
                text: TextSpan(
                  text: palavra,
                  style: estilo.merge(_estiloDaEtapa(c, step)),
                ),
                textDirection: Directionality.of(context),
                textScaler: escala,
              )..layout();
              maior = math.max(maior, medida.width);
              medida.dispose();
            }
            return maior.ceilToDouble();
          }

          final larguras = [for (final step in steps) maiorPalavra(step)];
          final livre = limites.maxWidth - 3.0 * (steps.length - 1);
          final soma = larguras.fold(0.0, (a, b) => a + b);
          final fator = math.min(1.0, livre / soma);
          final sobra = math.max(0.0, livre - soma) / steps.length;
          return Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (var i = 0; i < steps.length; i++) ...[
                if (i > 0) const SizedBox(width: 3),
                SizedBox(
                  width: larguras[i] * fator + sobra,
                  child: MediaQuery.withClampedTextScaling(
                    maxScaleFactor: escala.scale(1) * fator,
                    child: _DetalheOsEtapa(step: steps[i]),
                  ),
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}

TextStyle _estiloDaEtapa(PsCores c, WorkOrderStepInfo step) => TextStyle(
  fontSize: PsLetra.legenda,
  // O espaço entre letras não encolhe com a escala: sem zerar, a palavra
  // passava da coluna a 360 com letra de 130% e a etapa saía cortada.
  letterSpacing: 0,
  fontWeight: step.isActive ? FontWeight.w700 : c.peso(FontWeight.w500),
  color: step.isActive ? c.texto : c.textoMudo,
);

class _DetalheOsEtapa extends StatelessWidget {
  const _DetalheOsEtapa({required this.step});

  final WorkOrderStepInfo step;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final cheio = step.isDone || step.isActive;
    return Column(
      children: [
        Container(
          height: 6,
          width: double.infinity,
          decoration: BoxDecoration(
            color: cheio ? c.texto : c.superficie2,
            borderRadius: BorderRadius.circular(3),
          ),
        ),
        const SizedBox(height: 7),
        Text(
          step.label,
          textAlign: TextAlign.center,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: _estiloDaEtapa(c, step),
        ),
      ],
    );
  }
}

/// A faixa "Sem conexão", logo abaixo do cabeçalho.
class DetalheOsSemConexao extends StatelessWidget {
  const DetalheOsSemConexao({super.key});

  @override
  Widget build(BuildContext context) => const Padding(
    padding: EdgeInsets.fromLTRB(16, 8, 16, 0),
    child: NetworkStatusBanner(
      key: ValueKey('detalhe-os-sem-conexao'),
      status: NetworkStatus.offline,
      offlineMessage: kDetalheOsSemConexao,
    ),
  );
}

/// O bloco branco do topo: código, prioridade, o selo do serviço e o cliente.
class DetalheOsHero extends StatelessWidget {
  const DetalheOsHero({required this.props, this.extra, super.key});

  final DetalheOsViewProps props;

  /// Embaixo do cliente (opcional).
  final Widget? extra;

  @override
  Widget build(BuildContext context) {
    final wo = props.wo;
    final doc = wo.customerDocument?.trim();
    final documento = doc == null || doc.isEmpty ? null : doc;
    return Container(
      key: const Key('detalhe-os-topo'),
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
      decoration: BoxDecoration(
        color: context.psCores.superficie,
        border: Border(bottom: BorderSide(color: context.psCores.borda)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  wo.code,
                  style: TextStyle(
                    fontSize: PsLetra.legenda,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.4,
                    color: context.psCores.link,
                    fontFeatures: [FontFeature.tabularFigures()],
                  ),
                ),
              ),
              MobilePill(
                label: detalheOsPrioridade(wo.priority),
                tone: detalheOsPrioridadeTom(wo.priority),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Container(
            key: const Key('detalhe-os-servico'),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(
              color: MobilePill.colorsFor(PillTone.info, context.psCores).$1,
              borderRadius: BorderRadius.circular(99),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.build_outlined,
                  size: 15,
                  color: context.psCores.textoSobreEstado(context.psCores.link),
                ),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    detalheOsServico(wo),
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: PsLetra.legenda,
                      fontWeight: FontWeight.w700,
                      color: context.psCores.textoSobreEstado(
                        context.psCores.link,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Text(
            wo.customerName,
            style: TextStyle(
              fontSize: PsLetra.tituloCartao,
              fontWeight: FontWeight.w800,
              color: context.psCores.texto,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            'Solicitante do atendimento',
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              color: context.psCores.textoMudo,
            ),
          ),
          // O documento do cliente, quando a OS o tem (B-125).
          if (documento != null) ...[
            const SizedBox(height: 6),
            Row(
              key: const Key('detalhe-os-documento'),
              children: [
                Text(
                  'Documento',
                  style: TextStyle(
                    fontSize: PsLetra.legenda,
                    color: context.psCores.textoMudo,
                  ),
                ),
                const SizedBox(width: 8),
                Flexible(
                  child: Text(
                    documento,
                    style: TextStyle(
                      fontSize: PsLetra.rotulo,
                      fontWeight: FontWeight.w600,
                      color: context.psCores.texto,
                    ),
                  ),
                ),
              ],
            ),
          ],
          ?extra,
        ],
      ),
    );
  }
}

/// O título de seção do desenho ("Veículo", "Local e agendamento"…).
class DetalheOsSecao extends StatelessWidget {
  const DetalheOsSecao(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(2, 18, 2, 10),
    child: Text(
      text,
      style: TextStyle(
        fontSize: PsLetra.tituloCartao,
        fontWeight: FontWeight.w700,
        color: context.psCores.texto,
      ),
    ),
  );
}

BoxDecoration _cardDecoration(PsCores c) => BoxDecoration(
  color: c.superficie,
  borderRadius: BorderRadius.circular(14),
  border: Border.all(color: c.borda),
);

/// As faixas do alto do corpo: o conflito, o aguardando envio e o
/// desatualizado.
class DetalheOsAvisos extends StatelessWidget {
  const DetalheOsAvisos({required this.props, super.key});

  final DetalheOsViewProps props;

  @override
  Widget build(BuildContext context) {
    final p = props;
    final conflito = p.conflictPanel;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (conflito != null) ...[conflito, const SizedBox(height: 8)],
        if (p.towIntakeRevision != null) p.towIntakeRevision!,
        if (p.pendingSync) ...[
          const SyncStatusBanner(
            key: ValueKey('detalhe-os-pendente'),
            status: SyncStatus.pending,
            message: kDetalheOsPendente,
          ),
          const SizedBox(height: 8),
        ],
        if (p.stale) ...[
          StaleDataBanner(
            key: const ValueKey('detalhe-os-desatualizada'),
            message: kDetalheOsDesatualizada,
            onRefresh: p.offline ? null : p.onRefresh,
          ),
          const SizedBox(height: 8),
        ],
      ],
    );
  }
}

/// Um par rótulo/valor da grade do veículo.
class _Kv extends StatelessWidget {
  const _Kv(this.k, this.v, {this.mono = false, this.valueKey});

  final String k;
  final String v;
  final bool mono;
  final Key? valueKey;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(
        k.toUpperCase(),
        style: TextStyle(
          fontSize: PsLetra.legenda,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.5,
          color: context.psCores.textoMudo,
        ),
      ),
      const SizedBox(height: 2),
      Text(
        v,
        key: valueKey,
        style: TextStyle(
          fontSize: PsLetra.corpo,
          fontWeight: FontWeight.w700,
          color: context.psCores.texto,
          letterSpacing: mono ? 1 : 0,
          fontFeatures: mono ? const [FontFeature.tabularFigures()] : null,
        ),
      ),
    ],
  );
}

/// A grade do veículo: placa, modelo e cor. Sem tipo (o servidor
/// não tem).
class DetalheOsVeiculoGrade extends StatelessWidget {
  const DetalheOsVeiculoGrade({required this.vehicle, super.key});

  final DetalheOsVeiculo vehicle;

  @override
  Widget build(BuildContext context) {
    final v = vehicle;
    final itens = <Widget>[
      _Kv(
        'Placa',
        v.plate,
        mono: true,
        valueKey: const Key('detalhe-os-placa'),
      ),
      if (v.model != null) _Kv('Modelo', v.model!),
      if (v.color != null) _Kv('Cor', v.color!),
    ];
    return Wrap(
      spacing: 24,
      runSpacing: 10,
      children: [for (final i in itens) SizedBox(width: 118, child: i)],
    );
  }
}

/// O cartão "Veículo" (A e B).
class DetalheOsVeiculoCard extends StatelessWidget {
  const DetalheOsVeiculoCard({required this.vehicle, super.key});

  final DetalheOsVeiculo vehicle;

  @override
  Widget build(BuildContext context) => Container(
    key: const Key('detalhe-os-veiculo'),
    padding: const EdgeInsets.all(14),
    decoration: _cardDecoration(context.psCores),
    child: Row(
      children: [
        Container(
          width: 46,
          height: 46,
          decoration: BoxDecoration(
            color: context.psCores.fundo,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: context.psCores.borda),
          ),
          child: Icon(
            Icons.local_shipping_outlined,
            color: context.psCores.texto,
          ),
        ),
        const SizedBox(width: 14),
        Expanded(child: DetalheOsVeiculoGrade(vehicle: vehicle)),
      ],
    ),
  );
}

class _LinhaIcone extends StatelessWidget {
  const _LinhaIcone({
    required this.icon,
    required this.bg,
    required this.fg,
    required this.label,
    required this.value,
    this.valueKey,
  });

  final IconData icon;
  final Color bg;
  final Color fg;
  final String label;
  final String value;
  final Key? valueKey;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
    child: Row(
      children: [
        Container(
          width: 38,
          height: 38,
          decoration: BoxDecoration(
            color: bg,
            borderRadius: BorderRadius.circular(10),
          ),
          child: Icon(icon, size: 20, color: fg),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                label,
                style: TextStyle(
                  fontSize: PsLetra.legenda,
                  color: context.psCores.textoMudo,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                value,
                key: valueKey,
                style: TextStyle(
                  fontSize: PsLetra.corpo,
                  fontWeight: FontWeight.w600,
                  color: context.psCores.texto,
                ),
              ),
            ],
          ),
        ),
      ],
    ),
  );
}

/// O cartão "Local e agendamento": o endereço, o botão "Abrir no GPS" (só em
/// `scheduled`, `dispatched` e `enRoute`) e, com horário marcado, a janela.
class DetalheOsLocalCard extends StatelessWidget {
  const DetalheOsLocalCard({required this.props, super.key});

  final DetalheOsViewProps props;

  @override
  Widget build(BuildContext context) {
    final janela = detalheOsJanela(props.wo.scheduledAt, props.slaDueAt);
    return Container(
      key: const Key('detalhe-os-local'),
      decoration: _cardDecoration(context.psCores),
      child: Column(
        children: [
          _LinhaIcone(
            icon: Icons.location_on_outlined,
            bg: MobilePill.colorsFor(PillTone.info, context.psCores).$1,
            fg: context.psCores.textoSobreEstado(context.psCores.link),
            label: 'Endereço',
            value: props.wo.serviceAddress,
          ),
          if (abrirGpsNoDetalhe(props.wo.status)) ...[
            Divider(height: 1, color: context.psCores.borda),
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 12, 14, 14),
              child: AbrirNoGpsBotao(
                key: const Key('abrir-gps-coleta'),
                wo: props.wo,
              ),
            ),
          ],
          if (props.gpsEntrega) ...[
            Divider(height: 1, color: context.psCores.borda),
            _LinhaIcone(
              icon: Icons.local_shipping_outlined,
              bg: MobilePill.colorsFor(PillTone.info, context.psCores).$1,
              fg: context.psCores.textoSobreEstado(context.psCores.link),
              label: 'Entrega no pátio',
              value: (props.wo.destinationAddress?.trim() ?? '').isEmpty
                  ? 'Pátio sem endereço informado'
                  : props.wo.destinationAddress!.trim(),
            ),
            if (gps.NavigationDestination.entregaDe(props.wo).temDestino)
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 4, 14, 14),
                child: AbrirNoGpsBotao(
                  key: const Key('abrir-gps-entrega'),
                  wo: props.wo,
                  entrega: true,
                ),
              ),
          ],
          if (janela != null) ...[
            Divider(height: 1, color: context.psCores.borda),
            _LinhaIcone(
              icon: Icons.schedule_outlined,
              bg: MobilePill.colorsFor(PillTone.warning, context.psCores).$1,
              fg: context.psCores.textoSobreEstado(context.psCores.atencao),
              label: 'Janela de atendimento',
              value: janela,
              valueKey: const Key('detalhe-os-janela'),
            ),
          ],
        ],
      ),
    );
  }
}

/// O cartão do prazo ("SLA · Janela até 12:00 · 1h48 restante"), com texto
/// escuro sobre o fundo claro do tom (AA).
class DetalheOsPrazoCard extends StatelessWidget {
  const DetalheOsPrazoCard({required this.prazo, super.key});

  final DetalheOsPrazo prazo;

  @override
  Widget build(BuildContext context) {
    final (bg, border, ink) = detalheOsPrazoCores(prazo.tone, context.psCores);
    return Container(
      key: const Key('detalhe-os-prazo'),
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: border),
      ),
      child: Row(
        children: [
          Icon(Icons.schedule_outlined, color: ink),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'SLA',
                  style: TextStyle(
                    fontSize: PsLetra.legenda,
                    fontWeight: FontWeight.w800,
                    color: ink,
                  ),
                ),
                Text(
                  prazo.texto,
                  style: TextStyle(
                    fontSize: PsLetra.rotulo,
                    fontWeight: FontWeight.w700,
                    color: ink,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// O fundo, a borda e a tinta do prazo por tom.
(Color, Color, Color) detalheOsPrazoCores(PillTone tone, PsCores c) =>
    switch (tone) {
      PillTone.done => (
        MobilePill.colorsFor(PillTone.done, c).$1,
        c.sucesso,
        c.textoSobreEstado(c.sucesso),
      ),
      PillTone.danger => (
        MobilePill.colorsFor(PillTone.danger, c).$1,
        c.erro,
        c.textoSobreEstado(c.erro),
      ),
      _ => (c.atencaoFundo, c.atencao, c.textoSobreEstado(c.atencao)),
    };

/// O cartão "Contato": o cliente e o telefone. Sem botão de ligar: o app ainda
/// não abre o discador (não nasce botão morto).
class DetalheOsContatoCard extends StatelessWidget {
  const DetalheOsContatoCard({required this.props, super.key});

  final DetalheOsViewProps props;

  @override
  Widget build(BuildContext context) {
    final wo = props.wo;
    return Container(
      key: const Key('detalhe-os-contato'),
      padding: const EdgeInsets.all(14),
      decoration: _cardDecoration(context.psCores),
      child: Row(
        children: [
          CircleAvatar(
            radius: 21,
            backgroundColor: context.psCores.superficie2,
            child: Text(
              detalheOsIniciais(wo.customerName),
              style: TextStyle(
                fontWeight: FontWeight.w800,
                color: context.psCores.texto,
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  wo.customerName,
                  style: TextStyle(
                    fontSize: PsLetra.tituloCartao,
                    fontWeight: FontWeight.w700,
                    color: context.psCores.texto,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  'Telefone · ${props.phone}',
                  key: const Key('detalhe-os-telefone'),
                  style: TextStyle(
                    fontSize: PsLetra.rotulo,
                    color: context.psCores.textoMudo,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// O histórico, aberto numa linha.
class DetalheOsHistoricoLista extends StatelessWidget {
  const DetalheOsHistoricoLista({required this.eventos, super.key});

  final List<WorkOrderTimelineEvent>? eventos;

  @override
  Widget build(BuildContext context) {
    final lista = eventos;
    if (lista == null) {
      return const Padding(
        padding: EdgeInsets.all(14),
        child: LinearProgressIndicator(),
      );
    }
    if (lista.isEmpty) {
      return const Padding(
        padding: EdgeInsets.all(14),
        child: Text('Nenhum registro ainda.'),
      );
    }
    final ordenada = [...lista]
      ..sort((a, b) => b.occurredAt.compareTo(a.occurredAt));
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        children: [
          for (final e in ordenada)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SizedBox(
                    width: 82,
                    child: Text(
                      detalheOsDiaHora(e.occurredAt),
                      style: TextStyle(
                        fontSize: PsLetra.legenda,
                        color: context.psCores.textoMudo,
                      ),
                    ),
                  ),
                  Expanded(
                    child: Text(
                      e.note == null
                          ? detalheOsEvento(e.eventType)
                          : '${detalheOsEvento(e.eventType)} · ${e.note}',
                      style: const TextStyle(fontSize: PsLetra.corpo),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// Uma linha que leva a outra tela (sem detalhe embaixo), da altura da linha
/// do kit.
class DetalheOsLinkRow extends StatelessWidget {
  const DetalheOsLinkRow({
    required this.icon,
    required this.title,
    required this.onTap,
    this.meta,
    super.key,
  });

  final IconData icon;
  final String title;
  final String? meta;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    child: InkWell(
      onTap: onTap,
      child: SizedBox(
        height: MobileExpandableRow.rowHeight,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 6, 0),
          child: Row(
            children: [
              Icon(icon, size: 20, color: context.psCores.textoMudo),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  meta == null ? title : '$title · $meta',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: PsLetra.corpo,
                    color: context.psCores.texto,
                  ),
                ),
              ),
              Icon(
                Icons.chevron_right,
                size: 20,
                color: context.psCores.textoMudo,
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

/// "Mais desta OS": vistoria, histórico, localização operacional,
/// viatura e equipe (quem atribui) e o pedido de aprovação. Uma linha aberta
/// por vez.
class DetalheOsMais extends StatelessWidget {
  const DetalheOsMais({
    required this.props,
    required this.aberta,
    required this.onToggle,
    super.key,
  });

  final DetalheOsViewProps props;
  final String? aberta;
  final void Function(String id) onToggle;

  @override
  Widget build(BuildContext context) {
    final p = props;
    final v = p.vistoria;
    final linhas = <Widget>[
      if (v != null)
        DetalheOsLinkRow(
          key: const Key('detalhe-os-vistoria'),
          icon: Icons.checklist_outlined,
          title: 'Vistoria',
          meta: v.statusLabel == null
              ? v.title
              : '${v.title} · ${v.statusLabel!.toLowerCase()}',
          onTap: v.onOpen,
        ),
      MobileExpandableRow(
        key: const Key('detalhe-os-linha-historico'),
        leading: Icon(
          Icons.history,
          size: 20,
          color: context.psCores.textoMudo,
        ),
        title: 'Histórico',
        // O meta começa com " · ", como nas outras linhas do kit.
        meta: ' · ${detalheOsHistoricoResumo(p.historico)}',
        expanded: aberta == 'historico',
        onToggle: () => onToggle('historico'),
        detail: DetalheOsHistoricoLista(eventos: p.historico),
      ),
      MobileExpandableRow(
        key: const Key('detalhe-os-linha-localizacao'),
        leading: Icon(
          Icons.my_location_outlined,
          size: 20,
          color: context.psCores.textoMudo,
        ),
        title: 'Localização operacional',
        expanded: aberta == 'localizacao',
        onToggle: () => onToggle('localizacao'),
        detail: Padding(padding: const EdgeInsets.all(8), child: p.localizacao),
      ),
      if (p.fotosAutoridade != null)
        MobileExpandableRow(
          key: const Key('detalhe-os-linha-fotos-autoridade'),
          leading: Icon(
            Icons.photo_library_outlined,
            size: 20,
            color: context.psCores.textoMudo,
          ),
          title: 'Fotos da autoridade',
          expanded: aberta == 'fotos-autoridade',
          onToggle: () => onToggle('fotos-autoridade'),
          detail: Padding(
            padding: const EdgeInsets.all(12),
            child: p.fotosAutoridade,
          ),
        ),
      if (p.atribuicao != null)
        MobileExpandableRow(
          key: const Key('detalhe-os-linha-atribuicao'),
          leading: Icon(
            Icons.groups_outlined,
            size: 20,
            color: context.psCores.textoMudo,
          ),
          title: 'Viatura e equipe',
          expanded: aberta == 'atribuicao',
          onToggle: () => onToggle('atribuicao'),
          detail: Padding(
            padding: const EdgeInsets.all(8),
            child: p.atribuicao,
          ),
        ),
      if (p.onApprovalRequest != null)
        DetalheOsLinkRow(
          key: const Key('detalhe-os-aprovacao'),
          icon: Icons.approval_outlined,
          title: 'Solicitar aprovação',
          onTap: p.onApprovalRequest!,
        ),
    ];
    return Container(
      key: const Key('detalhe-os-mais'),
      clipBehavior: Clip.antiAlias,
      decoration: _cardDecoration(context.psCores),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < linhas.length; i++) ...[
            if (i > 0) Divider(height: 1, color: context.psCores.borda),
            linhas[i],
          ],
        ],
      ),
    );
  }
}

/// "Não foi possível iniciar", abaixo da lista (em rota).
class DetalheOsNaoFoiPossivel extends StatelessWidget {
  const DetalheOsNaoFoiPossivel({required this.onTap, super.key});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 12),
    child: Center(
      child: TextButton.icon(
        key: const Key('checkin-block'),
        onPressed: onTap,
        style: TextButton.styleFrom(foregroundColor: context.psCores.erro),
        icon: const Icon(Icons.cancel_outlined),
        label: const Text('Não foi possível iniciar'),
      ),
    ),
  );
}

/// A barra fixa: a ação da OS (sem "Mapa": a v1 não tem mapa para o técnico).
/// [supportingText]: a frase de apoio, opcional.
class DetalheOsBarra extends StatelessWidget {
  const DetalheOsBarra({
    required this.props,
    this.supportingText,
    this.supportingTextColor,
    super.key,
  });

  final DetalheOsViewProps props;
  final String? supportingText;
  final Color? supportingTextColor;

  @override
  Widget build(BuildContext context) {
    final p = props;
    final acao = switch (p.acao) {
      DetalheOsAcao.iniciar => FilledButton.icon(
        key: const Key('detalhe-os-iniciar'),
        onPressed: p.onAcao,
        icon: const Icon(Icons.navigation_outlined),
        label: const Text('Iniciar atendimento'),
      ),
      DetalheOsAcao.continuar => FilledButton.icon(
        key: const Key('checkin-continue'),
        onPressed: p.onAcao,
        icon: const Icon(Icons.play_arrow_outlined),
        label: const Text('Continuar atendimento'),
      ),
      DetalheOsAcao.verHistorico => OutlinedButton.icon(
        key: const Key('detalhe-os-ver-historico'),
        onPressed: p.onAcao,
        icon: const Icon(Icons.history),
        label: const Text('Ver histórico'),
      ),
      DetalheOsAcao.nenhuma => null,
    };
    return MobileStickyBar(
      key: const Key('detalhe-os-barra'),
      supportingText: supportingText,
      supportingTextColor: supportingTextColor,
      children: [
        Expanded(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  // A OS que não muda mais tem só "Ver histórico" (maquete, estado 4).
                  if (acao != null) Expanded(child: acao),
                ],
              ),
              // "Diagnóstico e peças" do socorro, em contorno logo abaixo de "Continuar atendimento" (a opção A
              // aprovada de `prestador-atendimento-3opcoes.reference.html`).
              if (p.onServiceDoor != null) ...[
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  key: const Key('provider-service-door'),
                  onPressed: p.onServiceDoor,
                  icon: const Icon(Icons.build_outlined),
                  label: const Text('Diagnóstico e peças'),
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

/// B-GUI-FID1 — o detalhe da OS na opção A, "Fiel ao desenho aprovado"
/// (`os-detalhe.png`; `os-detalhe-app-3opcoes.reference.html`, `telaA`): o
/// bloco branco com código, prioridade, serviço e cliente; Veículo; Local e
/// agendamento; o prazo em destaque; Contato; "Mais desta OS"; e a barra fixa
/// com a ação (sem "Mapa", B-APP-ABRIR-GPS). É o layout único do detalhe (B-APP-TEMAS).
///
/// Só desenha: tudo chega pronto em [props].
class DetalheOsView extends StatefulWidget {
  const DetalheOsView({required this.props, super.key});

  final DetalheOsViewProps props;

  @override
  State<DetalheOsView> createState() => _DetalheOsViewState();
}

class _DetalheOsViewState extends State<DetalheOsView> {
  String? _aberta;

  void _toggle(String id) =>
      setState(() => _aberta = _aberta == id ? null : id);

  @override
  Widget build(BuildContext context) {
    final p = widget.props;
    final prazo = detalheOsPrazo(p.wo, slaDueAt: p.slaDueAt, now: p.now);
    final vehicle = p.vehicle;
    return ErpScaffold(
      key: const Key('detalhe-os'),
      showAppBar: false,
      body: Column(
        children: [
          DetalheOsHeader(props: p),
          if (p.offline) const DetalheOsSemConexao(),
          Expanded(
            child: ListView(
              key: const Key('detalhe-os-lista'),
              padding: EdgeInsets.zero,
              children: [
                DetalheOsHero(props: p),
                DetalheOsEtapas(props: p),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      DetalheOsAvisos(props: p),
                      // "Onde e quando": endereço, prazo e contato.
                      const DetalheOsSecao('Onde e quando'),
                      DetalheOsLocalCard(props: p),
                      if (prazo != null) DetalheOsPrazoCard(prazo: prazo),
                      if (p.phone != null) ...[
                        const DetalheOsSecao('Contato'),
                        DetalheOsContatoCard(props: p),
                      ],
                      if (vehicle != null) ...[
                        const DetalheOsSecao('Veículo'),
                        DetalheOsVeiculoCard(vehicle: vehicle),
                      ],
                      const DetalheOsSecao('Mais desta OS'),
                      DetalheOsMais(
                        props: p,
                        aberta: _aberta,
                        onToggle: _toggle,
                      ),
                      if (p.onUnableToStart != null)
                        DetalheOsNaoFoiPossivel(onTap: p.onUnableToStart!),
                    ],
                  ),
                ),
              ],
            ),
          ),
          DetalheOsBarra(props: _comHistorico(p)),
        ],
      ),
    );
  }

  /// "Ver histórico" abre a linha do histórico.
  DetalheOsViewProps _comHistorico(DetalheOsViewProps p) =>
      p.acao == DetalheOsAcao.verHistorico
      ? detalheOsComAcao(p, () => _toggle('historico'))
      : p;
}

/// As mesmas props com outra ação no toque da barra.
DetalheOsViewProps detalheOsComAcao(
  DetalheOsViewProps p,
  VoidCallback onAcao,
) => DetalheOsViewProps(
  wo: p.wo,
  now: p.now,
  onBack: p.onBack,
  onMap: p.onMap,
  acao: p.acao,
  historico: p.historico,
  localizacao: p.localizacao,
  vehicle: p.vehicle,
  slaDueAt: p.slaDueAt,
  offline: p.offline,
  pendingSync: p.pendingSync,
  stale: p.stale,
  onRefresh: p.onRefresh,
  conflictPanel: p.conflictPanel,
  towIntakeRevision: p.towIntakeRevision,
  onAcao: onAcao,
  onUnableToStart: p.onUnableToStart,
  onServiceDoor: p.onServiceDoor,
  onApprovalRequest: p.onApprovalRequest,
  vistoria: p.vistoria,
  atribuicao: p.atribuicao,
  fotosAutoridade: p.fotosAutoridade,
  gpsEntrega: p.gpsEntrega,
);
