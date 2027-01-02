import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../../../shared/ui/session_list_refresh.dart';
export '../../../shared/ui/session_list_refresh.dart'
    show workOrderListAutoRefresh;
import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/auth_repository.dart';
import '../../../core/auth/listen_sessions.dart';
import '../../../core/auth/session_renewal.dart';
import '../../../core/auth/tenant_switch_orchestrator.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/bootstrap/bootstrap_session_match.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../core/sync/pending_count_provider.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_user_scope.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../../shared/ui/organization_avatar.dart';
import '../data/other_patios_calls.dart';
import '../data/work_order_repository.dart';
import '../domain/work_order_models.dart';
import 'field_dispatch_inbox.dart';

// ---------------------------------------------------------------------------
// B-APP-ORG-2 (A2; Emendas 1.8 §3.3 e §5.2, 1.8.2 §4.3): a seção "Outros
// pátios". Os chamados abertos dos outros pátios em que a pessoa está ativa,
// trazidos pelas sessões de escuta (A1, `otherPatiosCallsProvider`), só de
// leitura. Tocar num chamado ou no bloco troca o pátio pelo ponto único do
// #613 (`tenantSwitchOrchestratorProvider`, que fecha a porta do envio), com a
// confirmação do #613 quando há envio pendente no pátio atual. Sem tela de
// escolha. Os textos da troca são os da Seleção aprovada (opção A, 20/11), com
// "pátio" no lugar de "organização", como no resto do app de guincho.
// ---------------------------------------------------------------------------

/// "1 envio pendente" / "N envios pendentes" (singular e plural, F70-3).
String otherPatiosPendingLabel(int count) =>
    count == 1 ? '1 envio pendente' : '$count envios pendentes';

/// A recusa (403) da troca, depois de "Não foi possível entrar em X.".
const kOtherPatioRefusedDetail =
    'O pátio pode estar suspenso ou o seu acesso foi retirado. Fale com o '
    'administrador dele.';

const kOtherPatioRetryDetail = 'Tente de novo em instantes.';

const kWorkOrderListOfflineMessage =
    'Sem conexão. Mostrando o que está salvo neste aparelho.';

const kOtherPatiosOfflineMessage =
    'Sem conexão. Os chamados dos outros pátios aparecem quando a internet '
    'voltar; trocar de pátio também precisa dela.';

enum _PendingChoice { sendFirst, switchAnyway }

/// Lista (tarefa 2): a lista se atualiza sozinha a cada 15 min, como as outras
/// telas que já têm o relógio de 15 min (`field_dispatch_decision_screen.dart`,
/// `yard_processes_screen.dart`).

// ---------------------------------------------------------------------------
// Status group filter
// ---------------------------------------------------------------------------

enum _WoGroup { all, scheduled, field, done }

extension _WoGroupX on _WoGroup {
  String get label => switch (this) {
    _WoGroup.all => 'Todas',
    _WoGroup.scheduled => 'Agendadas',
    _WoGroup.field => 'Em campo',
    _WoGroup.done => 'Concluídas',
  };

  bool matches(WorkOrderStatus s) => switch (this) {
    _WoGroup.all => true,
    _WoGroup.scheduled =>
      s == WorkOrderStatus.scheduled || s == WorkOrderStatus.dispatched,
    _WoGroup.field =>
      s == WorkOrderStatus.enRoute ||
          s == WorkOrderStatus.arrived ||
          s == WorkOrderStatus.inService ||
          s == WorkOrderStatus.paused ||
          s == WorkOrderStatus.pendingApproval ||
          s == WorkOrderStatus.exception,
    _WoGroup.done =>
      s == WorkOrderStatus.completed ||
          s == WorkOrderStatus.approved ||
          s == WorkOrderStatus.rejected ||
          s == WorkOrderStatus.cancelled,
  };
}

// ---------------------------------------------------------------------------
// Screen — alvo visual: screen-refs/mobile/os-lista.png
// ---------------------------------------------------------------------------

class WorkOrderListScreen extends ConsumerStatefulWidget {
  const WorkOrderListScreen({this.grupoInicial, super.key});

  /// O filtro inicial vindo da rota (`/work-orders?grupo=…`): `em-campo`,
  /// `hoje` (OS abertas de hoje) ou `a-enviar` (OS com envio pendente).
  /// Outros valores (ou ausente) abrem em "Todas".
  final String? grupoInicial;

  @override
  ConsumerState<WorkOrderListScreen> createState() =>
      _WorkOrderListScreenState();
}

class _WorkOrderListScreenState extends ConsumerState<WorkOrderListScreen> {
  _WoGroup _group = _WoGroup.all;
  bool _soHoje = false;
  bool _soPendentesEnvio = false;
  WorkOrderPriority? _priority;
  WorkOrderServiceType? _tipo;
  String _query = '';

  @override
  void initState() {
    super.initState();
    final g = widget.grupoInicial;
    if (g == 'em-campo') {
      _group = _WoGroup.field;
    } else if (g == 'a-enviar') {
      _soPendentesEnvio = true;
    } else if (g == 'hoje') {
      _soHoje = true;
    }
    // A lista se atualiza sozinha (#1165/#1173), com o filtro da rota.
    _refreshTimer = SessionListRefresh(() async {
      if (!mounted) return;
      await ref.read(workOrderRepositoryProvider).refresh();
    });
  }

  bool _ehHoje(WorkOrder o) {
    final t = o.scheduledAt?.toLocal();
    if (t == null) return false;
    final agora = DateTime.now();
    return t.year == agora.year && t.month == agora.month && t.day == agora.day;
  }

  int _dispatchInboxToken = 0;
  final _searchController = TextEditingController();
  WorkOrderRepository? _repo;
  SessionListRefresh? _refreshTimer;

  // ── "Outros pátios" (A2) ──
  /// Os blocos do último ciclo; `null` = ainda nenhum ciclo nesta sessão.
  List<OtherPatioBlock>? _others;
  bool _othersLoading = false;
  Future<void>? _othersInFlight;

