import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../../campo/ui/campo_kit.dart';
import '../../work_orders/data/work_order_repository.dart';
import '../domain/app_notice.dart';
import '../state/notices_controller.dart';

/// De quanto em quanto tempo a lista se atualiza sozinha.
const noticesRefreshInterval = Duration(minutes: 15);

/// FP-10 — os avisos da pessoa, só como lista: o app não recebe aviso no
/// aparelho (decisão do dono). Composição da maquete aprovada
/// `app-notificacoes-temas`: um layout, três temas.
class NotificationsScreen extends ConsumerStatefulWidget {
  const NotificationsScreen({super.key});

  @override
  ConsumerState<NotificationsScreen> createState() =>
      _NotificationsScreenState();
}

enum _Filter { all, unread, workOrder, stock, system }

class _NotificationsScreenState extends ConsumerState<NotificationsScreen> {
  _Filter _filter = _Filter.all;
  late final Timer _refresh = Timer.periodic(
    noticesRefreshInterval,
    (_) => ref.read(noticesControllerProvider.notifier).refresh(),
  );
  // As horas da tela ("5 min") andam mesmo sem resposta nova.
  late final Timer _tick = Timer.periodic(
    const Duration(minutes: 1),
    (_) => setState(() {}),
  );

  @override
  void initState() {
    super.initState();
    _refresh;
    _tick;
  }

  @override
  void dispose() {
    _refresh.cancel();
    _tick.cancel();
    super.dispose();
  }

  void _back() => context.canPop() ? context.pop() : context.go('/');

