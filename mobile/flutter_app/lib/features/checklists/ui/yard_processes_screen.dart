import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../data/checklist_repository.dart';
import '../domain/checklist_models.dart';
import '../domain/yard_process_models.dart';
import 'checklist_navigation.dart';
import 'entry_charge_sheet.dart';
import 'yard_entry_photos_screen.dart';
import 'yard_processes_view.dart';

const yardProcessesAutoRefresh = Duration(minutes: 15);

Timer scheduleYardProcessesAutoRefresh(VoidCallback onTick) =>
    Timer.periodic(yardProcessesAutoRefresh, (_) => onTick());

/// B-LEG-M02-03c — a lista de custódias do pátio, entrada da vistoria sem OS.
/// Contêiner: decide permissão (G6 lê, G7 cria), carrega a lista estreita
/// (`status=ACTIVE_CUSTODY`, Q-03C-STATUS-PROCESSO=A), os estados obrigatórios
/// (§7). A vista (`yard_processes_view.dart`, o layout único) SÓ desenha sobre
/// [props].
///
/// Tela-modelo: `checklist_available_screen.dart`; molde da vista:
/// `detalhe_os_view.dart`. Maquete aprovada:
/// `docs/claude-code-handoff/screen-refs/vistoria-patio-sem-os-3opcoes.reference.html`.
class YardProcessesScreen extends ConsumerStatefulWidget {
  const YardProcessesScreen({super.key});

  @override
  ConsumerState<YardProcessesScreen> createState() =>
      _YardProcessesScreenState();
}

