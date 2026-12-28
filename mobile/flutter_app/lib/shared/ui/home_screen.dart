import 'dart:math' as math;

import 'package:flutter/material.dart' hide NavigationDestination;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/auth/role_labels.dart';
import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/bootstrap/bootstrap_session.dart';
import '../../core/config/app_config.dart';
import '../../core/navigation/navigation_launcher.dart';
import '../../core/network/api_error.dart';
import '../../core/network/connectivity_repository.dart';
import '../../core/permissions/mobile_gates.dart';
import '../../core/permissions/permission_resolver.dart';
import '../../core/sync/sync_models.dart';
import '../../core/sync/unsent_provider.dart';
import '../../features/campo/domain/field_vehicle_qr.dart';
import '../../features/checklists/data/checklist_repository.dart';
import '../../features/checklists/ui/checklist_navigation.dart';
import '../../features/expenses/data/expense_repository.dart';
import '../../features/work_orders/data/work_order_repository.dart';
import '../../features/work_orders/domain/work_order_conclusion.dart';
import '../../features/work_orders/domain/work_order_models.dart';
import '../../features/work_orders/ui/abrir_no_gps_button.dart';
import '../theme/ps_cores.dart';
import '../theme/ps_medidas.dart';
import 'erp_scaffold.dart';
import 'mobile_kit.dart';
import 'ps_componentes.dart';

/// COMUM-APP-VISUAL-2412 — a nova tela Início (tInicio).
///
/// A pessoa abre e vê o que fazer agora: o cartão dela, a próxima OS em
/// destaque com a ação de agora e o GPS, "Seu dia" em três números, os atalhos
/// e "Depois desta". Todo dado vem do que o app já tem; nada fingido. CORREÇÃO
/// DO DONO (24/12): a linha dos horários de "Seu dia" saiu — ficam só os três
/// blocos.
class HomeScreen extends ConsumerWidget {
  const HomeScreen({
    this.session,
    this.modoDev = kIsDevMode,
    this.clock = DateTime.now,
    super.key,
  });

  final BootstrapSession? session;

  /// As entradas de Diagnóstico (o ícone do cabeçalho e o atalho) só aparecem
  /// no modo de desenvolvimento.
  final bool modoDev;

  /// Relógio injetável para os testes (o "OS hoje" depende do dia real).
  final DateTime Function() clock;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final fixedSession = session;
    if (fixedSession != null) {
      return _HomeContent(
        session: fixedSession,
        modoDev: modoDev,
        clock: clock,
      );
    }

    final asyncSession = ref.watch(bootstrapNotifierProvider);
    return asyncSession.when(
      data: (value) =>
          _HomeContent(session: value, modoDev: modoDev, clock: clock),
      loading: () =>
          const Scaffold(body: Center(child: CircularProgressIndicator())),
      error: (error, _) => _BootstrapErrorView(
        error: error,
        onRetry: () => ref.read(bootstrapNotifierProvider.notifier).retry(),
      ),
    );
  }
}

String _greetingFor(DateTime now) {
  final hour = now.hour;
  if (hour < 12) return 'Bom dia';
  if (hour < 18) return 'Boa tarde';
  return 'Boa noite';
}

bool _sameDay(DateTime a, DateTime b) =>
    a.year == b.year && a.month == b.month && a.day == b.day;

String _hhmm(DateTime dt) =>
    '${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';

/// A OS que já saiu da prancheta: o mesmo conjunto do grupo "Em campo" da lista
/// (`_WoGroup.field`), para o bloco "Andamento" bater com a lista que ele abre.
bool _emCampo(WorkOrderStatus s) => switch (s) {
  WorkOrderStatus.enRoute ||
  WorkOrderStatus.arrived ||
  WorkOrderStatus.inService ||
  WorkOrderStatus.paused ||
  WorkOrderStatus.pendingApproval ||
  WorkOrderStatus.exception => true,
  _ => false,
};

class _HomeContent extends ConsumerStatefulWidget {
  const _HomeContent({
    required this.session,
    required this.modoDev,
    required this.clock,
  });

  final BootstrapSession session;
  final bool modoDev;
  final DateTime Function() clock;

  @override
  ConsumerState<_HomeContent> createState() => _HomeContentState();
}

class _HomeContentState extends ConsumerState<_HomeContent> {
  WorkOrderRepository? _woRepo;
  Future<List<void>>? _loadFuture;