  Future<void> _markAll() async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await ref.read(noticesControllerProvider.notifier).markAllRead();
    if (ok || !mounted) return;
    messenger.showSnackBar(
      const SnackBar(
        content: Text('Não foi possível marcar como lidas. Tente de novo.'),
      ),
    );
  }

  Future<void> _open(AppNotice notice) async {
    // Se o servidor não confirmar, o aviso volta a "não lida" na lista.
    unawaited(ref.read(noticesControllerProvider.notifier).markRead(notice.id));
    final workOrderId = notice.workOrderId;
    final localId = workOrderId == null
        ? null
        : await _localWorkOrder(workOrderId);
    if (!mounted) return;
    if (localId != null) {
      unawaited(context.push('/work-orders/$localId'));
      return;
    }
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: context.psCores.superficie,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(PsMedidas.cantoPainel),
        ),
      ),
      builder: (_) => _NoticeDetail(notice),
    );
  }

  /// A OS citada, se a pessoa pode ver OS e ela está neste aparelho.
  Future<String?> _localWorkOrder(String workOrderId) async {
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    if (session == null || !session.permissions.contains('work_orders:read')) {
      return null;
    }
    final repository = ref.read(workOrderRepositoryProvider);
    try {
      await repository.load();
    } catch (_) {
      return null;
    }
    for (final order in repository.workOrders) {
      if (order.tenantId == session.activeTenant.tenantId &&
          (order.serverId == workOrderId || order.localId == workOrderId)) {
        return order.localId;
      }
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(noticesControllerProvider);
    final now = ref.watch(noticesClockProvider)();
    return Scaffold(
      backgroundColor: context.psCores.fundo,
      body: Column(
        children: [
          MobileScreenHeader(
            title: 'Notificações',
            onBack: _back,
            trailing: state.unread > 0 && state.canMark
                // Com a letra do aparelho aumentada, o botão quebra a linha
                // em vez de espremer o título.
                ? ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 170),
                    child: TextButton(
                      onPressed: _markAll,
                      style: TextButton.styleFrom(
                        foregroundColor: context.psCores.link,
                        minimumSize: const Size.square(PsMedidas.toqueMinimo),
                      ),
                      child: Text(
                        'Marcar todas lidas',
                        textAlign: TextAlign.end,
                        style: TextStyle(
                          fontSize: PsMedidas.letra14,
                          fontWeight: FontWeight.w700,
                          decoration: TextDecoration.underline,
                          decorationColor: context.psCores.link,
                        ),
                      ),
                    ),
                  )
                : null,
          ),
          if (state.hasList)
            _Filters(
              selected: _filter,
              unread: state.unread,
              onSelected: (value) => setState(() => _filter = value),
            ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: ref.read(noticesControllerProvider.notifier).refresh,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(
                  PsMedidas.margemTela,
                  PsMedidas.espaco12,
                  PsMedidas.margemTela,
                  PsMedidas.espaco24,
                ),
                children: [..._status(state, now), ..._body(state, now)],
              ),
            ),
          ),
        ],
      ),
    );
  }

  void _retry() => ref.read(noticesControllerProvider.notifier).refresh();

  /// A linha ou faixa que diz de quando é a lista.
  List<Widget> _status(NoticesState state, DateTime now) {
    final fetchedAt = state.fetchedAt;
    if (fetchedAt == null) return const [];
    final age = _ago(fetchedAt, now);
    return [
      switch (state.source) {
        NoticesSource.savedOffline => CampoFaixa(
          tom: CampoTom.atencao,
          icone: Icons.wifi_off_outlined,
          destaque: 'Sem conexão:',
          texto: 'estes são os avisos já baixados ($age).',
        ),
        NoticesSource.savedAfterFailure => CampoFaixa(
          tom: CampoTom.atencao,
          icone: Icons.history,
          destaque: 'Lista de $age.',
          texto: 'Pode haver aviso novo na central.',
          acao: 'Atualizar',
          onAcao: _retry,
        ),
        _ => CampoLinhaAtualizacao(
          atualizando: state.source == NoticesSource.updating,
          minutos: _minutes(fetchedAt, now),
        ),
      },
    ];
  }

  List<Widget> _body(NoticesState state, DateTime now) {
    if (!state.hasList) {
      return [
        switch (state.source) {
          NoticesSource.forbidden => const PermissionBlockedState(
            title: 'Acesso não permitido',
            message:
                'Seu perfil não recebe notificações neste app. Fale com o '
                'administrador da sua organização.',
          ),
          NoticesSource.offlineEmpty => PsEmptyState(
            icon: Icons.wifi_off_outlined,
            title: 'Sem conexão',
            message:
                'Ainda não há avisos baixados neste aparelho. Conecte à '
                'internet para ver.',
            action: PsPrimaryButton(
              label: 'Tentar de novo',
              icon: Icons.refresh,
              onPressed: _retry,
            ),
          ),
          NoticesSource.failed => PsEmptyState(
            icon: Icons.cloud_off_outlined,
            title: 'Não foi possível carregar as notificações',
            message: 'Confira a internet e tente de novo.',
            action: PsPrimaryButton(
              label: 'Tentar de novo',
              icon: Icons.refresh,
              onPressed: _retry,
            ),
          ),
          _ => const PsSkeleton(rows: 4, rowHeight: 84),
        },
      ];
    }
    if (state.notices.isEmpty) {
      return const [
        PsEmptyState(
          icon: Icons.notifications_none,
          title: 'Nenhuma notificação',
          message:
              'Avisos de OS nova, mudança de horário e envios aparecem aqui.',
        ),
      ];
    }
    final shown = [
      for (final notice in state.notices)
        if (_matches(notice)) notice,
    ];
    if (shown.isEmpty) {
      return [
        PsEmptyState(
          icon: Icons.filter_alt_off_outlined,
          title: 'Nenhum aviso neste filtro',
          message: 'Há avisos nos outros filtros.',
          action: PsSecondaryButton(
            label: 'Ver todas',
            onPressed: () => setState(() => _filter = _Filter.all),
          ),
        ),
      ];
    }
    final items = <Widget>[];
    String? group;
    for (final notice in shown) {
      final day = _dayGroup(notice.createdAt, now);
      if (day != group) {
        group = day;
        items.add(_GroupTitle(day));
      }
      items.add(
        _NoticeCard(
          key: ValueKey(notice.id),
          notice: notice,
          time: _when(notice.createdAt, now),
          onTap: () => _open(notice),
        ),
      );
    }
    return items;
  }

  bool _matches(AppNotice notice) => switch (_filter) {
    _Filter.all => true,
    _Filter.unread => !notice.isRead,
    _Filter.workOrder => notice.topic == NoticeTopic.workOrder,
    _Filter.stock => notice.topic == NoticeTopic.stock,
    _Filter.system => notice.topic == NoticeTopic.system,
  };
}

// ── Datas ────────────────────────────────────────────────────────────────────

String _two(int value) => value.toString().padLeft(2, '0');

String _hour(DateTime local) => '${_two(local.hour)}:${_two(local.minute)}';

// Relógio do aparelho atrasado: nunca minutos negativos.
int _minutes(DateTime at, DateTime now) {
  final minutes = now.difference(at).inMinutes;
  return minutes < 0 ? 0 : minutes;
}

/// Quantos dias de calendário separam [at] de [now], no fuso do aparelho.
int _days(DateTime at, DateTime now) {
  final a = at.toLocal();
  final n = now.toLocal();
  return DateTime.utc(
    n.year,
    n.month,
    n.day,
  ).difference(DateTime.utc(a.year, a.month, a.day)).inDays;
}