class _YardProcessesScreenState extends ConsumerState<YardProcessesScreen> {
  YardProcessPage? _page;
  Map<YardEntrySituation, int> _totals = const {};
  bool _loading = true;
  bool _failed = false;
  DateTime? _loadedAt;
  String _search = '';
  String? _aberta;
  YardListBlock? _filtro;
  bool _preparing = false;
  String? _prepareError;
  Timer? _refreshTimer;

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
    _refreshTimer = scheduleYardProcessesAutoRefresh(() {
      if (!mounted || _loading || _preparing) return;
      _load();
      _replayEntryCharges();
    });
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    super.dispose();
  }

  bool get _offline => ref.read(networkStatusProvider) == NetworkStatus.offline;

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _prepareError = null;
    });
    final repo = ref.read(checklistRepositoryProvider);
    try {
      final page = await repo.listYardProcesses(
        status: kYardListProcessStatus,
        search: _search.trim().isEmpty ? null : _search.trim(),
        limit: 20,
        offset: 0,
      );
      const totals = <YardEntrySituation, int>{};
      if (!mounted) return;
      setState(() {
        _page = page;
        _totals = totals;
        _loadedAt = DateTime.now();
        _failed = false;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        // Com página na sessão, mantém a última e marca desatualizado (§7);
        // sem nada carregado, o estado de erro honesto.
        _failed = true;
      });
    }
  }

  void _onSearch(String value) {
    setState(() => _search = value);
    // Sem rede (ou com a lista desatualizada) a busca roda só sobre o que já
    // está carregado; com rede, o servidor filtra (E3c-M.4).
    if (!_offline && !_stale) _load();
  }

  bool get _stale => _failed && _page != null;

  void _onToggle(String processId) =>
      setState(() => _aberta = _aberta == processId ? null : processId);

  void _onFilter(YardListBlock block) =>
      setState(() => _filtro = _filtro == block ? null : block);

  Future<void> _replayEntryCharges() async {
    final session = ref
        .read(bootstrapSessionProvider)
        .maybeWhen(data: (value) => value, orElse: () => null);
    if (session == null || _offline) return;
    await ref
        .read(entryChargeSyncReplayServiceProvider)
        .replayTenant(session.activeTenant.tenantId);
  }

  Future<void> _entryCharges(YardProcessItem item) async {
    final session = ref
        .read(bootstrapSessionProvider)
        .maybeWhen(data: (value) => value, orElse: () => null);
    if (session == null || item.processId.trim().isEmpty) return;
    await showEntryChargeSheet(
      context: context,
      repository: ref.read(entryChargeRepositoryProvider),
      replay: () => ref
          .read(entryChargeSyncReplayServiceProvider)
          .replayTenant(session.activeTenant.tenantId),
      tenantId: session.activeTenant.tenantId,
      sessionUserId: session.user.userId,
      processId: item.processId,
      vehicleLabel: item.plateLabel,
      offline: _offline,
      canOverrideAmount: session.permissions.contains('charging:create'),
    );
  }

  /// R-03c-ENFILEIRA — prepara a run ANTES de navegar. A criação
  /// `checklist.yard_run_create` fica persistida na fila; erro bloqueia a
  /// navegação com mensagem PT-BR e permite tentar de novo. Run concluída não
  /// abre formulário: mostra o estado e (se órfã) recupera a criação.
  Future<void> _vistoriar(String processId) async {
    if (_preparing) return;
    setState(() {
      _preparing = true;
      _prepareError = null;
    });
    final repo = ref.read(checklistRepositoryProvider);
    try {
      final run = await repo.prepareYardEntryRun(processId);
      if (!mounted) return;
      setState(() => _preparing = false);
      if (run.status == MobileChecklistRunStatus.completed) {
        final sent = run.serverId != null && run.serverId!.trim().isNotEmpty;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              sent
                  ? 'Esta vistoria já foi concluída e enviada.'
                  : 'Vistoria concluída, aguardando envio. Ela será enviada quando a conexão voltar.',
            ),
          ),
        );
        return;
      }
      context.go(
        checklistRunLocation(
          checklistId: run.checklistId,
          workOrderId: processId,
          kind: MobileChecklistRunKind.yardEntry,
        ),
      );
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _preparing = false;
        _prepareError =
            'Não foi possível preparar a vistoria. Verifique a conexão e tente de novo.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (v) => v, orElse: () => null);
    final canRead = MobileGates.vistoriaPatio.permite(session);
    final canCreate = MobileGates.criarVistoriaPatio.permite(session);
    final canCharge = MobileGates.itensCobrancaEntrada.permite(session);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;

    if (!canRead) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            YardProcessesHeader(onBack: () => context.go('/')),
            const Expanded(
              child: PermissionBlockedState(
                title: 'Acesso não permitido',
                message:
                    'O seu perfil não faz vistoria de pátio. '
                    'Fale com o responsável pelo pátio.',
              ),
            ),
          ],
        ),
      );
    }

    // Estado offline honesto sem nada na sessão: atalho para o que já está no
    // aparelho (E3c-M.4, P-M0203C-LISTA-OFFLINE).
    if (offline && _page == null && !_loading) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            YardProcessesHeader(onBack: () => context.go('/')),
            Expanded(child: OfflineState()),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
              child: OutlinedButton.icon(
                onPressed: () => context.go('/sync'),
                icon: const Icon(Icons.sync_outlined, size: 18),
                label: const Text('Ver vistorias no aparelho'),
              ),
            ),
          ],
        ),
      );
    }

    if (_loading && _page == null) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            YardProcessesHeader(onBack: () => context.go('/')),
            const Expanded(
              child: Padding(
                padding: EdgeInsets.all(16),
                child: MobileSkeletonList(rows: 5),
              ),
            ),
          ],
        ),
      );
    }

    if (_failed && _page == null) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            YardProcessesHeader(onBack: () => context.go('/')),
            Expanded(
              child: ErrorState(
                message:
                    'Não conseguimos buscar as custódias do pátio. '
                    'Verifique a conexão e tente de novo.',
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
              child: TextButton(
                onPressed: _load,
                child: const Text('Tentar de novo'),
              ),
            ),
          ],
        ),
      );
    }

    final page = _page;
    if (page == null) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            YardProcessesHeader(onBack: () => context.go('/')),
            const Expanded(child: MobileSkeletonList(rows: 5)),
          ],
        ),
      );
    }

    final localSearch = offline || _stale;
    var items = page.items;
    if (localSearch && _search.trim().isNotEmpty) {
      final q = _search.trim().toUpperCase();
      items = items
          .where((i) => (i.vehiclePlate ?? '').toUpperCase().contains(q))
          .toList(growable: false);
    }
    final props = YardProcessesViewProps(
      items: items,
      total: page.total,
      now: DateTime.now(),
      canCreate: canCreate,
      canCharge: canCharge,
      totals: _totals,
      pendingCount: page.localPendingProcessCount,
      aberta: _aberta,
      filtro: _filtro,
      search: _search,
      offline: offline,
      stale: _stale,
      localSearch: localSearch,
      preparing: _preparing,
      prepareError: _prepareError,
      loadedAt: _loadedAt,
      onBack: () => context.go('/'),
      onRefresh: _load,
      onSearch: _onSearch,
      onToggle: _onToggle,
      onFilter: _onFilter,
      onVistoriar: _vistoriar,
      onEntryCharges: _entryCharges,
    );

    final Widget view = YardProcessesView(
      props: props,
      onEntryPhotos: canOpenYardEntryPhotos(session)
          ? (processId) => context.go(yardEntryPhotosLocation(processId))
          : null,
    );

    if (page.items.isEmpty && !localSearch) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            YardProcessesHeader(
              onBack: () => context.go('/'),
              onRefresh: _load,
            ),
            Expanded(
              child: EmptyState(
                icon: Icons.check_circle_outline,
                title: 'Nenhum veículo para vistoriar',
                message:
                    'Todas as custódias do pátio já têm vistoria de entrada.',
                action: TextButton(
                  onPressed: _load,
                  child: const Text('Atualizar'),
                ),
              ),
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(onRefresh: _load, child: view);
  }
}

