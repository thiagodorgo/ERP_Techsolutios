import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/connectivity_repository.dart';
import '../../shared/theme/ps_cores.dart';
import '../../shared/theme/ps_letra.dart';
import '../../shared/theme/ps_medidas.dart';
import '../../shared/ui/erp_components.dart';
import '../../shared/ui/mobile_kit.dart';
import '../../shared/ui/ps_componentes.dart';
import '../authority/ui/authority_map_style.dart';
import 'yard_fleet.dart';
import 'yard_fleet_map.dart';
import 'yard_operation_access.dart';
import 'yard_operation_backend.dart';

/// Os veículos da frota do pátio, só para consulta.
class YardFleetScreen extends ConsumerStatefulWidget {
  const YardFleetScreen({super.key});

  @override
  ConsumerState<YardFleetScreen> createState() => _YardFleetScreenState();
}

class _YardFleetScreenState extends ConsumerState<YardFleetScreen> {
  final _search = TextEditingController();
  Timer? _timer;
  YardOperationBackend? _backend;
  YardFleet? _fleet;
  YardFleetFailure? _failure;
  YardFleetStatus? _status;
  String? _open;
  String _query = '';
  bool _mapFailed = false;
  // Só a leitura mais nova fala; a atrasada é descartada.
  int _reading = 0;

  bool get _online => ref.read(networkStatusProvider) == NetworkStatus.online;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(minutes: 15), (_) {
      if (_online) unawaited(_load());
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final reading = ++_reading;
    YardFleet? fleet;
    YardFleetFailure? failure;
    try {
      fleet = await _backend!.fleet();
    } on YardFleetFailure catch (error) {
      failure = error;
    } catch (_) {
      failure = YardFleetFailure.failed;
    }
    if (!mounted || reading != _reading) return;
    setState(() {
      _failure = failure;
      if (fleet != null) _fleet = fleet;
      if (failure == YardFleetFailure.denied) _fleet = null;
    });
  }

  void _reload() {
    setState(() {
      _mapFailed = false;
      if (_fleet == null) _failure = null;
    });
    unawaited(_load());
  }

  void _applySearch() {
    setState(() {
      _query = _search.text.trim();
      _open = null;
    });
    Navigator.pop(context);
  }

  static (PillTone, IconData) _look(YardFleetStatus status) => switch (status) {
    YardFleetStatus.inOperation => (
      PillTone.info,
      Icons.local_shipping_outlined,
    ),
    YardFleetStatus.available => (PillTone.done, Icons.check_circle_outline),
    YardFleetStatus.unavailable => (PillTone.warning, Icons.build_outlined),
    YardFleetStatus.unknown => (PillTone.neutral, Icons.help_outline),
  };

  static Color _color(YardFleetStatus status, PsCores c) => switch (status) {
    YardFleetStatus.inOperation => c.informacao,
    YardFleetStatus.available => c.sucesso,
    YardFleetStatus.unavailable => c.atencao,
    YardFleetStatus.unknown => c.textoMudo,
  };

  static String _two(int n) => n.toString().padLeft(2, '0');
  static String _hour(DateTime at) {
    final l = at.toLocal();
    return '${_two(l.hour)}:${_two(l.minute)}';
  }

  static String _dayHour(DateTime at) {
    final l = at.toLocal();
    return '${_two(l.day)}/${_two(l.month)} · ${_hour(at)}';
  }

