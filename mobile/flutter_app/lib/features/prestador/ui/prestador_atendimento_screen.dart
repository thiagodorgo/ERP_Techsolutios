import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/network/connectivity_repository.dart';
import '../../../shared/ui/campo_kit.dart';
import '../../campo/ui/prestador_telas.dart';
import '../../work_orders/data/work_order_repository.dart';
import '../../work_orders/domain/work_order_models.dart';
import '../data/prestador_repository.dart';
import '../data/service_notes_store.dart';
import '../domain/prestador_models.dart';
import 'prestador_campo.dart';

enum _Fase { diagnostico, execucao, resumo }

/// Atendimento do prestador (MB-4e): o fluxo aprovado diagnóstico → execução →
/// resumo, ligado às escritas de sempre (notas em cada mudança, materiais via
/// estoque, conclusão pela tela de conclusão). A tela antiga
/// PrestadorServiceScreen ficou sem rota e foi removida.
class PrestadorAtendimentoScreen extends ConsumerStatefulWidget {
  const PrestadorAtendimentoScreen({required this.workOrderId, super.key});

  final String workOrderId;

  @override
  ConsumerState<PrestadorAtendimentoScreen> createState() =>
      _PrestadorAtendimentoScreenState();
}

class _PrestadorAtendimentoScreenState
    extends ConsumerState<PrestadorAtendimentoScreen> {
  PrestadorRepository? _repo;
  WorkOrderRepository? _woRepo;
  WorkOrder? _wo;
  List<WorkOrderMaterial> _materiais = const [];
  _Fase _fase = _Fase.diagnostico;
  String _diagnostico = '';
  String _execucao = '';
  AssinaturaCliente? _assinatura;
  bool _carregado = false;
  bool _notesSaveFailed = false;
  bool _retryingNotes = false;
  // B-SAN3-15b (P9) — as notas são gravadas no aparelho a cada mudança, uma gravação depois da outra.
  Future<void> _notesTail = Future<void>.value();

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
    final notes = await repo.loadServiceNotes(widget.workOrderId);
    final materiais = await repo.loadMaterials(widget.workOrderId);
    if (!mounted || !identical(repo, _repo)) return;
    setState(() {
      _wo = wo;
      if (notes != null) {
        _diagnostico = notes.diagnosis;
        _execucao = notes.execution;
      }
      _materiais = materiais;
      _carregado = true;
    });
  }

  Future<void> _saveNotes() {
    final repo = _repo;
    if (repo == null) return Future<void>.value();
    final workOrderId = widget.workOrderId;
    final notes = ServiceNotes(diagnosis: _diagnostico, execution: _execucao);
    _notesTail = _notesTail
        .then((_) => repo.saveServiceNotes(workOrderId, notes))
        .then(
          (_) {
            if (mounted && _notesSaveFailed) {
              setState(() => _notesSaveFailed = false);
            }
          },
          onError: (Object _) {
            if (mounted) setState(() => _notesSaveFailed = true);
          },
        );
    return _notesTail;
  }

  Future<void> _retryNotes() async {
    setState(() => _retryingNotes = true);
    await _saveNotes();
    if (mounted) setState(() => _retryingNotes = false);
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

  Future<void> _openMateriais() async {
    await context.push('/work-orders/${widget.workOrderId}/materiais');
    await _reloadMaterials();
  }

  Future<void> _removerMaterial(MaterialPrestador m) async {
    final repo = _repo;
    if (repo == null) return;
    final alvo = _materiais.where((x) => x.sku == m.codigo).firstOrNull;
    if (alvo == null) return;
    await repo.removeMaterial(alvo.localId);
    await _reloadMaterials();
  }

  Future<void> _pedirAssinatura() async {
    final result = await showModalBottomSheet<AssinaturaCliente>(
      context: context,
      isScrollControlled: true,
      builder: (sheetCtx) => AssinaturaClienteFolha(
        nomeInicial: _assinatura?.nome ?? '',
        onSalvar: (a) => Navigator.of(sheetCtx).pop(a),
      ),
    );
    if (result != null && mounted) setState(() => _assinatura = result);
  }

  void _voltar() => context.go('/work-orders/${widget.workOrderId}');

  void _verFila() => context.push('/sync');

  CampoFaixa? _aviso() {
    if (!_notesSaveFailed) return null;
    return CampoFaixa(
      tom: CampoTom.erro,
      icone: Icons.error_outline,
      texto: 'Não foi possível salvar no aparelho.',
      acao: 'Tentar salvar novamente',
      onAcao: _retryingNotes ? null : _retryNotes,
    );
  }

  CampoSituacao _situacao(_Fase fase) {
    if (!_carregado) return CampoSituacao.carregando;
    if (_wo == null) return CampoSituacao.erro;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    if (offline) return CampoSituacao.offline;
    if (fase == _Fase.diagnostico) return CampoSituacao.normal;
    return materiaisSituacao(_materiais, offline: offline);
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

    final wo = _wo;
    if (wo == null) {
      final situacao = _carregado
          ? CampoSituacao.erro
          : CampoSituacao.carregando;
      return _telaVazia(situacao);
    }

    return switch (_fase) {
      _Fase.diagnostico => PrestadorDiagnosticoTela(
        codigoOs: wo.code,
        cliente: wo.customerName,
        equipamento: equipamentoDoPrestador(wo),
        defeito: defeitoDoPrestador(wo),
        diagnostico: _diagnostico,
        fotos: const [],
        situacao: _situacao(_Fase.diagnostico),
        aviso: _aviso(),
        onMudou: (t) {
          _diagnostico = t;
          _saveNotes();
        },
        onAvancar: (t) async {
          _diagnostico = t;
          await _saveNotes();
          if (mounted) setState(() => _fase = _Fase.execucao);
        },
        onVerFila: _verFila,
        onVoltar: _voltar,
        onTentarDeNovo: _tentarDeNovo,
        onAtualizar: _tentarDeNovo,
      ),
      _Fase.execucao => PrestadorExecucaoTela(
        codigoOs: wo.code,
        cliente: wo.customerName,
        servico: _execucao,
        fotos: const [],
        materiais: _materiais.map(materialPrestadorOf).toList(),
        situacao: _situacao(_Fase.execucao),
        situacaoMateriais: materiaisSituacao(_materiais, offline: false),
        aviso: _aviso(),
        onMudou: (t) {
          _execucao = t;
          _saveNotes();
        },
        onAvancar: (t) async {
          _execucao = t;
          await _saveNotes();
          if (mounted) setState(() => _fase = _Fase.resumo);
        },
        onAdicionarMaterial: _openStock,
        onTirarMaterial: _removerMaterial,
        onVerMateriais: _openMateriais,
        onVerFila: _verFila,
        onVoltar: () => setState(() => _fase = _Fase.diagnostico),
        onTentarDeNovo: _tentarDeNovo,
        onAtualizar: _tentarDeNovo,
      ),
      _Fase.resumo => PrestadorResumoTela(
        codigoOs: wo.code,
        cliente: wo.customerName,
        equipamento: equipamentoDoPrestador(wo).nome,
        avaliacao: _diagnostico,
        servico: _execucao,
        materiais: _materiais.map(materialPrestadorOf).toList(),
        assinatura: _assinatura,
        situacao: _situacao(_Fase.resumo),
        onAdicionarAssinatura: _pedirAssinatura,
        onConcluir: () =>
            context.go('/work-orders/${widget.workOrderId}/conclusion'),
        onVerFila: _verFila,
        onVoltar: _voltar,
        onTentarDeNovo: _tentarDeNovo,
        onAtualizar: _tentarDeNovo,
      ),
    };
  }

  Widget _telaVazia(CampoSituacao situacao) => CampoTela(
    situacao: situacao,
    cabecalho: const CampoCabecalho(titulo: 'Atendimento'),
    rotuloCarregando: 'Carregando o atendimento',
    onTentarDeNovo: _tentarDeNovo,
    onVoltarSemAcesso: _voltar,
    corpo: const [],
  );
}
