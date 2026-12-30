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
      // Sem escrita de "editar quantidade" nem de leitura de código no
      // repositório: os botões correspondentes simplesmente não nascem.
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
