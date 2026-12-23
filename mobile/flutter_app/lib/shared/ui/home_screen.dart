import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/auth/role_labels.dart';
import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/bootstrap/bootstrap_session.dart';
import '../../core/config/app_config.dart';
import '../../core/network/api_error.dart';
import '../../core/network/connectivity_repository.dart';
import '../../core/permissions/mobile_gates.dart';
import '../../core/permissions/permission_resolver.dart';
import '../../core/sync/sync_models.dart';
import '../../features/checklists/ui/checklist_navigation.dart';
import '../../features/expenses/data/expense_repository.dart';
import '../../features/expenses/domain/expense_models.dart';
import '../../features/work_orders/data/work_order_repository.dart';
import '../../features/work_orders/domain/work_order_models.dart';
import '../theme/ps_cores.dart';
import 'erp_components.dart';
import 'erp_scaffold.dart';
import 'mobile_kit.dart';

class HomeScreen extends ConsumerWidget {
  const HomeScreen({this.session, this.modoDev = kIsDevMode, super.key});

  final BootstrapSession? session;

  /// As duas entradas de Diagnóstico (o ícone do cabeçalho e o atalho) só aparecem no modo de desenvolvimento
  /// (resposta 2.2 do dono, B-MOBILE-GATE-CHAVE). O padrão é a constante de compilação; o teste injeta o valor.
  final bool modoDev;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final fixedSession = session;
    if (fixedSession != null) {
      return _HomeContent(session: fixedSession, modoDev: modoDev);
    }

