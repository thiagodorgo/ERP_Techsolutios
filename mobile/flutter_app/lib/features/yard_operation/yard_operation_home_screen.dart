import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/api_error.dart';
import '../../core/network/connectivity_repository.dart';
import '../../shared/theme/ps_cores.dart';
import '../../shared/ui/ps_componentes.dart';
import '../../shared/ui/session_list_refresh.dart';
import '../checklists/domain/yard_process_models.dart';
import 'yard_operation_access.dart';
import 'yard_operation_backend.dart';
import 'yard_arrival_photos_screen.dart';
import 'yard_fleet_screen.dart';
import 'yard_pending_count.dart';

/// Mesma operação no app e na página de campo. O backend nativo mantém a fila;
/// o backend da web só informa sucesso depois da confirmação do servidor.
class YardOperationHomeScreen extends ConsumerStatefulWidget {
  const YardOperationHomeScreen({
    super.key,
    this.onChooseOperation,
    this.onLogout,
    this.onOpenSync,
  });
  final VoidCallback? onChooseOperation;
  final VoidCallback? onLogout;
  final VoidCallback? onOpenSync;

  @override
  ConsumerState<YardOperationHomeScreen> createState() =>
      _YardOperationHomeScreenState();
}

class _YardOperationHomeScreenState
    extends ConsumerState<YardOperationHomeScreen> {
  final _search = TextEditingController();
  YardOperationBackend? _backend;
  Future<YardOperationPage>? _page;
  String? _busy;
  bool _confirming = false;
  String? _error;
  int _offset = 0;
  String _term = '';
  late final SessionListRefresh _refresh;

  bool get _online => ref.read(networkStatusProvider) == NetworkStatus.online;
  bool get _allowed => ref.read(yardOperationAccessProvider).enabled;

  @override
  void initState() {
    super.initState();
    _refresh = SessionListRefresh(_refreshList)..setOnline(_online);
  }

  @override
  void dispose() {
    _refresh.dispose();
    _search.dispose();
    super.dispose();
  }

  void _reload({bool reset = false}) {
    if (reset) {
      _offset = 0;
      _term = _search.text.trim().toUpperCase();
    }
    setState(() {
      _error = null;
      _page = _backend!.list(online: _online, search: _term, offset: _offset);
      _page!.ignore();
    });
  }

  /// Atualização sozinha: a lista em uso só sai quando a nova chega. Sem
  /// resposta, continua a que estava; com o acesso retirado, some.
  Future<void> _refreshList() async {
    final before = _page;
    if (!_allowed || _busy != null || before == null) return;
    Future<YardOperationPage> next;
    try {
      next = SynchronousFuture(
        await _backend!.list(online: _online, search: _term, offset: _offset),
      );
    } catch (error) {
      final status = error is DioException ? error.response?.statusCode : null;
      if (error is! ApiUnauthorizedError && status != 401 && status != 403) {
        return;
      }
      next = Future.error(error)..ignore();
    }
    if (!mounted || !identical(before, _page)) return;
    setState(() {
      _page = next;
    });
  }

  Future<void> _logout() async {
    final pending = widget.onOpenSync == null || _backend!.onlineOnly
        ? 0
        : ref.read(pendingCountForActiveSessionProvider).value ?? 0;
    final leave = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Sair da conta?'),
        content: pending == 0 ? null : Text('Envios pendentes: $pending'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Sair'),
          ),
        ],
      ),
    );
    if (leave == true && mounted) widget.onLogout?.call();
  }

  Future<void> _inspect(YardProcessItem item) async {
    if (!_allowed || _busy != null) return;
    setState(() {
      _busy = item.processId;
      _error = null;
    });
    try {
      final screen = await _backend!.inspection(item.processId);
      if (!mounted || !_allowed) return;
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => Consumer(
            builder: (_, ref, _) =>
                ref.watch(yardOperationAccessProvider).enabled
                ? screen
                : const Scaffold(
                    body: Center(
                      child: Text('Sem acesso à operação do pátio.'),
                    ),
                  ),
          ),
        ),
      );
      if (mounted && _allowed) _reload();
    } catch (_) {
      if (mounted) {
        setState(
          () =>
              _error = 'Vistoria indisponível · conecte-se e tente novamente.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _reception(YardProcessItem item) async {
    if (!_allowed || !_online || _busy != null) return;
    setState(() {
      _busy = item.processId;
      _error = null;
    });
    try {
      final state = await _backend!.reception(item.processId);
      if (!mounted || !_allowed) return;
      setState(() => _confirming = true);
      final confirm = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('Recepção · ${item.plateLabel}'),
          content: SizedBox(
            width: 560,
            child: Text(
              state.confirmed
                  ? 'Veículo recebido'
                  : state.canReceive
                  ? 'Confirma a recepção deste veículo no pátio?'
                  : 'Recepção bloqueada · confira a vistoria e os documentos na ficha.',
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Voltar'),
            ),
            if (state.canReceive && !state.confirmed)
              FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('Confirmar recepção'),
              ),
          ],
        ),
      );
      if (mounted) setState(() => _confirming = false);
      if (confirm != true || !_allowed || !_online) return;
      await _backend!.receive(item.processId);
      if (!mounted || !_allowed) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Recepção confirmada')));
      _reload();
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'Recepção não confirmada · atualize a ficha antes de tentar novamente.',
        );
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = null;
          _confirming = false;
        });
      }
    }
  }

  Future<void> _compare(YardProcessItem item) async {
    if (!_allowed || _busy != null) return;
    setState(() {
      _busy = item.processId;
      _error = null;
    });
    try {
      List<YardCollectionValue>? values;
      var missing = 'Sem vistoria de coleta';
      try {
        values = await _backend!.compare(item.processId);
      } on YardArrivalMissing {
        missing = 'Sem vistoria de chegada';
      }
      if (!mounted || !_allowed) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Coleta e chegada'),
          content: SizedBox(
            width: 640,
            child: values == null
                ? Text(missing)
                : SingleChildScrollView(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        for (final value in values)
                          ListTile(
                            title: Text(value.label),
                            subtitle: Text(
                              'Coleta: ${value.collection}\nChegada: ${value.arrival}',
                            ),
                            leading: Icon(
                              value.collection == value.arrival
                                  ? Icons.check_circle_outline
                                  : Icons.compare_arrows,
                            ),
                          ),
                      ],
                    ),
                  ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Fechar'),
            ),
          ],
        ),
      );
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = _online
              ? 'Comparação indisponível. Tente de novo.'
              : 'Comparação precisa de internet.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  /// O que a pessoa pode fazer com a vistoria: começar ou continuar, só ver a
  /// que já existe, ou nada (sem botão).
  String? _rotuloVistoria(YardOperationBackend backend, YardProcessItem item) {
    if (backend.canCreateInspection) return 'Vistoria de chegada';
    final existe = item.situation != YardEntrySituation.aVistoriar;
    return backend.canReadInspection && existe ? 'Ver vistoria' : null;
  }

  Future<void> _openActions(YardProcessItem item) async {
    if (!_allowed || _busy != null) return;
    if (_error != null) setState(() => _error = null);
    final action = await showDialog<String>(
      context: context,
      builder: (ctx) => Consumer(
        builder: (_, ref, _) {
          final backend = ref.watch(yardOperationBackendProvider);
          final enabled = ref.watch(yardOperationAccessProvider).enabled;
          final online =
              ref.watch(networkStatusProvider) == NetworkStatus.online;
          return AlertDialog(
            title: Text(
              enabled ? item.plateLabel : 'Sem acesso à operação do pátio.',
            ),
            content: !enabled
                ? null
                : SizedBox(
                    width: 560,
                    child: SingleChildScrollView(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (backend.supportsArrivalPhotos)
                            OutlinedButton(
                              onPressed: () => Navigator.pop(ctx, 'photos'),
                              child: const Text('Fotos da chegada'),
                            ),
                          if (_rotuloVistoria(backend, item) case final rotulo?)
                            OutlinedButton(
                              onPressed: () => Navigator.pop(ctx, 'inspection'),
                              child: Text(rotulo),
                            ),
                          if (backend.canCompare)
                            OutlinedButton(
                              onPressed: () => Navigator.pop(ctx, 'compare'),
                              child: const Text('Comparar coleta'),
                            ),
                          if (backend.canReceive &&
                              online &&
                              item.status == 'RECEPTION')
                            OutlinedButton(
                              onPressed: () => Navigator.pop(ctx, 'reception'),
                              child: const Text('Conferir recepção'),
                            ),
                        ],
                      ),
                    ),
                  ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Fechar'),
              ),
            ],
          );
        },
      ),
    );
    if (!mounted || !_allowed) return;
    final backend = ref.read(yardOperationBackendProvider);
    switch (action) {
      case 'photos':
        if (!backend.supportsArrivalPhotos) return;
        await Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => YardArrivalPhotosScreen(
              processId: item.processId,
              backend: backend,
            ),
          ),
        );
        await _refreshList();
      case 'inspection':
        if (_rotuloVistoria(backend, item) != null) await _inspect(item);
      case 'compare':
        if (backend.canCompare) await _compare(item);
      case 'reception':
        if (backend.canReceive && _online && item.status == 'RECEPTION') {
          await _reception(item);
        }
    }
  }

  @override
  Widget build(BuildContext context) {
    final access = ref.watch(yardOperationAccessProvider);
    final network = ref.watch(networkStatusProvider);
    final online = network == NetworkStatus.online;
    ref.listen(
      networkStatusProvider,
      (_, status) => _refresh.setOnline(status == NetworkStatus.online),
    );
    ref.listen(yardSentSignalProvider, (_, _) => unawaited(_refreshList()));
    if (!access.enabled) {
      return const Scaffold(
        body: Center(child: Text('Sem acesso à operação do pátio.')),
      );
    }
    final backend = ref.watch(yardOperationBackendProvider);
    if (!identical(_backend, backend)) {
      _backend = backend;
      _offset = 0;
      _term = '';
      _page = backend.list(online: online);
      _page!.ignore();
    }
    return Scaffold(
      appBar: AppBar(
        // Ao lado de Envios e do menu, o título usa até duas linhas.
        toolbarHeight: 64,
        titleSpacing: 0,
        title: MediaQuery.withClampedTextScaling(
          maxScaleFactor: 1.2,
          child: const Text(
            'Operação do pátio',
            maxLines: 2,
            softWrap: true,
            style: TextStyle(height: 1.15),
          ),
        ),
        actions: [
          if (widget.onOpenSync != null && !backend.onlineOnly)
            TextButton(
              onPressed: widget.onOpenSync,
              child: Text(
                ref
                    .watch(pendingCountForActiveSessionProvider)
                    .when(
                      data: (count) => 'Envios ($count)',
                      loading: () => 'Envios',
                      error: (_, _) => 'Envios',
                    ),
              ),
            ),
          if (widget.onChooseOperation != null || widget.onLogout != null)
            Semantics(
              label: 'Mais opções',
              child: PopupMenuButton<String>(
                tooltip: '',
                onSelected: (value) {
                  if (value == 'operation') widget.onChooseOperation?.call();
                  if (value == 'logout') _logout();
                },
                itemBuilder: (_) => [
                  if (widget.onChooseOperation != null)
                    const PopupMenuItem(
                      value: 'operation',
                      child: Text('Trocar operação'),
                    ),
                  if (widget.onLogout != null)
                    const PopupMenuItem(value: 'logout', child: Text('Sair')),
                ],
              ),
            ),
        ],
      ),
      drawer: Drawer(
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: [
                const Text('Buscar veículo'),
                const SizedBox(height: 16),
                TextField(
                  controller: _search,
                  decoration: const InputDecoration(
                    labelText: 'Placa',
                    prefixIcon: Icon(Icons.search),
                  ),
                  textCapitalization: TextCapitalization.characters,
                  onSubmitted: (_) {
                    _reload(reset: true);
                    Navigator.pop(context);
                  },
                ),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: () {
                    _reload(reset: true);
                    Navigator.pop(context);
                  },
                  style: FilledButton.styleFrom(
                    minimumSize: const Size.fromHeight(48),
                  ),
                  child: const Text('Buscar'),
                ),
              ],
            ),
          ),
        ),
      ),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (!online)
              Padding(
                padding: const EdgeInsets.all(16),
                child: Text(
                  backend.onlineOnly
                      ? 'Sem internet · nada é salvo aqui'
                      : 'Sem internet · o que fizer fica no aparelho',
                ),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.all(16),
                child: Text(
                  _error!,
                  style: TextStyle(color: context.psCores.erro),
                ),
              ),
            if (_busy != null && !_confirming) const LinearProgressIndicator(),
            if (_term.isNotEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Row(
                  children: [
                    Expanded(child: Text('Placa: $_term')),
                    TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: const Size(48, 48),
                      ),
                      onPressed: () {
                        _search.clear();
                        _reload(reset: true);
                      },
                      child: const Text('Limpar'),
                    ),
                  ],
                ),
              ),
            if (backend.canViewFleet)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                child: PsSecondaryButton(
                  label: 'Frota do pátio',
                  icon: Icons.local_shipping_outlined,
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => const YardFleetScreen(),
                    ),
                  ),
                ),
              ),
            Expanded(
              child: backend.onlineOnly && !online
                  ? const Center(
                      child: Text(
                        'Conecte-se à internet para consultar a operação.',
                      ),
                    )
                  : FutureBuilder<YardOperationPage>(
                      future: _page,
                      builder: (context, snapshot) {
                        if (snapshot.connectionState != ConnectionState.done) {
                          return const Center(
                            child: CircularProgressIndicator(),
                          );
                        }
                        if (snapshot.hasError) {
                          return Center(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Text(
                                  'Não foi possível carregar os veículos.',
                                ),
                                TextButton(
                                  onPressed: () => _reload(),
                                  child: const Text('Tentar novamente'),
                                ),
                              ],
                            ),
                          );
                        }
                        final page = snapshot.requireData;
                        return Column(
                          children: [
                            if (page.cached)
                              const Padding(
                                padding: EdgeInsets.all(8),
                                child: Text('Lista guardada · pode ter mudado'),
                              ),
                            Expanded(
                              child: RefreshIndicator(
                                onRefresh: () async {
                                  if (_busy != null) return;
                                  _reload();
                                  try {
                                    await _page;
                                  } catch (_) {
                                    // O FutureBuilder apresenta o erro e o botão de nova tentativa.
                                  }
                                },
                                child: ListView.builder(
                                  physics:
                                      const AlwaysScrollableScrollPhysics(),
                                  padding: const EdgeInsets.all(16),
                                  itemCount: page.items.isEmpty
                                      ? 1
                                      : page.items.length,
                                  itemBuilder: (context, index) {
                                    if (page.items.isEmpty) {
                                      return const Center(
                                        child: Text(
                                          'Nenhum veículo encontrado.',
                                        ),
                                      );
                                    }
                                    final item = page.items[index];
                                    final waitingInspection =
                                        item.situation !=
                                        YardEntrySituation.concluida;
                                    return Card(
                                      child: InkWell(
                                        onTap: _busy == null
                                            ? () => _openActions(item)
                                            : null,
                                        child: Padding(
                                          padding: const EdgeInsets.all(16),
                                          child: Column(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                item.plateLabel,
                                                style: Theme.of(
                                                  context,
                                                ).textTheme.titleLarge,
                                              ),
                                              Text(
                                                '${item.yardLabel} · ${item.situationLabel}',
                                              ),
                                              if (item.status == 'RECEPTION' &&
                                                  item.entryInspectionStatus !=
                                                      null &&
                                                  waitingInspection)
                                                const Text('Falta vistoria'),
                                              if (item.status == 'RECEPTION' &&
                                                  (waitingInspection
                                                      ? _rotuloVistoria(
                                                              backend,
                                                              item,
                                                            ) !=
                                                            null
                                                      : backend.canReceive &&
                                                            online)) ...[
                                                const SizedBox(height: 12),
                                                FilledButton(
                                                  onPressed: _busy == null
                                                      ? () => waitingInspection
                                                            ? _inspect(item)
                                                            : _reception(item)
                                                      : null,
                                                  style: FilledButton.styleFrom(
                                                    minimumSize: const Size(
                                                      48,
                                                      48,
                                                    ),
                                                  ),
                                                  child: Text(
                                                    waitingInspection
                                                        ? _rotuloVistoria(
                                                            backend,
                                                            item,
                                                          )!
                                                        : 'Conferir recepção',
                                                  ),
                                                ),
                                              ],
                                            ],
                                          ),
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ),
                            ),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                              children: [
                                if (_offset > 0)
                                  TextButton(
                                    onPressed: () {
                                      _offset -= 20;
                                      _reload();
                                    },
                                    child: const Text('Anterior'),
                                  ),
                                if (page.hasMore)
                                  TextButton(
                                    onPressed: () {
                                      _offset += 20;
                                      _reload();
                                    },
                                    child: const Text('Próxima'),
                                  ),
                              ],
                            ),
                          ],
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