/// Cabeçalho comum à lista e aos estados (maquete `hdr`).
class YardProcessesHeader extends StatelessWidget {
  const YardProcessesHeader({required this.onBack, this.onRefresh, super.key});

  final VoidCallback onBack;
  final VoidCallback? onRefresh;

  @override
  Widget build(BuildContext context) {
    return MobileScreenHeader(
      title: 'Vistoria de pátio',
      subtitle: 'Veículos sob custódia sem OS',
      onBack: onBack,
      trailing: onRefresh == null
          ? null
          : IconButton(
              onPressed: onRefresh,
              tooltip: 'Atualizar',
              icon: Icon(Icons.refresh, color: context.psCores.texto),
            ),
    );
  }
}

/// O campo de busca pela placa (pequeno em A/C, grande em B).
class YardSearchField extends StatefulWidget {
  const YardSearchField({
    required this.value,
    required this.onChanged,
    this.grande = false,
    super.key,
  });

  final String value;
  final ValueChanged<String> onChanged;
  final bool grande;

  @override
  State<YardSearchField> createState() => _YardSearchFieldState();
}

class _YardSearchFieldState extends State<YardSearchField> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.value,
  );

  @override
  void didUpdateWidget(covariant YardSearchField oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.value != _controller.text) {
      _controller.value = TextEditingValue(
        text: widget.value,
        selection: TextSelection.collapsed(offset: widget.value.length),
      );
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final grande = widget.grande;
    return TextField(
      key: Key(grande ? 'yard-busca-grande' : 'yard-busca'),
      controller: _controller,
      onChanged: widget.onChanged,
      textInputAction: TextInputAction.search,
      decoration: InputDecoration(
        hintText: grande ? 'Digite a placa do veículo' : 'Buscar placa',
        prefixIcon: Icon(Icons.search, size: grande ? 20 : 18),
        isDense: true,
        contentPadding: EdgeInsets.symmetric(
          horizontal: 12,
          vertical: grande ? 16 : 12,
        ),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
      ),
    );
  }
}

/// As faixas de estado comum às três vistas: offline, desatualizado, busca
/// local e erro de preparação (§7 + E3c-M.4).
class YardAvisos extends StatelessWidget {
  const YardAvisos({required this.props, super.key});

  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final loadedAt = props.loadedAt;
    final hhmm = loadedAt == null
        ? ''
        : '${loadedAt.hour.toString().padLeft(2, '0')}:${loadedAt.minute.toString().padLeft(2, '0')}';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (props.offline)
          Container(
            margin: const EdgeInsets.only(bottom: 8),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: context.psCores.informacaoFundo,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Row(
              children: [
                Icon(
                  Icons.wifi_off_outlined,
                  size: 16,
                  color: context.psCores.textoSobreEstado(
                    context.psCores.informacao,
                  ),
                ),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Sem conexão. Pode vistoriar normalmente: tudo fica salvo '
                    'no aparelho e é enviado quando o sinal voltar.',
                    style: TextStyle(
                      fontSize: PsLetra.corpo,
                      color: context.psCores.textoSobreEstado(
                        context.psCores.informacao,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        if (props.stale)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: StaleDataBanner(
              message: 'Lista de $hhmm. Não foi possível atualizar.',
              onRefresh: props.offline ? null : props.onRefresh,
            ),
          ),
        if (props.localSearch && props.search.trim().isNotEmpty)
          Padding(
            padding: EdgeInsets.only(bottom: 8),
            child: Text(
              'Busca só no que está carregado neste aparelho.',
              style: TextStyle(
                fontSize: PsLetra.legenda,
                color: context.psCores.textoMudo,
              ),
            ),
          ),
        if (props.prepareError != null)
          Container(
            margin: const EdgeInsets.only(bottom: 8),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: context.psCores.erroFundo,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Row(
              children: [
                Icon(
                  Icons.error_outline,
                  size: 16,
                  color: context.psCores.textoSobreEstado(context.psCores.erro),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    props.prepareError!,
                    style: TextStyle(
                      fontSize: PsLetra.corpo,
                      color: context.psCores.textoSobreEstado(
                        context.psCores.erro,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

/// O título de seção com a contagem (maquete `d-sec` + `sec-n`).
class YardSectionTitle extends StatelessWidget {
  const YardSectionTitle({required this.text, required this.count, super.key});

  final String text;
  final int count;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(0, 12, 0, 8),
      child: Row(
        children: [
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: PsLetra.corpo,
                fontWeight: FontWeight.w800,
                color: context.psCores.textoMudo,
              ),
            ),
          ),
          MobilePill(label: '$count', tone: PillTone.neutral),
        ],
      ),
    );
  }
}
