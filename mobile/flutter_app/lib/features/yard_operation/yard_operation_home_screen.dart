import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/connectivity_repository.dart';
import '../../shared/theme/ps_cores.dart';
import '../../shared/ui/ps_componentes.dart';
import '../checklists/domain/yard_process_models.dart';
import 'yard_operation_access.dart';
import 'yard_operation_backend.dart';
import 'yard_arrival_photos_screen.dart';
import 'yard_fleet_screen.dart';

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

  bool get _online => ref.read(networkStatusProvider) == NetworkStatus.online;
  bool get _allowed => ref.read(yardOperationAccessProvider).enabled;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _reload({bool reset = false}) {
    if (reset) _offset = 0;
    setState(() {
      _page = _backend!.list(
        online: _online,
        search: _search.text,
        offset: _offset,
      );
      _page!.ignore();
    });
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
          () => _error =
              'Não foi possível abrir a vistoria. Conecte-se para baixar o modelo ou tente novamente.',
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
                  ? 'O veículo já foi recebido.'
                  : state.canReceive
                  ? 'Confirma a recepção deste veículo no pátio?'
                  : 'A recepção ainda não foi liberada. Confira a vistoria de chegada e os documentos na ficha do veículo.',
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
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Recepção confirmada pelo servidor.')),
      );
      _reload();
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'Não foi possível confirmar a recepção. Atualize a ficha para conferir a situação antes de tentar novamente.',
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
      final values = await _backend!.compare(item.processId);
      if (!mounted || !_allowed) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Coleta e chegada'),
          content: SizedBox(
            width: 640,
            child: values == null
                ? const Text(
                    'Não há vistoria de coleta disponível para comparação.',
                  )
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
          () => _error =
              'Não foi possível carregar a coleta para comparação. Tente novamente com internet.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final access = ref.watch(yardOperationAccessProvider);
    final network = ref.watch(networkStatusProvider);
    final online = network == NetworkStatus.online;
    if (!access.enabled) {
      return const Scaffold(
        body: Center(child: Text('Sem acesso à operação do pátio.')),
      );
    }
    final backend = ref.watch(yardOperationBackendProvider);
    if (!identical(_backend, backend)) {
      _backend = backend;
      _offset = 0;
      _page = backend.list(online: online);
      _page!.ignore();
    }
    return Scaffold(
      appBar: AppBar(
        title: const Text('Operação do pátio'),
        actions: [
          if (widget.onOpenSync != null && !backend.onlineOnly)
            IconButton(
              tooltip: 'Envios do aparelho',
              onPressed: widget.onOpenSync,
              icon: const Icon(Icons.cloud_upload_outlined),
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
            ),
          if (widget.onChooseOperation != null)
            IconButton(
              tooltip: 'Trocar operação',
              onPressed: widget.onChooseOperation,
              icon: const Icon(Icons.swap_horiz),
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
            ),
          IconButton(
            tooltip: 'Atualizar',
            onPressed: _busy == null ? () => _reload() : null,
            icon: const Icon(Icons.refresh),
            constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
          ),
          if (widget.onLogout != null)
            IconButton(
              tooltip: 'Sair',
              onPressed: widget.onLogout,
              icon: const Icon(Icons.logout),
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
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
              MaterialBanner(
                content: Text(
                  backend.onlineOnly
                      ? 'Sem internet. Na página web, nada será salvo. Conecte-se para continuar.'
                      : 'Sem internet. Vistorias já baixadas continuam disponíveis; respostas, fotos e assinatura aguardam envio.',
                ),
                actions: const [SizedBox.shrink()],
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
                                child: Text(
                                  'Lista guardada neste aparelho. A situação pode ter mudado.',
                                ),
                              ),
                            Expanded(
                              child: page.items.isEmpty
                                  ? const Center(
                                      child: Text('Nenhum veículo encontrado.'),
                                    )
                                  : ListView.builder(
                                      padding: const EdgeInsets.all(16),
                                      itemCount: page.items.length,
                                      itemBuilder: (context, index) {
                                        final item = page.items[index];
                                        return Card(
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
                                                const SizedBox(height: 12),
                                                Wrap(
                                                  spacing: 8,
                                                  runSpacing: 8,
                                                  children: [
                                                    if (backend
                                                        .supportsArrivalPhotos)
                                                      OutlinedButton.icon(
                                                        onPressed: _busy == null
                                                            ? () => Navigator.of(context).push(
                                                                MaterialPageRoute<
                                                                  void
                                                                >(
                                                                  builder: (_) =>
                                                                      YardArrivalPhotosScreen(
                                                                        processId:
                                                                            item.processId,
                                                                        backend:
                                                                            backend,
                                                                      ),
                                                                ),
                                                              )
                                                            : null,
                                                        style:
                                                            OutlinedButton.styleFrom(
                                                              minimumSize:
                                                                  const Size(
                                                                    48,
                                                                    48,
                                                                  ),
                                                            ),
                                                        icon: const Icon(
                                                          Icons
                                                              .photo_library_outlined,
                                                        ),
                                                        label: const Text(
                                                          'Fotos da chegada',
                                                        ),
                                                      ),
                                                    if (backend
                                                            .canCreateInspection ||
                                                        (backend.canReadInspection &&
                                                            item.situation !=
                                                                YardEntrySituation
                                                                    .aVistoriar))
                                                      FilledButton.icon(
                                                        onPressed: _busy == null
                                                            ? () =>
                                                                  _inspect(item)
                                                            : null,
                                                        style:
                                                            FilledButton.styleFrom(
                                                              minimumSize:
                                                                  const Size(
                                                                    48,
                                                                    48,
                                                                  ),
                                                            ),
                                                        icon: const Icon(
                                                          Icons
                                                              .fact_check_outlined,
                                                        ),
                                                        label: Text(
                                                          backend.canCreateInspection
                                                              ? 'Vistoria de chegada'
                                                              : 'Ver vistoria',
                                                        ),
                                                      ),
                                                    if (backend.canCompare)
                                                      OutlinedButton(
                                                        onPressed: _busy == null
                                                            ? () =>
                                                                  _compare(item)
                                                            : null,
                                                        style:
                                                            OutlinedButton.styleFrom(
                                                              minimumSize:
                                                                  const Size(
                                                                    48,
                                                                    48,
                                                                  ),
                                                            ),
                                                        child: const Text(
                                                          'Comparar coleta',
                                                        ),
                                                      ),
                                                    if (backend.canReceive &&
                                                        online &&
                                                        item.status ==
                                                            'RECEPTION')
                                                      OutlinedButton(
                                                        onPressed: _busy == null
                                                            ? () => _reception(
                                                                item,
                                                              )
                                                            : null,
                                                        style:
                                                            OutlinedButton.styleFrom(
                                                              minimumSize:
                                                                  const Size(
                                                                    48,
                                                                    48,
                                                                  ),
                                                            ),
                                                        child: const Text(
                                                          'Conferir recepção',
                                                        ),
                                                      ),
                                                  ],
                                                ),
                                              ],
                                            ),
                                          ),
                                        );
                                      },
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