  @override
  Widget build(BuildContext context) {
    final backend = ref.watch(yardOperationBackendProvider);
    final allowed =
        ref.watch(yardOperationAccessProvider).enabled && backend.canViewFleet;
    final online = ref.watch(networkStatusProvider) == NetworkStatus.online;
    ref.listen(networkStatusProvider, (before, now) {
      if (now == NetworkStatus.online && before != now) _reload();
    });
    if (!identical(_backend, backend)) {
      _backend = backend;
      _fleet = null;
      _failure = null;
      _reading++;
      if (allowed) unawaited(_load());
    }
    return Scaffold(
      appBar: AppBar(
        title: const Text('Frota do pátio'),
        actions: [
          if (allowed) ...[
            Builder(
              builder: (context) => IconButton(
                tooltip: 'Buscar veículo',
                onPressed: () => Scaffold.of(context).openEndDrawer(),
                icon: const Icon(Icons.search),
                constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
              ),
            ),
            IconButton(
              tooltip: 'Atualizar',
              onPressed: online ? _reload : null,
              icon: const Icon(Icons.refresh),
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
            ),
          ],
        ],
      ),
      endDrawer: allowed ? _searchDrawer() : null,
      body: SafeArea(
        child: allowed ? _body(context, online: online) : _denied(),
      ),
    );
  }