  @override
  void dispose() {
    _woRepo?.removeListener(_onRepoChanged);
    super.dispose();
  }

  void _onRepoChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _abrirGps(WorkOrder order) async {
    // FP-3a — na entrega o destino é o pátio, não o local da coleta.
    var coletaConcluida = false;
    if (order.checklistId != null &&
        abrirGpsDaEntrega(order, coletaConcluida: true)) {
      coletaConcluida = isCollectionChecklistComplete(
        await ref
            .read(checklistRepositoryProvider)
            .getRunsForWorkOrder(order.localId),
      );
      if (!mounted) return;
    }
    final destino = abrirGpsDaEntrega(order, coletaConcluida: coletaConcluida)
        ? NavigationDestination.entregaDe(order)
        : NavigationDestination.coletaDe(order);
    if (!destino.temDestino) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Sem endereço para abrir no GPS')),
      );
      return;
    }
    final resultado = await ref.read(navigationLauncherProvider).open(destino);
    if (!mounted) return;
    if (resultado == NavigationLaunchResult.noApp) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Não foi possível abrir o GPS.')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final networkStatus = ref.watch(networkStatusProvider);
    final expenseRepository = ref.watch(expenseRepositoryProvider);
    final session = widget.session;
    final resolver = const PermissionResolver();
    final podeLerOs = resolver.has(session.permissions, 'work_orders:read');
    final woRepository = podeLerOs
        ? ref.watch(workOrderRepositoryProvider)
        : null;

    if (_woRepo != woRepository) {
      _woRepo?.removeListener(_onRepoChanged);
      _woRepo = woRepository;
      _woRepo?.addListener(_onRepoChanged);
      _loadFuture = null;
    }

    _loadFuture ??= Future.wait([
      expenseRepository.load(),
      if (woRepository != null) woRepository.load(),
    ]);

    final podeLerDespesas = resolver.hasAny(session.permissions, const [
      'expense_report:read',
      'expense_report:read_own',
    ]);
    final podeAtender = resolver.has(session.permissions, 'work_orders:status');
    final podeLerQr = canReadFieldVehicleQr(session);
    final podeVistoriarPatio = MobileGates.vistoriaPatio.permite(session);
    final modoDev = widget.modoDev;

    final now = widget.clock();
    final online =
        networkStatus == NetworkStatus.online ||
        networkStatus == NetworkStatus.unknown;

    final allTenantOrders = (woRepository?.workOrders ?? const <WorkOrder>[])
        .where((o) => o.tenantId == session.activeTenant.tenantId)
        .toList();
    final abertas = allTenantOrders.where((o) => !o.status.isFinal).toList()
      ..sort((a, b) {
        final ta = a.scheduledAt;
        final tb = b.scheduledAt;
        if (ta == null && tb == null) return a.code.compareTo(b.code);
        if (ta == null) return 1;
        if (tb == null) return -1;
        final c = ta.compareTo(tb);
        return c != 0 ? c : a.code.compareTo(b.code);
      });
    final hoje = abertas
        .where((o) => o.scheduledAt != null && _sameDay(o.scheduledAt!, now))
        .toList();
    final andamento = abertas.where((o) => _emCampo(o.status)).toList();
    final osPendentes = allTenantOrders
        .where((o) => o.syncStatus != SyncStatus.synced)
        .toList();
    // Sem a leitura do aparelho não se afirma "Tudo enviado".
    final unsent = ref
        .watch(unsentProvider(session.activeTenant.tenantId))
        .value;
    final aEnviar = unsent == null
        ? osPendentes.length
        : unsent.count +
              osPendentes.where((o) => !unsent.refs.contains(o.localId)).length;
    // A lista de OS só mostra OS; o resto pendente está na tela de envio.
    final soOs = podeLerOs && aEnviar == osPendentes.length;

    final proxima = abertas.isEmpty
        ? null
        : (abertas.firstWhere(
            (o) => _emCampo(o.status),
            orElse: () => abertas.first,
          ));
    final depoisDesta = abertas
        .where((o) => o.localId != proxima?.localId)
        .take(5)
        .toList();

    return ErpScaffold(
      permissions: session.permissions,
      showAppBar: false,
      body: Column(
        children: [
          MobileNavyHeader(
            greeting: '${_greetingFor(now)}!',
            subtitle:
                '${roleLabel(session.user.tenantRole)} · ${session.activeTenant.displayName}',
            actions: [
              if (modoDev)
                MobileHeaderIconButton(
                  icon: Icons.monitor_heart_outlined,
                  tooltip: 'Diagnóstico',
                  onPressed: () => context.go('/diagnostics'),
                ),
              if (resolver.has(session.permissions, 'notifications:read'))
                IconButton(
                  tooltip: 'Notificações',
                  constraints: const BoxConstraints(
                    minWidth: PsMedidas.toqueMinimo,
                    minHeight: PsMedidas.toqueMinimo,
                  ),
                  style: IconButton.styleFrom(
                    side: BorderSide(color: context.psCores.cabecalhoBorda),
                    foregroundColor: context.psCores.sobreCabecalho,
                  ),
                  icon: const Icon(Icons.notifications_none, size: 22),
                  onPressed: () => context.push('/notifications'),
                ),
            ],
          ),
          Expanded(
            child: FutureBuilder<List<void>>(
              future: _loadFuture,
              builder: (context, snapshot) {
                return Transform.translate(
                  offset: const Offset(0, -8),
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(
                      PsMedidas.margemTela,
                      0,
                      PsMedidas.margemTela,
                      20,
                    ),
                    children: [
                      _UserCard(
                        nome: session.user.name,
                        email: session.user.email,
                        funcao: roleLabel(session.user.tenantRole),
                        online: online,
                        pendentesEnvio: aEnviar,
                        conferido: unsent != null,
                        lastPulledAt: woRepository?.lastPulledAt,
                      ),
                      const SizedBox(height: 12),
                      if (!online) ...[
                        const PsOfflineBanner(),
                        const SizedBox(height: 10),
                      ],
                      if (woRepository != null) ...[
                        if (woRepository.isPulling && allTenantOrders.isEmpty)
                          const PsSkeleton(rows: 3),
                        if ((woRepository.lastPullError != null ||
                                woRepository.lastPullIncomplete) &&
                            !woRepository.isPulling) ...[
                          _WoPullErrorBanner(
                            message:
                                woRepository.lastPullError ??
                                'Não foi possível baixar todas as suas OS agora.',
                            onRetry: () => woRepository.refresh(),
                          ),
                          const SizedBox(height: 10),
                        ],
                        if (woRepository.isPulling &&
                            allTenantOrders.isNotEmpty)
                          const LinearProgressIndicator(),
                        if (proxima != null && !woRepository.isPulling)
                          _NextOsCard(
                            order: proxima,
                            // A tela de atendimento exige `work_orders:status`.
                            podeAtender: podeAtender,
                            onAcao: () => context.go(
                              podeAtender
                                  ? '/work-orders/${proxima.localId}/execute'
                                  : '/work-orders/${proxima.localId}',
                            ),
                            onGps: () => _abrirGps(proxima),
                          ),
                        if (proxima == null &&
                            !woRepository.isPulling &&
                            allTenantOrders.isEmpty)
                          PsEmptyState(
                            icon: Icons.check_circle_outline,
                            title: 'Nenhuma OS para você agora',
                            message:
                                'Quando a central mandar uma, ela aparece aqui e o aparelho avisa.',
                            action: PsSecondaryButton(
                              label: 'Atualizar',
                              icon: Icons.sync,
                              onPressed: () => woRepository.refresh(),
                            ),
                          ),
                      ],
                      const PsSectionTitle(
                        'Seu dia',
                        padding: EdgeInsets.only(
                          top: 12,
                          bottom: 8,
                          left: 4,
                          right: 4,
                        ),
                      ),
                      Row(
                        children: [
                          if (podeLerOs) ...[
                            Expanded(
                              child: MobileStatTile(
                                value: '${hoje.length}',
                                label: 'OS hoje',
                                color: context.psCores.texto,
                                onTap: () =>
                                    context.go('/work-orders?grupo=hoje'),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: MobileStatTile(
                                value: '${andamento.length}',
                                label: 'Andamento',
                                color: context.psCores.link,
                                onTap: () =>
                                    context.go('/work-orders?grupo=em-campo'),
                              ),
                            ),
                            const SizedBox(width: 10),
                          ],
                          Expanded(
                            child: MobileStatTile(
                              value: '$aEnviar',
                              label: 'A enviar',
                              color: context.psCores.atencao,
                              onTap: () => context.go(
                                soOs ? '/work-orders?grupo=a-enviar' : '/sync',
                              ),
                            ),
                          ),
                        ],
                      ),
                      if (podeLerDespesas ||
                          podeLerQr ||
                          podeVistoriarPatio ||
                          modoDev) ...[
                        const PsSectionTitle(
                          'Atalhos',
                          padding: EdgeInsets.only(
                            top: 12,
                            bottom: 8,
                            left: 4,
                            right: 4,
                          ),
                        ),
                        if (podeLerQr) ...[
                          _HomeShortcut(
                            key: const Key('home-ler-qr'),
                            icon: Icons.qr_code_scanner,
                            label: 'Ler QR da etiqueta',
                            onTap: () => context.push(fieldVehicleQrRoutePath),
                          ),
                          if (podeVistoriarPatio || podeLerDespesas || modoDev)
                            const SizedBox(height: 10),
                        ],
                        if (podeVistoriarPatio) ...[
                          _HomeShortcut(
                            key: const Key('home-vistoria-patio'),
                            icon: Icons.fact_check_outlined,
                            label: 'Vistoria de pátio',
                            onTap: () => context.go(yardProcessesLocation()),
                          ),
                          if (podeLerDespesas || modoDev)
                            const SizedBox(height: 10),
                        ],
                        Row(
                          children: [
                            if (podeLerDespesas) ...[
                              Expanded(
                                child: _HomeShortcut(
                                  key: const Key('home-despesas'),
                                  icon: Icons.receipt_long_outlined,
                                  label: 'Despesas',
                                  onTap: () => context.go('/expenses'),
                                ),
                              ),
                              if (modoDev) const SizedBox(width: 10),
                            ],
                            if (modoDev)
                              Expanded(
                                child: _HomeShortcut(
                                  key: const Key('home-diagnostico'),
                                  icon: Icons.shield_outlined,
                                  label: 'Diagnóstico',
                                  onTap: () => context.go('/diagnostics'),
                                ),
                              ),
                          ],
                        ),
                      ],
                      if (podeLerOs) ...[
                        PsSectionTitle(
                          'Depois desta',
                          padding: const EdgeInsets.only(
                            top: 8,
                            bottom: 4,
                            left: 4,
                            right: 4,
                          ),
                          trailing: GestureDetector(
                            onTap: () => context.go('/work-orders'),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                vertical: 14,
                                horizontal: 4,
                              ),
                              child: Text(
                                'Ver todas',
                                style: TextStyle(
                                  fontSize: PsMedidas.letra14,
                                  fontWeight: FontWeight.w700,
                                  color: context.psCores.link,
                                ),
                              ),
                            ),
                          ),
                        ),
                        if (depoisDesta.isEmpty)
                          PsEmptyState(
                            icon: Icons.inbox_outlined,
                            title: 'Nada além da próxima',
                            message:
                                'As outras OS aparecem aqui quando chegarem.',
                          )
                        else
                          for (final order in depoisDesta)
                            _DepoisCard(
                              order: order,
                              onTap: () =>
                                  context.go('/work-orders/${order.localId}'),
                            ),
                      ],
                    ],
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _HomeShortcut extends StatelessWidget {
  const _HomeShortcut({
    required this.icon,
    required this.label,
    required this.onTap,
    super.key,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return PsCard(
      onTap: onTap,
      semanticsLabel: label,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 38),
        child: Row(
          children: [
            Icon(icon, color: c.textoMudo, size: 22),
            const SizedBox(width: 10),
            Flexible(
              child: Text(
                label,
                style: TextStyle(
                  fontSize: PsMedidas.letra16,
                  fontWeight: FontWeight.w700,
                  color: c.texto,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Cartão da pessoa
// ---------------------------------------------------------------------------

class _UserCard extends StatelessWidget {
  const _UserCard({
    required this.nome,
    required this.email,
    required this.funcao,
    required this.online,
    required this.pendentesEnvio,
    required this.conferido,
    required this.lastPulledAt,
  });

  final String? nome;
  final String email;
  final String funcao;
  final bool online;
  final int pendentesEnvio;
  final bool conferido;
  final DateTime? lastPulledAt;

  String get _linhaSync => pendentesEnvio == 0
      ? (conferido ? 'Tudo enviado' : 'Conferindo envios')
      : pendentesEnvio == 1
      ? '1 a enviar'
      : '$pendentesEnvio a enviar';

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final nomeExibido = nome?.trim() ?? '';
    final partes = nomeExibido.split(RegExp(r'\s+'));
    final iniciais = nomeExibido.isEmpty
        ? null
        : (partes.first.characters.first +
                  (partes.length > 1 ? partes.last.characters.first : ''))
              .toUpperCase();
    return PsCard(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14),
            child: Row(
              children: [
                Container(
                  width: 44,
                  height: 44,
                  decoration: BoxDecoration(
                    color: c.superficie2,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  alignment: Alignment.center,
                  child: iniciais == null
                      ? Icon(Icons.person_outline, color: c.texto)
                      : Text(
                          iniciais,
                          style: TextStyle(
                            color: c.texto,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (nomeExibido.isNotEmpty)
                        Text(
                          nomeExibido,
                          style: TextStyle(
                            fontSize: PsMedidas.letra16,
                            fontWeight: FontWeight.w700,
                            color: c.texto,
                          ),
                        ),
                      Text(
                        funcao,
                        style: TextStyle(
                          fontSize: PsMedidas.letra14,
                          fontWeight: FontWeight.w700,
                          color: c.texto,
                        ),
                      ),
                      Text(
                        email,
                        style: TextStyle(
                          fontSize: PsMedidas.letra13,
                          color: c.texto,
                        ),
                      ),
                      const SizedBox(height: 4),
                      PsSituationLabel(
                        online ? 'Online' : 'Sem internet',
                        tone: online ? PillTone.done : PillTone.warning,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 4),
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 14),
            padding: const EdgeInsets.only(top: 8),
            decoration: BoxDecoration(
              border: Border(top: BorderSide(color: c.borda)),
            ),
            child: Row(
              children: [
                Icon(
                  pendentesEnvio == 0 ? Icons.check_circle_outline : Icons.sync,
                  size: 16,
                  color: pendentesEnvio == 0 ? c.sucesso : c.atencao,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    _linhaSync,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: PsMedidas.letra13,
                      fontWeight: FontWeight.w700,
                      color: c.texto,
                    ),
                  ),
                ),
                if (lastPulledAt != null)
                  Text(
                    'Atualizado às ${_hhmm(lastPulledAt!)}',
                    style: TextStyle(
                      fontSize: PsMedidas.letra12,
                      color: c.textoMudo,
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

// ---------------------------------------------------------------------------
// Próxima OS em destaque
// ---------------------------------------------------------------------------

class _NextOsCard extends StatelessWidget {
  const _NextOsCard({
    required this.order,
    required this.podeAtender,
    required this.onAcao,
    required this.onGps,
  });

  final WorkOrder order;
  final bool podeAtender;
  final VoidCallback onAcao;
  final VoidCallback onGps;

  ({String rotulo, IconData icone}) get _acao => !podeAtender
      ? (rotulo: 'Abrir OS', icone: Icons.article_outlined)
      : switch (order.status) {
          WorkOrderStatus.scheduled ||
          WorkOrderStatus.dispatched ||
          WorkOrderStatus.arrived => (
            rotulo: 'Iniciar',
            icone: Icons.navigation_outlined,
          ),
          _ => (rotulo: 'Continuar', icone: Icons.play_arrow_outlined),
        };

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final emAndamento = _emCampo(order.status);
    final acao = _acao;
    final letraGrande = MediaQuery.textScalerOf(context).scale(16) > 16 * 1.1;
    final iconesCabem = MediaQuery.textScalerOf(context).scale(16) < 16 * 1.8;
    final alturaBotaoGrande = math.max(
      PsMedidas.botaoPrincipal,
      MediaQuery.textScalerOf(context).scale(PsMedidas.letra16) * 1.5 + 20,
    );
    final botaoAcao = PsPrimaryButton(
      label: acao.rotulo,
      icon: iconesCabem ? acao.icone : null,
      onPressed: onAcao,
    );
    final botaoGps = PsSecondaryButton(
      label: 'GPS',
      icon: iconesCabem ? Icons.navigation_outlined : null,
      onPressed: onGps,
    );
    return PsCard(
      destacado: true,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  emAndamento
                      ? 'Em andamento'
                      : (order.scheduledAt != null
                            ? 'Próxima, às ${_hhmm(order.scheduledAt!)}'
                            : 'Próxima'),
                  style: TextStyle(
                    fontSize: PsMedidas.letra14,
                    fontWeight: FontWeight.w700,
                    color: c.textoMudo,
                  ),
                ),
              ),
              PsSituationLabel(
                order.status.label,
                tone: pillToneFromStatus(order.status.statusTone),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            order.title,
            style: TextStyle(
              fontSize: PsMedidas.letra22,
              fontWeight: FontWeight.w800,
              height: 1.2,
              color: c.texto,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            '${order.customerName} · ${order.code}',
            style: TextStyle(fontSize: PsMedidas.letra14, color: c.textoMudo),
          ),
          const SizedBox(height: 4),
          Row(
            children: [
              Icon(Icons.location_on_outlined, size: 16, color: c.textoMudo),
              const SizedBox(width: 4),
              Expanded(
                child: Text(
                  order.serviceAddress,
                  style: TextStyle(
                    fontSize: PsMedidas.letra14,
                    color: c.textoMudo,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          if (letraGrande)
            Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                ConstrainedBox(
                  constraints: BoxConstraints(minHeight: alturaBotaoGrande),
                  child: botaoAcao,
                ),
                const SizedBox(height: 8),
                ConstrainedBox(
                  constraints: BoxConstraints(minHeight: alturaBotaoGrande),
                  child: botaoGps,
                ),
              ],
            )
          else
            IntrinsicHeight(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(flex: 17, child: botaoAcao),
                  const SizedBox(width: 8),
                  Expanded(flex: 8, child: botaoGps),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// "Depois desta" — os cartões seguintes
// ---------------------------------------------------------------------------

class _DepoisCard extends StatelessWidget {
  const _DepoisCard({required this.order, required this.onTap});

  final WorkOrder order;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return MobileOsCard(
      code: order.code,
      title: order.title,
      customerLine: order.customerName,
      accentColor: switch (order.priority.statusTone) {
        'danger' => c.erro,
        'warning' => c.atencao,
        'success' => c.sucesso,
        'info' => c.informacao,
        'purple' => c.pendente,
        'local' => c.noLocal,
        _ => c.borda,
      },
      priorityLabel:
          order.priority == WorkOrderPriority.high ||
              order.priority == WorkOrderPriority.critical
          ? order.priority.label
          : null,
      priorityTone: pillToneFromStatus(order.priority.statusTone),
      statusLabel: order.status.label,
      statusTone: pillToneFromStatus(order.status.statusTone),
      address: order.serviceAddress,
      time: order.scheduledAt != null ? _hhmm(order.scheduledAt!) : null,
      onTap: onTap,
    );
  }
}

// ---------------------------------------------------------------------------
// Banners e erro
// ---------------------------------------------------------------------------

class _WoPullErrorBanner extends StatelessWidget {
  const _WoPullErrorBanner({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: context.psCores.erroFundo,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.psCores.erro),
      ),
      child: Row(
        children: [
          Icon(
            Icons.cloud_off_outlined,
            color: context.psCores.textoSobreEstado(context.psCores.erro),
            size: 18,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontSize: PsMedidas.letra12,
                color: context.psCores.textoSobreEstado(context.psCores.erro),
              ),
            ),
          ),
          TextButton(
            onPressed: onRetry,
            style: TextButton.styleFrom(
              foregroundColor: context.psCores.textoSobreEstado(
                context.psCores.erro,
              ),
            ),
            child: const Text('Tentar novamente'),
          ),
        ],
      ),
    );
  }
}

class _BootstrapErrorView extends StatelessWidget {
  const _BootstrapErrorView({required this.error, required this.onRetry});

  final Object error;
  final VoidCallback onRetry;

  String get _safeMessage {
    if (error is ApiError) return (error as ApiError).safeMessage;
    return 'Não foi possível carregar os dados do sistema. '
        'Verifique sua conexão e tente novamente.';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                Icons.cloud_off_outlined,
                size: 48,
                color: context.psCores.erro,
              ),
              const SizedBox(height: 16),
              Text(
                'Erro ao carregar sistema',
                style: Theme.of(context).textTheme.titleMedium,
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 8),
              Text(
                _safeMessage,
                style: TextStyle(color: context.psCores.textoMudo),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 24),
              FilledButton.icon(
                onPressed: onRetry,
                icon: const Icon(Icons.refresh),
                label: const Text('Tentar novamente'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