  /// A sessão viva e os pátios para os quais [_others] vale.
  String? _othersFor;
  DateTime? _othersPulledAt;

  /// Envios pendentes de cada outro pátio, da pessoa daquele pátio (o `sub`
  /// da sessão de escuta). Sem sessão de escuta, sem número.
  Map<String, int> _othersPending = const {};

  /// A troca em curso (o nome do pátio) e a última que não deu.
  String? _switchingTo;
  bool _switchBusy = false;
  (String, String)? _switchFailure;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final repo = ref.read(workOrderRepositoryProvider);
    if (_repo != repo) {
      _repo?.removeListener(_onRepoChanged);
      _repo = repo;
      _repo!.addListener(_onRepoChanged);
    }
  }

  @override
  void dispose() {
    _refreshTimer?.dispose();
    _repo?.removeListener(_onRepoChanged);
    _searchController.dispose();
    super.dispose();
  }

  void _onRepoChanged() {
    if (!mounted) return;
    setState(() {});
    // "Outros pátios" atualiza nas mesmas ocasiões da lista (1.8 §3.3): a
    // lista acabou de baixar do servidor (abrir, puxar, sincronizar).
    final pulledAt = _repo?.lastPulledAt;
    if (pulledAt != null && pulledAt != _othersPulledAt) {
      _othersPulledAt = pulledAt;
      _loadOthers();
    }
  }

  // ── "Outros pátios" ───────────────────────────────────────────────────────

  /// Os outros pátios da sessão viva, na ordem do bootstrap. Vazio sem sessão
  /// ou com o bootstrap de outra sessão (a troca acabou de acontecer).
  List<TenantContext> _otherTenants(BootstrapSession? boot) {
    final live = ref.read(authStateProvider).asData?.value;
    final current = live?.session;
    if (current == null || boot == null) return const [];
    if (!bootstrapMatchesLiveSession(boot, live)) return const [];
    return [
      for (final t in boot.availableTenants)
        if (t.tenantId != current.user.tenantId) t,
    ];
  }

  String? _othersKeyOf(BootstrapSession? boot) {
    final current = ref.read(authStateProvider).asData?.value.session;
    if (current == null) return null;
    final ids = _otherTenants(boot).map((t) => t.tenantId).join(',');
    return '${sessionKeyOf(current)}|$ids';
  }

  /// A sessão viva ou os pátios mudaram: os blocos de antes não valem mais, e
  /// um ciclo novo começa depois deste quadro.
  void _syncOthersKey(BootstrapSession? boot) {
    final key = _othersKeyOf(boot);
    if (key == _othersFor) return;
    _othersFor = key;
    _others = null;
    _othersPending = const {};
    _switchFailure = null;
    if (key == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _loadOthers();
    });
  }

  /// Um ciclo da escuta. Pedidos simultâneos viram um só; o resultado de uma
  /// sessão que já mudou é descartado.
  Future<void> _loadOthers() => _othersInFlight ??= _doLoadOthers()
      .whenComplete(() => _othersInFlight = null);

  Future<void> _doLoadOthers() async {
    final boot = ref.read(bootstrapSessionProvider).asData?.value;
    final current = ref.read(authStateProvider).asData?.value.session;
    final key = _othersKeyOf(boot);
    if (current == null || boot == null || key == null) return;
    if (_otherTenants(boot).isEmpty) {
      if (mounted && _othersFor == key) setState(() => _others = const []);
      return;
    }
    // Sem internet, nada é pedido: os blocos que já havia ficam.
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) return;
    if (mounted) setState(() => _othersLoading = true);
    try {
      final blocks = await ref
          .read(otherPatiosCallsProvider)
          .load(current: current, tenants: boot.availableTenants);
      final pending = await _pendingOf(blocks);
      if (!mounted || _othersFor != key) return;
      setState(() {
        _others = blocks;
        _othersPending = pending;
      });
    } catch (_) {
      // Cada bloco já falha sozinho dentro do `load`; aqui só sobra o que nem
      // chegou a ele. Os blocos que havia ficam.
    } finally {
      if (mounted) setState(() => _othersLoading = false);
    }
  }

  /// "N envios pendentes" de cada outro pátio: a fila guarda a pessoa de cada
  /// pátio, e a sessão de escuta diz quem ela é lá. Só leitura; erro = sem
  /// número (nada inventado).
  Future<Map<String, int>> _pendingOf(List<OtherPatioBlock> blocks) async {
    try {
      final queue = ref.read(syncQueueRepositoryProvider);
      final people = {
        for (final s in ref.read(listenSessionsProvider).sessions)
          s.tenantId: s.user.sub,
      };
      final counts = <String, int>{};
      for (final block in blocks) {
        final person = people[block.tenantId];
        if (person == null) continue;
        final pending = await queue.pendingForTenant(block.tenantId);
        final mine = partitionByUser(pending, person).mine.length;
        if (mine > 0) counts[block.tenantId] = mine;
      }
      return counts;
    } catch (_) {
      return const {};
    }
  }

  /// Tocar num chamado ou no bloco de outro pátio: com envio pendente no pátio
  /// atual, primeiro a confirmação do #613; depois a troca pelo ponto único.
  Future<void> _openOther(
    OtherPatioBlock block, {
    WorkOrder? order,
    required String activeName,
  }) async {
    if (_switchBusy) return; // dois toques fazem UM pedido
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) {
      setState(
        () => _switchFailure = (block.tenantName, kTenantSwitchOfflineMessage),
      );
      return;
    }
    _switchBusy = true;
    try {
      final pending = await ref.read(
        pendingCountForActiveSessionProvider.future,
      );
      if (!mounted) return;
      if (pending > 0) {
        final choice = await _confirmPending(
          block.tenantName,
          activeName,
          pending,
        );
        if (choice == null || !mounted) return;
        if (choice == _PendingChoice.sendFirst) {
          // a passada do pátio atual roda antes da troca
          await ref.read(autoSyncCoordinatorProvider.notifier).triggerManual();
          if (!mounted) return;
        }
      }
      await _switchToOther(block, order: order);
    } finally {
      _switchBusy = false;
    }
  }

  Future<_PendingChoice?> _confirmPending(
    String targetName,
    String activeName,
    int pending,
  ) {
    return showDialog<_PendingChoice>(
      context: context,
      builder: (ctx) => AlertDialog(
        key: const Key('troca-pendencias'),
        icon: Icon(Icons.cloud_upload_outlined, color: context.psCores.atencao),
        title: Text(
          '${pending == 1 ? 'Envio pendente' : 'Envios pendentes'} em '
          '$activeName',
        ),
        content: Text(
          pending == 1
              ? 'Você tem ${otherPatiosPendingLabel(pending)} em $activeName. '
                    'Ele fica guardado neste aparelho e é enviado quando você '
                    'voltar para $activeName.'
              : 'Você tem ${otherPatiosPendingLabel(pending)} em $activeName. '
                    'Eles ficam guardados neste aparelho e são enviados quando '
                    'você voltar para $activeName.',
        ),
        actionsOverflowDirection: VerticalDirection.down,
        actionsOverflowButtonSpacing: 8,
        actions: [
          FilledButton.icon(
            key: const Key('troca-enviar-agora'),
            onPressed: () => Navigator.of(ctx).pop(_PendingChoice.sendFirst),
            icon: const Icon(Icons.cloud_upload_outlined, size: 18),
            label: const Text('Enviar agora'),
          ),
          OutlinedButton(
            key: const Key('troca-assim-mesmo'),
            onPressed: () => Navigator.of(ctx).pop(_PendingChoice.switchAnyway),
            child: Text('Trocar para $targetName assim mesmo'),
          ),
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancelar'),
          ),
        ],
      ),
    );
  }

  Future<void> _switchToOther(OtherPatioBlock block, {WorkOrder? order}) async {
    final tenantId = block.tenantId;
    final router = GoRouter.maybeOf(context);
    final messenger = ScaffoldMessenger.maybeOf(context);
    setState(() {
      _switchingTo = block.tenantName;
      _switchFailure = null;
    });
    try {
      // O pátio ainda está na seção (pode ter saído enquanto a confirmação
      // estava aberta): só então a troca, SEMPRE pelo ponto único (G-ORQ).
      if (!(_others ?? const []).any((b) => b.tenantId == tenantId)) {
        throw const TenantSwitchRefusedError();
      } else {
        await ref.read(tenantSwitchOrchestratorProvider).run(tenantId);
      }
      if (!mounted) return;
      messenger?.showSnackBar(
        SnackBar(content: Text('Agora você está em ${block.tenantName}.')),
      );
      if (order != null) await _openSwitchedOrder(order, router);
    } on TenantSwitchBusyError catch (e) {
      _failSwitch(block, e.safeMessage);
    } on ApiNetworkError {
      _failSwitch(block, kTenantSwitchOfflineMessage);
    } on ApiTimeoutError {
      _failSwitch(block, kTenantSwitchOfflineMessage);
    } on TenantSwitchRefusedError {
      _failSwitch(block, kOtherPatioRefusedDetail);
    } on TenantSwitchMismatchError {
      _failSwitch(block, kOtherPatioRetryDetail);
    } on ApiError catch (e) {
      _failSwitch(block, e.safeMessage);
    } catch (_) {
      _failSwitch(block, kOtherPatioRetryDetail);
    } finally {
      if (mounted) setState(() => _switchingTo = null);
    }
  }

  /// Depois da troca, o chamado tocado abre, se já estiver no aparelho no pátio
  /// novo (o servidor manda o mesmo id). Se não estiver, fica a lista do pátio
  /// novo.
  Future<void> _openSwitchedOrder(WorkOrder order, GoRouter? router) async {
    final serverId = order.serverId;
    if (serverId == null || router == null) return;
    try {
      final live = ref.read(authStateProvider).asData?.value.session;
      // o bootstrap e o repositório do pátio novo (não os da sessão anterior)
      final boot = await ref.read(bootstrapSessionProvider.future);
      if (!mounted || boot.activeTenant.tenantId != live?.user.tenantId) return;
      final repo = ref.read(workOrderRepositoryProvider);
      await repo.load();
      if (repo.hasRemote) await repo.refresh();
      for (final local in repo.workOrders) {
        if (local.serverId == serverId &&
            local.tenantId == live?.user.tenantId) {
          router.go('/work-orders/${local.localId}');
          return;
        }
      }
    } catch (_) {
      // fica a lista do pátio novo
    }
  }

  void _failSwitch(OtherPatioBlock block, String message) {
    if (!mounted) return;
    setState(() => _switchFailure = (block.tenantName, message));
  }

  @override
  Widget build(BuildContext context) {
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (v) => v, orElse: () => null);
    final repo = ref.watch(workOrderRepositoryProvider);
    // "Outros pátios": a sessão viva e a rede decidem a seção.
    ref.watch(authStateProvider);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;

    final canRead = session == null
        ? false
        : const PermissionResolver().has(
            session.permissions,
            'work_orders:read',
          );
    final canCreate = session == null
        ? false
        : const PermissionResolver().has(
            session.permissions,
            'work_orders:create',
          );

    if (!canRead) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            const _ListHeader(),
            const Expanded(
              child: PermissionBlockedState(
                title: 'Acesso não permitido',
                message: 'Fale com o administrador da sua organização.',
              ),
            ),
          ],
        ),
      );
    }

    _syncOthersKey(session);
    final others = _buildOthers(session, offline);

    return ErpScaffold(
      showAppBar: false,
      floatingActionButton: canCreate
          ? FloatingActionButton.extended(
              onPressed: () => context.go('/work-orders/new'),
              backgroundColor: context.psCores.acao,
              foregroundColor: context.psCores.sobreAcao,
              icon: const Icon(Icons.add),
              label: const Text('Nova OS'),
            )
          : null,
      body: FutureBuilder<void>(
        future: repo.load(),
        builder: (context, _) {
          final filtered = _applyFilters(repo.workOrders);
          final daVez = _osDaVez(repo.workOrders);
          return RefreshIndicator(
            onRefresh: () async {
              setState(() => _dispatchInboxToken++);
              await Future.wait<void>([repo.refresh(), _loadOthers()]);
            },
            child: Column(
              children: [
                const _ListHeader(),
                if (offline)
                  const Padding(
                    padding: EdgeInsets.fromLTRB(16, 10, 16, 0),
                    child: MobileNoticeBanner(
                      key: Key('lista-sem-conexao'),
                      icon: Icons.wifi_off,
                      message: kWorkOrderListOfflineMessage,
                      tone: PillTone.warning,
                    ),
                  ),
                // Pull state banners
                if (repo.isPulling) const LinearProgressIndicator(),
                if ((repo.lastPullError != null || repo.lastPullIncomplete) &&
                    !repo.isPulling)
                  _PullErrorBanner(
                    message:
                        repo.lastPullError ??
                        'Não foi possível baixar todas as suas OS agora. '
                            'Os dados podem estar desatualizados.',
                    onRetry: () => repo.refresh(),
                  ),
                if (repo.lastPulledAt != null && !repo.isPulling)
                  _LastUpdatedBanner(at: repo.lastPulledAt!),
                if (repo.hasRemote &&
                    repo.lastPulledAt == null &&
                    !repo.isPulling &&
                    repo.lastPullError == null)
                  const _LocalCacheBanner(),
                // B-APP-ACEITE-DESPACHO — a OS que a central mandou e espera resposta.
                FieldDispatchInbox(refreshToken: _dispatchInboxToken),

                // Filtros de estado, com a contagem de cada grupo (tLista).
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.fromLTRB(16, 10, 16, 2),
                  child: Row(
                    children: [
                      for (final g in _WoGroup.values) ...[
                        if (g != _WoGroup.values.first)
                          const SizedBox(width: 8),
                        _FilterChip(
                          label: g.label,
                          count: repo.workOrders
                              .where((o) => g.matches(o.status))
                              .length,
                          active: _group == g,
                          // Trocar o chip também solta o filtro que veio da rota.
                          onTap: () => setState(() {
                            _group = g;
                            _soHoje = false;
                            _soPendentesEnvio = false;
                          }),
                        ),
                      ],
                    ],
                  ),
                ),

                // Busca
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
                  child: TextField(
                    controller: _searchController,
                    onChanged: (v) => setState(() => _query = v),
                    style: TextStyle(
                      fontSize: PsLetra.corpo,
                      color: context.psCores.texto,
                    ),
                    decoration: InputDecoration(
                      labelText: 'Buscar OS, cliente ou endereço',
                      hintStyle: TextStyle(
                        color: context.psCores.textoMudo,
                        fontSize: PsLetra.rotulo,
                      ),
                      prefixIcon: Icon(
                        Icons.search_outlined,
                        size: 19,
                        color: context.psCores.textoMudo,
                      ),
                      suffixIcon: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Badge(
                            isLabelVisible: _priority != null || _tipo != null,
                            label: Text(
                              '${(_priority != null ? 1 : 0) + (_tipo != null ? 1 : 0)}',
                            ),
                            child: IconButton(
                              key: const Key('lista-mais-filtros'),
                              tooltip: 'Filtros',
                              constraints: const BoxConstraints(
                                minWidth: 48,
                                minHeight: 48,
                              ),
                              onPressed: _abreFiltros,
                              icon: const Icon(Icons.tune),
                            ),
                          ),
                          if (_query.isNotEmpty)
                            IconButton(
                              icon: const Icon(Icons.clear, size: 18),
                              color: context.psCores.textoMudo,
                              onPressed: () {
                                _searchController.clear();
                                setState(() => _query = '');
                              },
                            ),
                        ],
                      ),
                      filled: true,
                      fillColor: context.psCores.superficie,
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: BorderSide(
                          color: context.psCores.textoMudo,
                        ),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: BorderSide(
                          color: context.psCores.textoMudo,
                        ),
                      ),
                      contentPadding: const EdgeInsets.symmetric(vertical: 10),
                      isDense: true,
                    ),
                  ),
                ),

                Expanded(
                  // Primeira busca sem nada guardado: esqueleto, nunca o
                  // "Nenhuma OS" antes da resposta.
                  child: repo.isPulling && repo.workOrders.isEmpty
                      ? const SingleChildScrollView(
                          padding: EdgeInsets.fromLTRB(16, 8, 16, 16),
                          child: MobileSkeletonList(
                            semanticsLabel: 'Carregando as suas OS',
                          ),
                        )
                      : filtered.isEmpty
                      ? ListView(
                          children: [
                            if (repo.lastPullError != null &&
                                repo.workOrders.isEmpty)
                              EmptyState(
                                icon: Icons.cloud_off_outlined,
                                title: 'Não foi possível carregar ordens',
                                message: repo.lastPullError!,
                                action: TextButton.icon(
                                  onPressed: () => repo.refresh(),
                                  icon: const Icon(Icons.refresh),
                                  label: const Text('Tentar novamente'),
                                ),
                              )
                            else if (_group == _WoGroup.done &&
                                _query.isEmpty &&
                                _priority == null)
                              // B-SAN3-13 (E1, "Só as abertas") — a OS concluída e sincronizada sai do aparelho; a aba
                              // mostra só as que ainda esperam envio, e diz onde está o histórico.
                              PsEmptyState(
                                icon: Icons.check_circle_outline,
                                title: 'Nenhuma OS concluída no aparelho',
                                message: null,
                                action: TextButton(
                                  onPressed: () => repo.refresh(),
                                  child: const Text('Atualizar'),
                                ),
                              )
                            else
                              PsEmptyState(
                                icon: Icons.build_outlined,
                                title: 'Nenhuma OS encontrada',
                                message: null,
                                action: TextButton(
                                  onPressed: () {
                                    if (_query.isNotEmpty ||
                                        _group != _WoGroup.all ||
                                        _priority != null ||
                                        _tipo != null) {
                                      _searchController.clear();
                                      setState(() {
                                        _query = '';
                                        _group = _WoGroup.all;
                                        _priority = null;
                                        _tipo = null;
                                        _soHoje = false;
                                        _soPendentesEnvio = false;
                                      });
                                    } else {
                                      repo.refresh();
                                    }
                                  },
                                  child: Text(
                                    _query.isNotEmpty ||
                                            _group != _WoGroup.all ||
                                            _priority != null ||
                                            _tipo != null
                                        ? 'Limpar filtros'
                                        : 'Atualizar',
                                  ),
                                ),
                              ),
                            if (others != null)
                              Padding(
                                padding: const EdgeInsets.fromLTRB(
                                  16,
                                  0,
                                  16,
                                  16,
                                ),
                                child: others,
                              ),
                          ],
                        )
                      : ListView.builder(
                          padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
                          itemCount: filtered.length + (others == null ? 0 : 1),
                          itemBuilder: (context, i) {
                            if (i == filtered.length) return others!;
                            final wo = filtered[i];
                            return _OsCard(
                              showType:
                                  filtered
                                      .map((o) => o.serviceType)
                                      .toSet()
                                      .length >
                                  1,
                              key: ValueKey(wo.localId),
                              wo: wo,
                              daVez: wo.localId == daVez?.localId,
                              onTap: () =>
                                  context.push('/work-orders/${wo.localId}'),
                            );
                          },
                        ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  // ── "Outros pátios": a seção ──────────────────────────────────────────────

  /// A seção, ou `null` quando a pessoa não tem outro pátio (nada a mostrar).
  Widget? _buildOthers(BootstrapSession? boot, bool offline) {
    if (_otherTenants(boot).isEmpty) return null;
    final blocks = _others;
    final activeName = boot?.activeTenant.displayName ?? '';
    final loadingFirst = blocks == null && !offline;
    // Todos os outros pátios recusaram a escuta (403): a seção sai.
    if (blocks != null && blocks.isEmpty && !offline) return null;
    final failure = _switchFailure;
    return Column(
      key: const Key('outros-patios'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const MobileSectionLabel(
          'Outros pátios',
          padding: EdgeInsets.only(top: 8, bottom: 8),
        ),
        if (offline) ...[
          const MobileNoticeBanner(
            key: Key('outros-sem-conexao'),
            icon: Icons.wifi_off,
            message: kOtherPatiosOfflineMessage,
            tone: PillTone.warning,
          ),
          const SizedBox(height: 10),
        ],
        if (failure != null) ...[
          Semantics(
            liveRegion: true,
            container: true,
            child: MobileNoticeBanner(
              key: const Key('outros-troca-recusada'),
              icon: Icons.block,
              message:
                  'Não foi possível entrar em ${failure.$1}. ${failure.$2} '
                  'Você continua em $activeName, sem nada perdido.',
              tone: PillTone.danger,
            ),
          ),
          const SizedBox(height: 10),
        ],
        if (_switchingTo != null) ...[
          _OtherPatioSwitching(target: _switchingTo!, current: activeName),
          const SizedBox(height: 10),
        ],
        if (loadingFirst || (_othersLoading && (blocks ?? const []).isEmpty))
          const _OtherPatiosLoading()
        else
          for (final (index, block)
              in (blocks ?? const <OtherPatioBlock>[]).indexed)
            _otherBlock(block, index + 1, activeName),
      ],
    );
  }

  Widget _otherBlock(OtherPatioBlock block, int index, String activeName) {
    final id = block.tenantId;
    final pending = _othersPending[id] ?? 0;
    final enabled = _switchingTo == null;
    void open([WorkOrder? order]) =>
        _openOther(block, order: order, activeName: activeName);
    final count = block.orders.length;
    final summary = switch (block.state) {
      OtherPatioState.failed => 'Chamados indisponíveis agora',
      _ when count == 0 => 'Nenhum chamado aberto',
      _ => count == 1 ? '1 chamado aberto' : '$count chamados abertos',
    };
    return Column(
      key: Key('outros-bloco-$id'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          margin: const EdgeInsets.only(bottom: 10),
          decoration: BoxDecoration(
            color: context.psCores.superficie,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: context.psCores.borda),
          ),
          clipBehavior: Clip.antiAlias,
          child: Semantics(
            button: true,
            label: 'Entrar em ${block.tenantName}',
            excludeSemantics: true,
            child: InkWell(
              key: Key('outros-abrir-$id'),
              onTap: enabled ? open : null,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 56),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
                  child: Row(
                    children: [
                      OrganizationAvatar(
                        name: block.tenantName,
                        index: index,
                        size: 34,
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              block.tenantName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: PsLetra.tituloCartao,
                                fontWeight: FontWeight.w800,
                                color: context.psCores.texto,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              summary,
                              style: TextStyle(
                                fontSize: PsLetra.legenda,
                                color: context.psCores.textoMudo,
                              ),
                            ),
                            if (pending > 0 ||
                                block.state == OtherPatioState.stale) ...[
                              const SizedBox(height: 6),
                              Wrap(
                                spacing: 6,
                                runSpacing: 6,
                                children: [
                                  if (pending > 0)
                                    MobilePill(
                                      key: Key('outros-pendentes-$id'),
                                      label: otherPatiosPendingLabel(pending),
                                      tone: PillTone.warning,
                                    ),
                                  if (block.state == OtherPatioState.stale)
                                    MobilePill(
                                      key: Key('outros-sem-atualizacao-$id'),
                                      label: 'Sem atualização agora',
                                      tone: PillTone.neutral,
                                    ),
                                ],
                              ),
                            ],
                          ],
                        ),
                      ),
                      Icon(
                        Icons.chevron_right,
                        color: context.psCores.textoMudo,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
        if (block.state == OtherPatioState.failed)
          _OtherPatioFailed(
            key: Key('outros-erro-$id'),
            onRetry: enabled ? _loadOthers : null,
          )
        else if (count == 0)
          Padding(
            key: Key('outros-vazio-$id'),
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 12),
            child: Text(
              'Nenhum chamado aberto em ${block.tenantName} para você.',
              style: TextStyle(
                fontSize: PsLetra.corpo,
                color: context.psCores.textoMudo,
              ),
            ),
          )
        else
          for (final wo in block.orders)
            MobileOsCard(
              key: ValueKey('outros-os-$id-${wo.serverId ?? wo.localId}'),
              code: wo.code,
              title: wo.title,
              customerLine: wo.customerName.isEmpty
                  ? block.tenantName
                  : wo.customerName,
              accentColor: _accentForTone(wo.priority.statusTone),
              priorityLabel: wo.priority.label,
              priorityTone: pillToneFromStatus(wo.priority.statusTone),
              statusLabel: wo.status.label,
              statusTone: pillToneFromStatus(wo.status.statusTone),
              address: wo.serviceAddress.isEmpty ? null : wo.serviceAddress,
              time: wo.scheduledAt != null
                  ? _fmtDate(wo.scheduledAt!.toLocal())
                  : null,
              vehicleLabel: wo.serviceType?.label,
              pendingChips: [(block.tenantName, PillTone.purple)],
              onTap: enabled ? () => open(wo) : null,
            ),
      ],
    );
  }

  List<WorkOrder> _applyFilters(List<WorkOrder> orders) {
    return orders.where((o) {
      if (!_group.matches(o.status)) return false;
      if (_soHoje && (!_ehHoje(o) || o.status.isFinal)) return false;
      if (_soPendentesEnvio && o.syncStatus == SyncStatus.synced) return false;
      if (_priority != null && o.priority != _priority) return false;
      if (_tipo != null && o.serviceType != _tipo) return false;
      if (_query.isNotEmpty) {
        final q = _query.toLowerCase();
        if (!o.code.toLowerCase().contains(q) &&
            !o.title.toLowerCase().contains(q) &&
            !o.customerName.toLowerCase().contains(q) &&
            !o.serviceAddress.toLowerCase().contains(q)) {
          return false;
        }
      }
      return true;
    }).toList();
  }

  /// A "OS da vez": a primeira já em andamento; sem nenhuma, a próxima
  /// (agendada/despachada); na falta, a primeira da lista. Determinístico pela
  /// hora marcada. É o destaque neutro do cartão (tLista `.os.ja`).
  WorkOrder? _osDaVez(List<WorkOrder> orders) {
    if (orders.isEmpty) return null;
    int by(WorkOrder a, WorkOrder b) {
      final ta = a.scheduledAt;
      final tb = b.scheduledAt;
      if (ta == null && tb == null) return 0;
      if (ta == null) return 1;
      if (tb == null) return -1;
      return ta.compareTo(tb);
    }

    final ordenada = [...orders]..sort(by);
    for (final o in ordenada) {
      if (_WoGroup.field.matches(o.status)) return o;
    }
    for (final o in ordenada) {
      if (o.status == WorkOrderStatus.scheduled ||
          o.status == WorkOrderStatus.dispatched) {
        return o;
      }
    }
    return ordenada.first;
  }

  /// A folha "Filtros" (tLista `.fol`): prioridade e tipo. Confirma e aplica
  /// pelo "Ver N OS"; "Limpar" zera os dois.
  Future<void> _abreFiltros() async {
    final repo = ref.read(workOrderRepositoryProvider);
    var prio = _priority;
    var tipo = _tipo;
    int visiveis() => repo.workOrders.where((o) {
      if (!_group.matches(o.status)) return false;
      if (prio != null && o.priority != prio) return false;
      if (tipo != null && o.serviceType != tipo) return false;
      return true;
    }).length;

    final aplicou = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: context.psCores.superficie,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(PsMedidas.cantoPainel),
        ),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Filtros',
                  style: TextStyle(
                    fontSize: PsLetra.tituloTela,
                    fontWeight: FontWeight.w800,
                    color: ctx.psCores.texto,
                  ),
                ),
                const SizedBox(height: PsMedidas.espaco8),
                Text(
                  'Prioridade',
                  style: TextStyle(
                    fontSize: PsLetra.rotulo,
                    fontWeight: FontWeight.w700,
                    color: ctx.psCores.textoMudo,
                  ),
                ),
                const SizedBox(height: PsMedidas.espaco8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    _FiltroOpcao(
                      label: 'Todas',
                      ativo: prio == null,
                      onTap: () => setSheet(() => prio = null),
                    ),
                    for (final p in WorkOrderPriority.values)
                      _FiltroOpcao(
                        label: p.label,
                        ativo: prio == p,
                        onTap: () => setSheet(() => prio = p),
                      ),
                  ],
                ),
                const SizedBox(height: PsMedidas.espaco16),
                Text(
                  'Tipo',
                  style: TextStyle(
                    fontSize: PsLetra.rotulo,
                    fontWeight: FontWeight.w700,
                    color: ctx.psCores.textoMudo,
                  ),
                ),
                const SizedBox(height: PsMedidas.espaco8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    _FiltroOpcao(
                      label: 'Todos',
                      ativo: tipo == null,
                      onTap: () => setSheet(() => tipo = null),
                    ),
                    for (final t in WorkOrderServiceType.values)
                      _FiltroOpcao(
                        label: t.label,
                        ativo: tipo == t,
                        onTap: () => setSheet(() => tipo = t),
                      ),
                  ],
                ),
                const SizedBox(height: PsMedidas.espaco20),
                Row(
                  children: [
                    Expanded(
                      child: PsSecondaryButton(
                        key: const Key('lista-filtros-limpar'),
                        label: 'Limpar',
                        onPressed: () => setSheet(() {
                          prio = null;
                          tipo = null;
                        }),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: PsPrimaryButton(
                        key: const Key('lista-filtros-ver'),
                        label: 'Ver ${visiveis()} OS',
                        onPressed: () => Navigator.of(ctx).pop(true),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );

    if (aplicou == true && mounted) {
      setState(() {
        _priority = prio;
        _tipo = tipo;
      });
    }
  }

  Color _accentForTone(String tone) => switch (tone) {
    'danger' => context.psCores.erro,
    'warning' => context.psCores.atencao,
    'success' => context.psCores.sucesso,
    'info' => context.psCores.informacao,
    _ => context.psCores.textoMudo,
  };

  String _fmtDate(DateTime dt) =>
      '${dt.day.toString().padLeft(2, '0')}/'
      '${dt.month.toString().padLeft(2, '0')} '
      '${dt.hour.toString().padLeft(2, '0')}:'
      '${dt.minute.toString().padLeft(2, '0')}';
}

// ---------------------------------------------------------------------------
// Header branco com título bold (os-lista.png)
// ---------------------------------------------------------------------------

class _ListHeader extends StatelessWidget {
  const _ListHeader();

  @override
  Widget build(BuildContext context) {
    return Container(
      color: context.psCores.superficie,
      width: double.infinity,
      padding: EdgeInsets.fromLTRB(
        16,
        MediaQuery.of(context).padding.top + 14,
        16,
        12,
      ),
      child: Text(
        'Ordens de Serviço',
        style: TextStyle(
          fontSize: PsLetra.tituloTela,
          fontWeight: FontWeight.w800,
          color: context.psCores.texto,
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Chip de filtro com destaque neutro do tema.
// ---------------------------------------------------------------------------

class _FilterChip extends StatelessWidget {
  const _FilterChip({
    required this.label,
    required this.active,
    required this.onTap,
    this.count,
  });

  final String label;
  final bool active;
  final VoidCallback onTap;
  final int? count;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(99),
      child: Container(
        constraints: const BoxConstraints(minHeight: PsMedidas.toqueMinimo),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(
          color: active ? c.texto : c.superficie,
          borderRadius: BorderRadius.circular(99),
          border: Border.all(
            color: active ? c.texto : c.textoMudo,
            width: active ? 1.5 : c.larguraBorda,
          ),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              label,
              style: TextStyle(
                fontSize: PsLetra.rotulo,
                fontWeight: active ? FontWeight.w700 : FontWeight.w600,
                color: active ? c.superficie : c.texto,
              ),
            ),
            if (count != null) ...[
              const SizedBox(width: 5),
              Text(
                '$count',
                style: TextStyle(
                  fontSize: PsLetra.legenda,
                  fontWeight: FontWeight.w600,
                  color: active ? c.superficie : c.textoMudo,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _FiltroOpcao extends StatelessWidget {
  const _FiltroOpcao({
    required this.label,
    required this.ativo,
    required this.onTap,
  });

  final String label;
  final bool ativo;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return _FilterChip(label: label, active: ativo, onTap: onTap);
  }
}

/// O cartão da lista (`tLista` `.os`): a hora na coluna da esquerda (amarela
/// quando é a OS da vez) e o miolo com código, situação, título, cliente,
/// endereço e etiquetas. Preserva o que o cartão de hoje mostrava (prioridade,
/// tipo do serviço, pendências de sync).
class _OsCard extends StatelessWidget {
  const _OsCard({
    required this.wo,
    required this.daVez,
    required this.showType,
    required this.onTap,
    super.key,
  });

  final WorkOrder wo;
  final bool daVez;
  final bool showType;
  final VoidCallback onTap;

  String get _hora {
    final at = wo.scheduledAt?.toLocal();
    if (at == null) return '';
    final h = at.hour.toString().padLeft(2, '0');
    final m = at.minute.toString().padLeft(2, '0');
    return '$h:$m';
  }

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final pendentes = switch (wo.syncStatus) {
      SyncStatus.pending => const [('A enviar', PillTone.scheduled)],
      SyncStatus.failed => const [('Falha no envio', PillTone.danger)],
      SyncStatus.conflict => const [('Conflito', PillTone.danger)],
      _ => const <(String, PillTone)>[],
    };
    final hora = _hora;
    return PsCard(
      onTap: onTap,
      semanticsLabel: '${wo.code}, ${wo.title}',
      padding: EdgeInsets.zero,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(PsMedidas.cantoCartao),
        child: IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // A hora, na coluna da esquerda, destacada quando é a vez.
              Container(
                key: daVez ? const Key('lista-os-da-vez') : null,
                width: 62,
                decoration: BoxDecoration(
                  color: daVez ? c.texto : c.superficie2,
                  border: Border(
                    right: BorderSide(color: c.borda, width: c.larguraBorda),
                  ),
                ),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    // Com letra grande a hora encolhe, em vez de partir.
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 3),
                      child: FittedBox(
                        fit: BoxFit.scaleDown,
                        child: Text(
                          hora,
                          softWrap: false,
                          style: TextStyle(
                            fontSize: PsLetra.tituloCartao,
                            fontWeight: FontWeight.w800,
                            color: daVez ? c.superficie : c.texto,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 11, 12, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              wo.code,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: PsLetra.legenda,
                                fontWeight: FontWeight.w700,
                                color: c.textoMudo,
                              ),
                            ),
                          ),
                          MobilePill(
                            label: wo.status.label,
                            tone: pillToneFromStatus(wo.status.statusTone),
                          ),
                        ],
                      ),
                      const SizedBox(height: 3),
                      Text(
                        wo.title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: PsLetra.tituloCartao,
                          height: 1.25,
                          fontWeight: FontWeight.w700,
                          color: c.texto,
                        ),
                      ),
                      const SizedBox(height: 1),
                      Text(
                        wo.customerName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: PsLetra.rotulo,
                          color: c.textoMudo,
                        ),
                      ),
                      if (wo.serviceAddress.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Row(
                          children: [
                            Icon(
                              Icons.place_outlined,
                              size: 14,
                              color: c.textoMudo,
                            ),
                            const SizedBox(width: 5),
                            Expanded(
                              child: Text(
                                wo.serviceAddress,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: PsLetra.rotulo,
                                  color: c.textoMudo,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          if (wo.priority == WorkOrderPriority.high ||
                              wo.priority == WorkOrderPriority.critical)
                            MobilePill(
                              label: wo.priority.label,
                              tone: pillToneFromStatus(wo.priority.statusTone),
                            ),
                          if (showType && wo.serviceType != null)
                            MobilePill(
                              label: wo.serviceType!.label,
                              tone: PillTone.info,
                            ),
                          for (final (label, tone) in pendentes)
                            MobilePill(label: label, tone: tone),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Pull state banners (tokens do protótipo)
// ---------------------------------------------------------------------------

class _PullErrorBanner extends StatelessWidget {
  const _PullErrorBanner({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 10, 16, 0),
      padding: const EdgeInsets.all(11),
      decoration: BoxDecoration(
        color: context.psCores.erroFundo,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.psCores.erro),
      ),
      child: Row(
        children: [
          Icon(
            Icons.cloud_off_outlined,
            size: 18,
            color: context.psCores.textoSobreEstado(context.psCores.erro),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontSize: PsLetra.legenda,
                color: context.psCores.textoSobreEstado(context.psCores.erro),
              ),
            ),
          ),
          TextButton(
            style: TextButton.styleFrom(
              foregroundColor: context.psCores.textoSobreEstado(
                context.psCores.erro,
              ),
            ),
            onPressed: onRetry,
            child: const Text('Tentar novamente'),
          ),
        ],
      ),
    );
  }
}

class _LastUpdatedBanner extends StatelessWidget {
  const _LastUpdatedBanner({required this.at});

  final DateTime at;

  @override
  Widget build(BuildContext context) {
    final h = at.toLocal().hour.toString().padLeft(2, '0');
    final m = at.toLocal().minute.toString().padLeft(2, '0');
    return Container(
      width: double.infinity,
      color: context.psCores.superficie,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 5),
      child: Row(
        children: [
          Icon(Icons.sync_outlined, size: 14, color: context.psCores.sucesso),
          const SizedBox(width: 6),
          Text(
            'Atualizado às $h:$m',
            style: TextStyle(
              fontSize: PsLetra.legenda,
              color: context.psCores.textoMudo,
            ),
          ),
        ],
      ),
    );
  }
}

class _LocalCacheBanner extends StatelessWidget {
  const _LocalCacheBanner();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.fromLTRB(16, 10, 16, 0),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
      decoration: BoxDecoration(
        color: context.psCores.informacaoFundo,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.psCores.informacao),
      ),
      child: Row(
        children: [
          Icon(
            Icons.storage_outlined,
            size: 14,
            color: context.psCores.textoSobreEstado(context.psCores.informacao),
          ),
          SizedBox(width: 6),
          Flexible(
            child: Text(
              'Mostrando dados salvos neste aparelho.',
              style: TextStyle(
                fontSize: PsLetra.legenda,
                color: context.psCores.textoSobreEstado(
                  context.psCores.informacao,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// B-APP-ORG-2 (A2; Emenda 1.8.3.7, Adendo 1) — peças da seção "Outros pátios",
// montadas só com peças do kit (`MobileSkeletonList`, `MobileNoticeBanner`) e
// tokens de `ErpMobileTheme`, sem cor literal
// ---------------------------------------------------------------------------

class _OtherPatiosLoading extends StatelessWidget {
  const _OtherPatiosLoading();

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: EdgeInsets.only(bottom: 8),
          child: Text(
            'Buscando os chamados dos outros pátios…',
            style: TextStyle(
              fontSize: PsLetra.legenda,
              color: context.psCores.textoMudo,
            ),
          ),
        ),
        MobileSkeletonList(
          key: Key('outros-carregando'),
          rows: 2,
          semanticsLabel: 'Carregando os chamados dos outros pátios',
        ),
      ],
    );
  }
}

class _OtherPatioFailed extends StatelessWidget {
  const _OtherPatioFailed({required this.onRetry, super.key});

  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const MobileNoticeBanner(
            icon: Icons.cloud_off_outlined,
            message: 'Não foi possível carregar os chamados deste pátio agora.',
            tone: PillTone.danger,
          ),
          Align(
            alignment: Alignment.centerRight,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: TextButton(
                onPressed: onRetry,
                child: const Text('Tentar novamente'),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _OtherPatioSwitching extends StatelessWidget {
  const _OtherPatioSwitching({required this.target, required this.current});

  final String target;
  final String current;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      container: true,
      child: Column(
        key: const Key('outros-entrando'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Entrando em $target',
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              fontWeight: FontWeight.w800,
              color: context.psCores.texto,
            ),
          ),
          const SizedBox(height: 6),
          MobileNoticeBanner(
            icon: Icons.sync,
            message: current.isEmpty
                ? 'Conferindo o seu acesso.'
                : 'Conferindo o seu acesso. O que é de $current '
                      'continua guardado neste aparelho.',
            tone: PillTone.info,
          ),
          const SizedBox(height: 6),
          const LinearProgressIndicator(minHeight: 3),
        ],
      ),
    );
  }
}