String _dayGroup(DateTime at, DateTime now) => switch (_days(at, now)) {
  <= 0 => 'Hoje',
  1 => 'Ontem',
  _ => 'Antes',
};

String _when(DateTime at, DateTime now) {
  final local = at.toLocal();
  final days = _days(at, now);
  if (days == 1) return 'Ontem ${_hour(local)}';
  if (days > 1) {
    return '${_two(local.day)}/${_two(local.month)} ${_hour(local)}';
  }
  final minutes = _minutes(at, now);
  if (minutes < 1) return 'agora';
  return minutes < 60 ? '$minutes min' : '${minutes ~/ 60} h';
}

String _ago(DateTime at, DateTime now) {
  final minutes = _minutes(at, now);
  if (minutes < 60) return 'há $minutes min';
  if (minutes < 60 * 24) return 'há ${minutes ~/ 60} h';
  final days = minutes ~/ (60 * 24);
  return days == 1 ? 'há 1 dia' : 'há $days dias';
}

// ── Peças da tela ────────────────────────────────────────────────────────────

/// A cor do aviso: a gravidade; sem gravidade, OS e estoque ficam em azul e o
/// resto neutro.
PillTone _toneOf(AppNotice notice) => switch (notice.severity) {
  NoticeSeverity.critical => PillTone.danger,
  NoticeSeverity.warning => PillTone.warning,
  NoticeSeverity.success => PillTone.done,
  NoticeSeverity.info =>
    notice.topic == NoticeTopic.system ? PillTone.neutral : PillTone.info,
};

Color _accentOf(PillTone tone, PsCores c) => switch (tone) {
  PillTone.danger => c.erro,
  PillTone.warning => c.atencao,
  PillTone.done => c.sucesso,
  PillTone.info => c.informacao,
  _ => c.textoMudo,
};

IconData _iconOf(NoticeTopic topic) => switch (topic) {
  NoticeTopic.workOrder => Icons.assignment_outlined,
  NoticeTopic.stock => Icons.inventory_2_outlined,
  NoticeTopic.system => Icons.info_outline,
};

class _Filters extends StatelessWidget {
  const _Filters({
    required this.selected,
    required this.unread,
    required this.onSelected,
  });

  final _Filter selected;
  final int unread;
  final ValueChanged<_Filter> onSelected;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Container(
      width: double.infinity,
      decoration: BoxDecoration(
        color: c.superficie,
        border: Border(
          bottom: BorderSide(color: c.borda, width: c.larguraBorda),
        ),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(
          PsMedidas.margemTela,
          PsMedidas.espaco4,
          PsMedidas.margemTela,
          PsMedidas.espaco12,
        ),
        child: Row(
          spacing: PsMedidas.espaco8,
          children: [
            for (final (filter, label) in [
              (_Filter.all, 'Todas'),
              (_Filter.unread, 'Não lidas · $unread'),
              (_Filter.workOrder, NoticeTopic.workOrder.label),
              (_Filter.stock, NoticeTopic.stock.label),
              (_Filter.system, NoticeTopic.system.label),
            ])
              _FilterChip(
                label: label,
                active: filter == selected,
                onTap: () => onSelected(filter),
              ),
          ],
        ),
      ),
    );
  }
}

