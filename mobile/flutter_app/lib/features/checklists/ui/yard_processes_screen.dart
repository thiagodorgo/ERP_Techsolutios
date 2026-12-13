import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/appearance/app_appearance.dart';
import '../../../core/appearance/app_appearance_providers.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../shared/theme/erp_mobile_theme.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../data/checklist_repository.dart';
import '../domain/checklist_models.dart';
import '../domain/yard_process_models.dart';
import 'aparencias/yard_processes_view_a.dart';
import 'aparencias/yard_processes_view_b.dart';
import 'aparencias/yard_processes_view_c.dart';
import 'checklist_navigation.dart';

/// B-LEG-M02-03c — a lista de custódias do pátio, entrada da vistoria sem OS.
/// Contêiner: decide permissão (G6 lê, G7 cria), carrega a lista estreita
/// (`status=ACTIVE_CUSTODY`, Q-03C-STATUS-PROCESSO=A), os estados obrigatórios
/// (§7) e a aparência escolhida. As três vistas SÓ desenham sobre [props].
///
/// Tela-modelo: `checklist_available_screen.dart`; molde das vistas:
/// `aparencias/detalhe_os_view_a.dart`. Maquete aprovada:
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

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  AppAppearance get _appearance =>
      ref
          .read(screenAppearanceProvider(kVistoriaPatioAppearanceKey))
          .asData
          ?.value ??
      AppAppearance.a;

  bool get _offline => ref.read(networkStatusProvider) == NetworkStatus.offline;

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _prepareError = null;
    });
    final repo = ref.read(checklistRepositoryProvider);
    final appearance = _appearance;
    try {
      final page = await repo.listYardProcesses(
        status: kYardListProcessStatus,
        search: _search.trim().isEmpty ? null : _search.trim(),
        limit: 20,
        offset: 0,
      );
      var totals = const <YardEntrySituation, int>{};
      if (appearance == AppAppearance.c) {
        totals = {
          for (final bloco in const [
            YardEntrySituation.aVistoriar,
            YardEntrySituation.emAndamento,
            YardEntrySituation.concluida,
          ])
            bloco: (await repo.listYardProcesses(
              status: kYardListProcessStatus,
              entryInspectionStatuses: entryInspectionFilterFor(bloco),
              limit: 1,
              offset: 0,
            )).total,
        };
      }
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
    final appearance =
        ref
            .watch(screenAppearanceProvider(kVistoriaPatioAppearanceKey))
            .asData
            ?.value ??
        AppAppearance.a;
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
    if (appearance == AppAppearance.c && _filtro != null) {
      items = items
          .where((i) => yardItemInBlock(i, _filtro!))
          .toList(growable: false);
    }

    final props = YardProcessesViewProps(
      items: items,
      total: page.total,
      now: DateTime.now(),
      canCreate: canCreate,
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
    );

    Widget view;
    switch (appearance) {
      case AppAppearance.a:
        view = YardProcessesViewA(props: props);
      case AppAppearance.b:
        view = YardProcessesViewB(props: props);
      case AppAppearance.c:
        view = YardProcessesViewC(props: props);
    }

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

/// Cabeçalho comum às três aparências e aos estados (maquete `hdr`).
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
              icon: const Icon(Icons.refresh, color: ErpMobileTheme.ink),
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
              color: ErpMobileTheme.info.withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(10),
            ),
            child: const Row(
              children: [
                Icon(
                  Icons.wifi_off_outlined,
                  size: 16,
                  color: ErpMobileTheme.info,
                ),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Sem conexão. Pode vistoriar normalmente: tudo fica salvo '
                    'no aparelho e é enviado quando o sinal voltar.',
                    style: TextStyle(fontSize: 13, color: ErpMobileTheme.ink),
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
          const Padding(
            padding: EdgeInsets.only(bottom: 8),
            child: Text(
              'Busca só no que está carregado neste aparelho.',
              style: TextStyle(fontSize: 12, color: ErpMobileTheme.inkMuted),
            ),
          ),
        if (props.prepareError != null)
          Container(
            margin: const EdgeInsets.only(bottom: 8),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: ErpMobileTheme.danger.withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Row(
              children: [
                const Icon(
                  Icons.error_outline,
                  size: 16,
                  color: ErpMobileTheme.danger,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    props.prepareError!,
                    style: const TextStyle(
                      fontSize: 13,
                      color: ErpMobileTheme.dangerInk,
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
              style: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w800,
                color: ErpMobileTheme.inkMuted,
              ),
            ),
          ),
          MobilePill(label: '$count', tone: PillTone.neutral),
        ],
      ),
    );
  }
}