  Widget _searchDrawer() => Drawer(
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
                labelText: 'Placa ou modelo',
                prefixIcon: Icon(Icons.search),
              ),
              textCapitalization: TextCapitalization.characters,
              onSubmitted: (_) => _applySearch(),
            ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: _applySearch,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              child: const Text('Buscar'),
            ),
          ],
        ),
      ),
    ),
  );

  static Widget _denied() => const Center(
    child: SingleChildScrollView(
      child: PsEmptyState(
        icon: Icons.lock_outline,
        title: 'Sem acesso à frota',
        message: null,
      ),
    ),
  );

  Widget _body(BuildContext context, {required bool online}) {
    final fleet = _fleet;
    if (fleet == null) {
      if (_failure == YardFleetFailure.denied) return _denied();
      if (!online || _failure == YardFleetFailure.offline) {
        return Center(
          child: SingleChildScrollView(
            child: PsEmptyState(
              icon: Icons.cloud_off_outlined,
              title: 'Sem internet',
              message: null,
              action: PsSecondaryButton(
                label: 'Tentar de novo',
                icon: Icons.refresh,
                onPressed: online ? _reload : null,
              ),
            ),
          ),
        );
      }
      if (_failure != null) {
        return Center(
          child: SingleChildScrollView(
            child: PsEmptyState(
              icon: Icons.error_outline,
              title: 'Não foi possível carregar',
              message: null,
              action: PsSecondaryButton(
                label: 'Tentar de novo',
                icon: Icons.refresh,
                onPressed: _reload,
              ),
            ),
          ),
        );
      }
      return const Padding(
        padding: EdgeInsets.all(PsMedidas.margemTela),
        child: MobileSkeletonList(rows: 6),
      );
    }
    final shown = [
      for (final vehicle in fleet.vehicles)
        if ((_status == null || vehicle.status == _status) &&
            vehicle.matches(_query))
          vehicle,
    ];
    final header = _header(context, fleet, shown, online: online);
    return ListView.builder(
      padding: const EdgeInsets.all(PsMedidas.margemTela),
      itemCount: shown.length + 1,
      itemBuilder: (context, index) =>
          index == 0 ? header : _row(context, shown[index - 1]),
    );
  }

  Widget _header(
    BuildContext context,
    YardFleet fleet,
    List<YardFleetVehicle> shown, {
    required bool online,
  }) {
    final c = context.psCores;
    final muted = TextStyle(fontSize: PsLetra.rotulo, color: c.textoMudo);
    final located = [
      for (final vehicle in shown)
        if (vehicle.position != null) vehicle,
    ];
    final map = located.isEmpty ? null : ref.watch(yardFleetMapBuilderProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (!online || _failure != null) ...[
          StaleDataBanner(
            message:
                '${online ? '' : 'Sem internet · '}Dados das ${_hour(fleet.generatedAt)}',
            onRefresh: online ? _reload : null,
          ),
          const SizedBox(height: PsMedidas.espaco12),
        ],
        if (fleet.vehicles.isNotEmpty)
          Row(
            spacing: PsMedidas.espaco8,
            children: [
              for (final status in YardFleetStatus.values)
                if (status != YardFleetStatus.unknown)
                  Expanded(
                    child: MobileStatTile(
                      value:
                          '${fleet.vehicles.where((v) => v.status == status).length}',
                      label: status.plural,
                      color: _color(status, c),
                      icon: _look(status).$2,
                      selected: _status == status,
                      onTap: () => setState(() {
                        _status = _status == status ? null : status;
                        _open = null;
                      }),
                    ),
                  ),
            ],
          ),
        if (_query.isNotEmpty) ...[
          const SizedBox(height: PsMedidas.espaco8),
          Align(
            alignment: Alignment.centerLeft,
            child: InputChip(
              label: Text(_query),
              deleteButtonTooltipMessage: 'Limpar busca',
              onDeleted: () => setState(() {
                _query = '';
                _search.clear();
                _open = null;
              }),
            ),
          ),
        ],
        const SizedBox(height: PsMedidas.espaco12),
        if (map != null) ...[
          if (_mapFailed)
            Text('Mapa indisponível', style: muted)
          else ...[
            ClipRRect(
              borderRadius: BorderRadius.circular(PsMedidas.cantoCartao),
              child: SizedBox(
                height: 220,
                child: map(
                  YardFleetMapSpec(
                    vehicles: located,
                    theme: c.altoContraste
                        ? AuthorityMapTheme.highContrast
                        : Theme.of(context).brightness == Brightness.dark
                        ? AuthorityMapTheme.dark
                        : AuthorityMapTheme.light,
                    colorOf: (vehicle) => vehicle.position?.stale ?? false
                        ? c.textoMudo
                        : _color(vehicle.status, c),
                    onSelect: (vehicle) => setState(() {
                      _query = _search.text = vehicle.plate;
                      _open = vehicle.id;
                    }),
                    onFailed: () {
                      if (mounted) setState(() => _mapFailed = true);
                    },
                  ),
                ),
              ),
            ),
            const SizedBox(height: PsMedidas.espaco4),
            Text(
              kAuthorityMapAttribution,
              style: muted.copyWith(fontSize: PsLetra.legenda),
            ),
          ],
          const SizedBox(height: PsMedidas.espaco8),
        ],
        if (shown.isEmpty)
          PsEmptyState(
            icon: Icons.local_shipping_outlined,
            title: fleet.vehicles.isEmpty
                ? 'Nenhum veículo na frota'
                : 'Nenhum veículo encontrado',
            message: null,
          ),
        if (fleet.truncated)
          Text(
            'Mostrando os primeiros ${fleet.vehicles.length} veículos',
            style: muted,
          ),
      ],
    );
  }

  Widget _row(BuildContext context, YardFleetVehicle vehicle) {
    final open = _open == vehicle.id;
    return MobileExpandableRow(
      key: ValueKey('fleet-${vehicle.id}'),
      title: vehicle.plate,
      meta: vehicle.model.isEmpty ? null : ' · ${vehicle.model}',
      trailing: MobilePill(
        label: vehicle.status.label,
        tone: _look(vehicle.status).$1,
      ),
      expanded: open,
      onToggle: () => setState(() => _open = open ? null : vehicle.id),
      detail: _detail(context, vehicle),
    );
  }

  Widget _detail(BuildContext context, YardFleetVehicle vehicle) {
    final c = context.psCores;
    final position = vehicle.position;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final (label, value) in [
            ('Modelo', vehicle.model),
            ('Pátio', vehicle.yardName),
            if (position != null)
              ('Última posição', _dayHour(position.recordedAt)),
          ])
            if (value.isNotEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      label,
                      style: TextStyle(
                        fontSize: PsLetra.rotulo,
                        color: c.textoMudo,
                      ),
                    ),
                    Text(
                      value,
                      style: TextStyle(
                        fontSize: PsLetra.corpo,
                        fontWeight: FontWeight.w700,
                        color: c.texto,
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