/// O filtro no mesmo desenho da lista de OS.
class _FilterChip extends StatelessWidget {
  const _FilterChip({
    required this.label,
    required this.active,
    required this.onTap,
  });

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Semantics(
      button: true,
      selected: active,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(99),
        child: Container(
          constraints: const BoxConstraints(
            minHeight: PsMedidas.toqueMinimo,
            minWidth: PsMedidas.toqueMinimo,
          ),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          decoration: BoxDecoration(
            color: active ? c.texto : c.superficie,
            borderRadius: BorderRadius.circular(99),
            border: Border.all(
              color: active ? c.texto : c.textoMudo,
              width: active ? 1.5 : c.larguraBorda,
            ),
          ),
          child: Center(
            widthFactor: 1,
            heightFactor: 1,
            child: Text(
              label,
              style: TextStyle(
                fontSize: PsMedidas.letra14,
                fontWeight: active ? FontWeight.w700 : FontWeight.w600,
                color: active ? c.superficie : c.texto,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _GroupTitle extends StatelessWidget {
  const _GroupTitle(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(
      top: PsMedidas.espaco4,
      bottom: PsMedidas.espaco8,
    ),
    child: Semantics(
      header: true,
      child: Text(
        text,
        style: TextStyle(
          fontSize: PsMedidas.letra14,
          fontWeight: FontWeight.w800,
          color: context.psCores.textoMudo,
        ),
      ),
    ),
  );
}

class _TopicLabel extends StatelessWidget {
  const _TopicLabel(this.notice);

  final AppNotice notice;

  @override
  Widget build(BuildContext context) {
    final (background, foreground) = MobilePill.colorsFor(
      _toneOf(notice),
      context.psCores,
    );
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(99),
      ),
      child: Text(
        notice.topic.label,
        style: TextStyle(
          fontSize: PsMedidas.letra12,
          fontWeight: FontWeight.w700,
          color: foreground,
          height: 1.2,
        ),
      ),
    );
  }
}

class _NoticeCard extends StatelessWidget {
  const _NoticeCard({
    required this.notice,
    required this.time,
    required this.onTap,
    super.key,
  });

  final AppNotice notice;
  final String time;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return MergeSemantics(
      child: Container(
        margin: const EdgeInsets.only(bottom: 10),
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: c.superficie,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: c.borda, width: c.larguraBorda),
        ),
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            onTap: onTap,
            child: IntrinsicHeight(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Container(width: 4, color: _accentOf(_toneOf(notice), c)),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.all(PsMedidas.espaco12),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: 36,
                            height: 36,
                            decoration: BoxDecoration(
                              color: c.superficie2,
                              borderRadius: BorderRadius.circular(10),
                              border: Border.all(
                                color: c.borda,
                                width: c.larguraBorda,
                              ),
                            ),
                            child: Icon(
                              _iconOf(notice.topic),
                              size: 20,
                              color: c.texto,
                            ),
                          ),
                          const SizedBox(width: PsMedidas.espaco12),
                          Expanded(child: _texts(c)),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _texts(PsCores c) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Row(
        children: [
          _TopicLabel(notice),
          if (!notice.isRead) ...[
            const SizedBox(width: PsMedidas.espaco8),
            Semantics(
              label: 'Não lida',
              child: Container(
                width: 9,
                height: 9,
                decoration: BoxDecoration(
                  color: c.informacao,
                  shape: BoxShape.circle,
                ),
              ),
            ),
          ],
          const SizedBox(width: PsMedidas.espaco8),
          Expanded(
            child: Text(
              time,
              textAlign: TextAlign.end,
              style: TextStyle(fontSize: PsMedidas.letra12, color: c.textoMudo),
            ),
          ),
        ],
      ),
      const SizedBox(height: PsMedidas.espaco4),
      Text(
        notice.title,
        style: TextStyle(
          fontSize: PsMedidas.letra16,
          fontWeight: notice.isRead ? FontWeight.w600 : FontWeight.w800,
          color: notice.isRead ? c.textoMudo : c.texto,
        ),
      ),
      if (notice.message.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Text(
            notice.message,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: PsMedidas.letra14, color: c.textoMudo),
          ),
        ),
    ],
  );
}

/// O aviso inteiro, quando não há outra tela para abrir.
class _NoticeDetail extends StatelessWidget {
  const _NoticeDetail(this.notice);

  final AppNotice notice;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final at = notice.createdAt.toLocal();
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                _TopicLabel(notice),
                const SizedBox(width: PsMedidas.espaco8),
                Expanded(
                  child: Text(
                    '${_two(at.day)}/${_two(at.month)}/${at.year} às '
                    '${_hour(at)}',
                    textAlign: TextAlign.end,
                    style: TextStyle(
                      fontSize: PsMedidas.letra13,
                      color: c.textoMudo,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: PsMedidas.espaco12),
            Text(
              notice.title,
              style: TextStyle(
                fontSize: PsMedidas.letra18,
                fontWeight: FontWeight.w800,
                color: c.texto,
              ),
            ),
            if (notice.message.isNotEmpty) ...[
              const SizedBox(height: PsMedidas.espaco8),
              Text(
                notice.message,
                style: TextStyle(fontSize: PsMedidas.letra16, color: c.texto),
              ),
            ],
            if (notice.workOrderId != null) ...[
              const SizedBox(height: PsMedidas.espaco8),
              Text(
                'Esta OS não está na sua lista de OS agora.',
                style: TextStyle(
                  fontSize: PsMedidas.letra14,
                  color: c.textoMudo,
                ),
              ),
            ],
            const SizedBox(height: PsMedidas.espaco20),
            PsSecondaryButton(
              label: 'Fechar',
              onPressed: () => Navigator.of(context).pop(),
            ),
          ],
        ),
      ),
    );
  }
}
