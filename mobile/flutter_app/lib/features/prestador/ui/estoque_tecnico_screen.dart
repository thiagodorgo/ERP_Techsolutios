import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/ui/campo_kit.dart';
import '../../campo/ui/prestador_telas.dart';
import '../data/prestador_repository.dart';
import '../domain/prestador_models.dart';

String _quando(DateTime dt) {
  final local = dt.toLocal();
  String dois(int n) => n.toString().padLeft(2, '0');
  return '${dois(local.hour)}:${dois(local.minute)} de '
      '${dois(local.day)}/${dois(local.month)}';
}

String _fmtQty(num value) {
  if (value == value.roundToDouble()) return value.toInt().toString();
  return value.toString().replaceAll('.', ',');
}

/// Estoque do técnico (MB-4e): a tela aprovada `EstoqueTecnicoTela` ligada à
/// escrita de sempre (`addSelection`). A tela antiga `TechnicianStockScreen`
/// ficou sem rota e foi removida.
class EstoqueTecnicoScreen extends ConsumerStatefulWidget {
  const EstoqueTecnicoScreen({required this.workOrderId, super.key});

  final String workOrderId;

  @override
  ConsumerState<EstoqueTecnicoScreen> createState() =>
      _EstoqueTecnicoScreenState();
}

class _EstoqueTecnicoScreenState extends ConsumerState<EstoqueTecnicoScreen> {
  PrestadorRepository? _repo;
  TechnicianStockLoad? _load;
  final Map<String, int> _selection = {};
  String _busca = '';
  bool _confirming = false;

  void _bind(PrestadorRepository repo) {
    if (identical(repo, _repo)) return;
    _repo = repo;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !identical(repo, _repo)) return;
      _ensure(repo);
    });
  }

  Future<void> _ensure(PrestadorRepository repo) async {
    final load = await repo.loadTechnicianStock();
    if (mounted && identical(repo, _repo)) setState(() => _load = load);
  }

  Future<void> _retry() async {
    final repo = _repo;
    if (repo == null) return;
    setState(() => _load = null);
    await _ensure(repo);
  }

  int get _selCount => _selection.values.fold(0, (a, b) => a + b);

  int? _max(String sku, List<TechnicianStockItem> items) {
    final item = items.where((i) => i.sku == sku).firstOrNull;
    return item?.available.floor();
  }

  void _setQty(String sku, int qty, int? max) {
    setState(() {
      final v = qty.clamp(0, max ?? qty);
      if (v <= 0) {
        _selection.remove(sku);
      } else {
        _selection[sku] = v;
      }
    });
  }

  Future<void> _confirm(List<TechnicianStockItem> catalog) async {
    if (_selCount <= 0 || _confirming) return;
    final total = _selCount;
    final avisos = ScaffoldMessenger.of(context);
    setState(() => _confirming = true);
    try {
      await _repo!.addSelection(
        workOrderLocalId: widget.workOrderId,
        selection: Map.of(_selection),
        catalog: catalog,
      );
      if (mounted) {
        context.pop(true);
        avisos.showSnackBar(
          SnackBar(
            content: Text(
              total == 1
                  ? '1 item adicionado ao serviço.'
                  : '$total itens adicionados ao serviço.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _confirming = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final repo = ref.watch(prestadorRepositoryProvider);
    _bind(repo);

    final load = _load;
    if (load == null) {
      return EstoqueTecnicoTela(
        viatura: 'Viatura do técnico',
        pecas: const [],
        situacao: CampoSituacao.carregando,
        onTentarDeNovo: _retry,
      );
    }

    if (load.isForbidden) {
      return EstoqueTecnicoTela(
        viatura: 'Viatura do técnico',
        pecas: const [],
        situacao: CampoSituacao.semAcesso,
        onVoltar: () => context.pop(),
      );
    }

    if (!load.isFresh && !load.hasCached) {
      // Erro de rede/genérico sem lista salva.
      return EstoqueTecnicoTela(
        viatura: 'Viatura do técnico',
        pecas: const [],
        situacao: CampoSituacao.erro,
        onTentarDeNovo: _retry,
      );
    }

    final cache = !load.isFresh;
    final items = load.isFresh ? load.items : load.cached!.items;
    final custody = load.isFresh ? load.custody : null;
    final viatura = custody == null
        ? 'Viatura do técnico'
        : custody.kind == 'base'
        ? 'Base da organização'
        : custody.label;

    final pecas = [
      for (final item in items)
        PecaEstoque(
          nome: item.name,
          saldo: '${_fmtQty(item.available)} ${item.unit}',
          selecionada: _selection[item.sku] ?? 0,
          codigo: item.sku,
          disponivel: item.available,
          unidade: item.unit,
          ultimaUnidade: isLastUnit(item),
        ),
    ];

    return EstoqueTecnicoTela(
      viatura: viatura,
      pecas: pecas,
      busca: _busca,
      situacao: cache ? CampoSituacao.desatualizado : CampoSituacao.normal,
      semCustodia: load.isFresh && custody == null,
      responsavel: custody == null ? null : viatura,
      atualizadoEm: cache ? _quando(load.cached!.fetchedAt) : null,
      onBuscar: (v) => setState(() => _busca = v),
      onAdicionar: (p) {
        final sku = p.codigo;
        if (sku == null) return;
        _setQty(sku, 1, _max(sku, items));
      },
      onMenos: (p) {
        final sku = p.codigo;
        if (sku == null) return;
        _setQty(sku, (_selection[sku] ?? 0) - 1, _max(sku, items));
      },
      onMais: (p) {
        final sku = p.codigo;
        if (sku == null) return;
        _setQty(sku, (_selection[sku] ?? 0) + 1, _max(sku, items));
      },
      onConfirmar: () => _confirm(items),
      onVoltar: () => context.pop(),
      onTentarDeNovo: _retry,
      onAtualizar: _retry,
    );
  }
}