    final asyncSession = ref.watch(bootstrapNotifierProvider);
    return asyncSession.when(
      data: (value) => _HomeContent(session: value, modoDev: modoDev),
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

Color _accentForTone(String tone, PsCores c) => switch (tone) {
  'danger' => c.erro,
  'warning' => c.atencao,
  'success' => c.sucesso,
  'info' => c.informacao,
  _ => c.textoMudo,
};

String _hhmm(DateTime dt) =>
    '${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';

class _HomeContent extends ConsumerStatefulWidget {
  const _HomeContent({required this.session, required this.modoDev});

  final BootstrapSession session;
  final bool modoDev;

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

  @override
  Widget build(BuildContext context) {
    final networkStatus = ref.watch(networkStatusProvider);
    final expenseRepository = ref.watch(expenseRepositoryProvider);
    final woRepository = ref.watch(workOrderRepositoryProvider);

    if (_woRepo != woRepository) {
      _woRepo?.removeListener(_onRepoChanged);
      _woRepo = woRepository;
      _woRepo!.addListener(_onRepoChanged);
      _loadFuture = null;
    }

    _loadFuture ??= Future.wait([
      expenseRepository.load(),
      woRepository.load(),
    ]);

    final session = widget.session;
    final resolver = const PermissionResolver();
    final perms = session.permissions;
    final canCreatePc = resolver.has(perms, 'expense_report:create');
    final canVistoriarPatio = MobileGates.vistoriaPatio.permite(session);
    final modoDev = widget.modoDev;
    // B-SAN3-17 (P1): o aviso de localização, só para quem envia e ainda não
    // decidiu (ou precisa confirmar de novo).

    final today = DateTime.now();
    final allTenantOrders = woRepository.workOrders
        .where((o) => o.tenantId == session.activeTenant.tenantId)
        .toList();
    final openOrders = allTenantOrders.where((o) => !o.status.isFinal).toList();
    // B-SAN3-13 (E1, "Só as abertas") — "OS hoje" conta as ABERTAS agendadas hoje; e o tile que contava as
    // concluídas (sempre 0 depois de cada sync, já que a OS concluída e sincronizada sai do aparelho) passa a contar
    // o que o técnico ainda tem a ENVIAR: OS com `syncStatus` diferente de sincronizado.
    final todayOrders = openOrders
        .where((o) => o.scheduledAt != null && _sameDay(o.scheduledAt!, today))
        .toList();
    final toSyncCount = allTenantOrders
        .where((o) => o.syncStatus != SyncStatus.synced)
        .length;
    final pendingReports = expenseRepository.reports
        .where((r) => r.status == ExpenseReportStatus.syncPending)
        .length;

    final listOrders = (todayOrders.isNotEmpty ? todayOrders : openOrders)
        .take(5)
        .toList();

    return ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          MobileNavyHeader(
            greeting: '${_greetingFor(today)}!',
            subtitle:
                '${roleLabel(session.user.tenantRole)} · ${session.activeTenant.displayName}',
            actions: [
              if (modoDev)
                MobileHeaderIconButton(
                  icon: Icons.monitor_heart_outlined,
                  tooltip: 'Diagnóstico',
                  onPressed: () => context.go('/diagnostics'),
                ),
            ],
          ),
          Expanded(
            child: FutureBuilder<List<void>>(
              future: _loadFuture,
              builder: (context, snapshot) {
                return Transform.translate(
                  offset: const Offset(0, -22),
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 20),
                    children: [
                      _UserCard(
                        session: session,
                        pendingSync: pendingReports,
                        lastPulledAt: woRepository.lastPulledAt,
                        online:
                            networkStatus == NetworkStatus.online ||
                            networkStatus == NetworkStatus.unknown,
                      ),
                      const SizedBox(height: 14),

                      if (networkStatus != NetworkStatus.online &&
                          networkStatus != NetworkStatus.unknown) ...[
                        NetworkStatusBanner(status: networkStatus),
                        const SizedBox(height: 10),
                      ],
                      if (woRepository.isPulling)
                        const Padding(
                          padding: EdgeInsets.only(bottom: 10),
                          child: LinearProgressIndicator(),
                        ),
                      if ((woRepository.lastPullError != null ||
                              woRepository.lastPullIncomplete) &&
                          !woRepository.isPulling) ...[
                        _WoPullErrorBanner(
                          message:
                              woRepository.lastPullError ??
                              'Não foi possível baixar todas as suas OS agora. '
                                  'Os dados podem estar desatualizados.',
                          onRetry: () => woRepository.refresh(),
                        ),
                        const SizedBox(height: 10),
                      ],

                      const MobileSectionLabel('Resumo de hoje'),
                      Row(
                        children: [
                          Expanded(
                            child: MobileStatTile(
                              value: '${todayOrders.length}',
                              label: 'OS hoje',
                              color: context.psCores.link,
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: MobileStatTile(
                              value: '$toSyncCount',
                              label: 'A sincronizar',
                              color: context.psCores.sucesso,
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: MobileStatTile(
                              value: '${openOrders.length}',
                              label: 'Pendentes',
                              color: context.psCores.atencao,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 18),

                      const MobileSectionLabel('Atalhos opcionais'),
                      Row(
                        children: [
                          if (canCreatePc) ...[
                            Expanded(
                              child: MobileActionTile(
                                icon: Icons.receipt_long_outlined,
                                label: 'Despesas',
                                onTap: () => context.go('/expenses'),
                              ),
                            ),
                            const SizedBox(width: 10),
                          ],
                          Expanded(
                            child: MobileActionTile(
                              icon: Icons.sync_outlined,
                              label: 'Sincronizar',
                              onTap: () => context.go('/sync'),
                            ),
                          ),
                          if (canVistoriarPatio) ...[
                            const SizedBox(width: 10),
                            Expanded(
                              child: MobileActionTile(
                                icon: Icons.fact_check_outlined,
                                label: 'Vistoria de pátio',
                                onTap: () =>
                                    context.go(yardProcessesLocation()),
                              ),
                            ),
                          ],
                          if (modoDev) ...[
                            const SizedBox(width: 10),
                            Expanded(
                              child: MobileActionTile(
                                icon: Icons.shield_outlined,
                                label: 'Diagnóstico',
                                onTap: () => context.go('/diagnostics'),
                              ),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 18),

                      Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Row(
                          children: [
                            Text(
                              'Minhas OS',
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w800,
                                color: context.psCores.texto,
                              ),
                            ),
                            const Spacer(),
                            if (allTenantOrders.isNotEmpty)
                              GestureDetector(
                                onTap: () => context.go('/work-orders'),
                                child: Text(
                                  'Ver todas',
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w700,
                                    color: context.psCores.link,
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ),

                      if (listOrders.isEmpty && !woRepository.isPulling)
                        const _EmptyOsCard()
                      else
                        for (final order in listOrders)
                          MobileOsCard(
                            code: order.code,
                            title: order.title,
                            customerLine: order.customerName,
                            accentColor: _accentForTone(
                              order.priority.statusTone,
                              context.psCores,
                            ),
                            priorityLabel: order.priority.label,
                            priorityTone: pillToneFromStatus(
                              order.priority.statusTone,
                            ),
                            statusLabel: order.status.label,
                            statusTone: pillToneFromStatus(
                              order.status.statusTone,
                            ),
                            address: order.serviceAddress,
                            time: order.scheduledAt != null
                                ? _hhmm(order.scheduledAt!)
                                : null,
                            onTap: () =>
                                context.go('/work-orders/${order.localId}'),
                          ),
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

// ---------------------------------------------------------------------------
// Cartão do usuário (avatar, nome, papel, status online + linha de sync)
// ---------------------------------------------------------------------------

class _UserCard extends StatelessWidget {
  const _UserCard({
    required this.session,
    required this.pendingSync,
    required this.lastPulledAt,
    required this.online,
  });

  final BootstrapSession session;
  final int pendingSync;
  final DateTime? lastPulledAt;
  final bool online;

  String get _initials {
    final email = session.user.email;
    return email.isNotEmpty ? email[0].toUpperCase() : 'U';
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: context.psCores.superficie,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.psCores.borda),
        boxShadow: context.psCores.sombra,
      ),
      padding: const EdgeInsets.all(14),
      child: Column(
        children: [
          Row(
            children: [
              Container(
                width: 44,
                height: 44,
                decoration: BoxDecoration(
                  color: context.psCores.cabecalho,
                  borderRadius: BorderRadius.circular(12),
                ),
                alignment: Alignment.center,
                child: Text(
                  _initials,
                  style: TextStyle(
                    color: context.psCores.textoMudo,
                    fontWeight: FontWeight.w800,
                    fontSize: 16,
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      session.user.email.split('@').first,
                      style: TextStyle(
                        fontSize: 14.5,
                        fontWeight: FontWeight.w800,
                        color: context.psCores.texto,
                      ),
                    ),
                    Text(
                      '${roleLabel(session.user.tenantRole)} · ${session.activeTenant.displayName}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12,
                        color: context.psCores.textoMudo,
                      ),
                    ),
                  ],
                ),
              ),
              _OnlineDot(online: online),
            ],
          ),
          Padding(
            padding: EdgeInsets.symmetric(vertical: 12),
            child: Divider(height: 1, color: context.psCores.borda),
          ),
          Row(
            children: [
              Expanded(
                child: _SyncStat(
                  icon: Icons.sync_outlined,
                  value: pendingSync == 0
                      ? 'Tudo sincronizado'
                      : '$pendingSync ${pendingSync == 1 ? 'pendente' : 'pendentes'}',
                  label: pendingSync == 0 ? 'nada na fila' : 'a sincronizar',
                ),
              ),
              Container(width: 1, height: 30, color: context.psCores.borda),
              Expanded(
                child: _SyncStat(
                  icon: Icons.check_circle_outline,
                  value: lastPulledAt != null ? _hhmm(lastPulledAt!) : '—',
                  label: 'último sync',
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _OnlineDot extends StatelessWidget {
  const _OnlineDot({required this.online});

  final bool online;

  @override
  Widget build(BuildContext context) {
    final color = online ? context.psCores.sucesso : context.psCores.textoMudo;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 8,
          height: 8,
          decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        ),
        const SizedBox(width: 5),
        Text(
          online ? 'Online' : 'Offline',
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w700,
            color: color,
          ),
        ),
      ],
    );
  }
}

class _SyncStat extends StatelessWidget {
  const _SyncStat({
    required this.icon,
    required this.value,
    required this.label,
  });

  final IconData icon;
  final String value;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: Row(
        children: [
          Icon(icon, size: 18, color: context.psCores.textoMudo),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  value,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w800,
                    color: context.psCores.texto,
                  ),
                ),
                Text(
                  label,
                  style: TextStyle(
                    fontSize: 10.5,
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

class _EmptyOsCard extends StatelessWidget {
  const _EmptyOsCard();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
      decoration: BoxDecoration(
        color: context.psCores.superficie,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.psCores.borda),
      ),
      child: Column(
        children: [
          Icon(
            Icons.inbox_outlined,
            size: 34,
            color: context.psCores.textoMudo,
          ),
          SizedBox(height: 8),
          Text(
            'Nenhuma OS atribuída',
            style: TextStyle(
              fontWeight: FontWeight.w800,
              color: context.psCores.texto,
            ),
          ),
          SizedBox(height: 4),
          Text(
            'Suas ordens de serviço aparecem aqui quando forem atribuídas.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12.5, color: context.psCores.textoMudo),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Banners de estado do pull de OS (variantes específicas da Home)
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
          Icon(Icons.cloud_off_outlined, color: context.psCores.erro, size: 18),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(fontSize: 12.5, color: context.psCores.erro),
            ),
          ),
          TextButton(onPressed: onRetry, child: const Text('Tentar novamente')),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Bootstrap error view (mostrado quando bootstrapSessionProvider falha)
// ---------------------------------------------------------------------------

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
