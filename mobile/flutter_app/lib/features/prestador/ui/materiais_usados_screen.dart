import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/network/connectivity_repository.dart';
import '../../../shared/ui/campo_kit.dart';
import '../../campo/ui/materiais_usados_tela.dart';
import '../../work_orders/data/work_order_repository.dart';
import '../../work_orders/domain/work_order_models.dart';
import '../data/prestador_repository.dart';
import '../domain/prestador_models.dart';
import 'prestador_campo.dart';

/// Materiais usados (MB-4d): a tela aprovada `MateriaisUsadosTela` ligada às
/// escritas de sempre (`removeMaterial` e o estoque, que grava via
/// `addSelection`). Substitui a parte de materiais que vivia dentro de
/// PrestadorServiceScreen.
class MateriaisUsadosScreen extends ConsumerStatefulWidget {
  const MateriaisUsadosScreen({required this.workOrderId, super.key});

  final String workOrderId;

  @override
  ConsumerState<MateriaisUsadosScreen> createState() =>
      _MateriaisUsadosScreenState();
}

class _MateriaisUsadosScreenState extends ConsumerState<MateriaisUsadosScreen> {
  PrestadorRepository? _repo;
  WorkOrderRepository? _woRepo;
  WorkOrder? _wo;
  List<WorkOrderMaterial> _materiais = const [];
  bool _carregado = false;

  void _bind(PrestadorRepository repo, WorkOrderRepository woRepo) {
    if (identical(repo, _repo) && identical(woRepo, _woRepo)) return;
    _repo = repo;
    _woRepo = woRepo;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !identical(repo, _repo)) return;
      _load(repo, woRepo);
    });
  }

  Future<void> _load(
    PrestadorRepository repo,
    WorkOrderRepository woRepo,
  ) async {
    await woRepo.load();
    if (!mounted) return;
    final wo = woRepo.findById(widget.workOrderId);
    final materiais = await repo.loadMaterials(widget.workOrderId);
    if (!mounted || !identical(repo, _repo)) return;
    setState(() {
      _wo = wo;
      _materiais = materiais;
      _carregado = true;
    });
  }

  Future<void> _reloadMaterials() async {
    final repo = _repo;
    if (repo == null) return;
    final materiais = await repo.loadMaterials(widget.workOrderId);
    if (mounted && identical(repo, _repo)) {
      setState(() => _materiais = materiais);
    }
  }

  Future<void> _openStock() async {
    final added = await context.push<bool>(
      '/work-orders/${widget.workOrderId}/technician-stock',
    );
    if (added == true) await _reloadMaterials();
  }

  Future<void> _confirmarRemocao(MaterialUsado m, String viatura) async {
    final confirmado = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (sheetCtx) => RemoverMaterialFolha(
        material: m,
        viatura: viatura,
        onRemover: () => Navigator.of(sheetCtx).pop(true),
      ),
    );
    if (confirmado != true || !mounted) return;
    final repo = _repo;
    if (repo == null) return;
    final alvo = _materiais.where((x) => x.sku == m.codigo).firstOrNull;
    if (alvo == null) return;
    await repo.removeMaterial(alvo.localId);
    await _reloadMaterials();
  }

  Future<void> _corrigirQuantidade(MaterialUsado material) async {
    final repo = _repo;
    if (repo == null || !repo.canCorrectMaterialQuantity) return;
    final target = _materiais
        .where((row) => row.sku == material.codigo)
        .firstOrNull;
    if (target == null) return;
    try {
      final values = await showDialog<(int, String)>(
        context: context,
        builder: (_) => _QuantityCorrectionDialog(material: target),
      );
      if (values == null || !mounted || !identical(repo, _repo)) return;
      await repo.correctMaterialQuantity(
        workOrderLocalId: widget.workOrderId,
        materialLocalId: target.localId,
        quantity: values.$1,
        reason: values.$2,
      );
      await _reloadMaterials();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Correção guardada para envio. O saldo será conferido no servidor.',
            ),
          ),
        );
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Não foi possível guardar a correção. Confira os envios e tente novamente.',
            ),
          ),
        );
      }
    }
  }

  void _voltar() {
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/work-orders/${widget.workOrderId}');
    }
  }

  Future<void> _maisAcoes() async {
    final confirmado = await showModalBottomSheet<bool>(
      context: context,
      builder: (sheetCtx) => CampoFolha(
        titulo: 'Mais ações',
        children: [
          CampoBotaoPrincipal(
            rotulo: 'Confirmar consumo',
            onPressed: () => Navigator.of(sheetCtx).pop(true),
          ),
        ],
      ),
    );
    if (confirmado == true && mounted) _voltar();
  }

  void _tentarDeNovo() {
    final repo = _repo;
    final woRepo = _woRepo;
    if (repo != null && woRepo != null) _load(repo, woRepo);
  }

  @override
  Widget build(BuildContext context) {
    final repo = ref.watch(prestadorRepositoryProvider);
    final woRepo = ref.watch(workOrderRepositoryProvider);
    _bind(repo, woRepo);

    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;

    if (!_carregado || _wo == null) {
      return CampoTela(
        situacao: _carregado ? CampoSituacao.erro : CampoSituacao.carregando,
        cabecalho: const CampoCabecalho(titulo: 'Materiais usados'),
        rotuloCarregando: 'Carregando os materiais',
        onTentarDeNovo: _tentarDeNovo,
        onVoltarSemAcesso: _voltar,
        corpo: const [],
      );
    }

    final wo = _wo!;
    final viatura = wo.vehiclePlate ?? 'Viatura do técnico';
    return MateriaisUsadosTela(
      codigoOs: wo.code,
      cliente: wo.customerName,
      viatura: viatura,
      materiais: _materiais.map(materialUsadoOf).toList(),
      situacao: materiaisSituacao(_materiais, offline: offline),
      onEditar: repo.canCorrectMaterialQuantity ? _corrigirQuantidade : null,
      onRemover: (m) => _confirmarRemocao(m, viatura),
      onAdicionar: _openStock,
      maisAcoes: CampoBotaoPrincipal(
        rotulo: 'Mais ações',
        secundario: true,
        onPressed: _maisAcoes,
      ),
      onVerFila: () => context.push('/sync'),
      onVoltar: _voltar,
      onTentarDeNovo: _tentarDeNovo,
      onAtualizar: _tentarDeNovo,
    );
  }
}

class _QuantityCorrectionDialog extends StatefulWidget {
  const _QuantityCorrectionDialog({required this.material});
  final WorkOrderMaterial material;
  @override
  State<_QuantityCorrectionDialog> createState() =>
      _QuantityCorrectionDialogState();
}

class _QuantityCorrectionDialogState extends State<_QuantityCorrectionDialog> {
  late final _quantity = TextEditingController(
    text: widget.material.quantity.toString(),
  );
  final _reason = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _quantity.dispose();
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Corrigir quantidade'),
    content: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(widget.material.name),
          const SizedBox(height: 12),
          TextField(
            controller: _quantity,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: 'Quantidade correta'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _reason,
            maxLength: 500,
            decoration: InputDecoration(
              labelText: 'Motivo da correção',
              errorText: _error,
            ),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.of(context).pop(),
        child: const Text('Cancelar'),
      ),
      FilledButton(
        onPressed: () {
          final value = int.tryParse(_quantity.text.trim());
          if (value == null || value <= 0 || _reason.text.trim().isEmpty) {
            setState(() => _error = 'Informe a quantidade e o motivo.');
            return;
          }
          Navigator.of(context).pop((value, _reason.text.trim()));
        },
        child: const Text('Guardar correção'),
      ),
    ],
  );
}
