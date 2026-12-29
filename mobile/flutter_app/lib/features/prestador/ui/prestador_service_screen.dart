import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/sync/sync_models.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../campo/ui/materiais_usados_tela.dart';
import '../data/prestador_repository.dart';
import '../data/service_notes_store.dart';
import '../domain/prestador_models.dart';

enum _Phase { diagnosis, execution }

/// Atendimento do prestador: Diagnóstico → Execução (com materiais do estoque).
class PrestadorServiceScreen extends ConsumerWidget {
  const PrestadorServiceScreen({required this.workOrderId, super.key});

  final String workOrderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final repository = ref.watch(prestadorRepositoryProvider);
    return _PrestadorServiceForm(
      key: ValueKey((repository.serviceNotesOwner, workOrderId)),
      workOrderId: workOrderId,
      repository: repository,
    );
  }
}

class _PrestadorServiceForm extends StatefulWidget {
  const _PrestadorServiceForm({
    required this.workOrderId,
    required this.repository,
    super.key,
  });

  final String workOrderId;
  final PrestadorRepository repository;

  @override
  State<_PrestadorServiceForm> createState() => _PrestadorServiceFormState();
}

class _PrestadorServiceFormState extends State<_PrestadorServiceForm> {
  _Phase _phase = _Phase.diagnosis;
  final _diagCtrl = TextEditingController();
  final _execCtrl = TextEditingController();
  List<WorkOrderMaterial> _materials = [];
  PrestadorRepository? _repo;
  // B-SAN3-15b (P9) — as notas são gravadas no aparelho a cada mudança, uma gravação depois da outra.
  Future<void> _notesTail = Future<void>.value();
  bool _notesTouched = false;
  bool _notesSaveFailed = false;
  bool _retryingNotes = false;

  static const _minDiagnosis = 8;

  /// O repositório muda quando a sessão chega; materiais e notas são relidos do repositório da sessão ativa.
  void _bindRepo(PrestadorRepository repo) {
    if (identical(repo, _repo)) return;
    _repo = repo;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !identical(repo, _repo)) return;
      _reloadMaterials();
      _loadNotes(repo);
    });
  }

  Future<void> _loadNotes(PrestadorRepository repo) async {
    final notes = await repo.loadServiceNotes(widget.workOrderId);
    if (!mounted || !identical(repo, _repo) || notes == null) return;
    if (_notesTouched) return;
    setState(() {
      _diagCtrl.text = notes.diagnosis;
      _execCtrl.text = notes.execution;
    });
  }

  void _onNotesChanged() {
    _notesTouched = true;
    setState(() {});
    _saveNotes();
  }

  Future<void> _saveNotes() {
    final repo = _repo;
    if (repo == null) return Future<void>.value();
    final workOrderId = widget.workOrderId;
    final notes = ServiceNotes(
      diagnosis: _diagCtrl.text,
      execution: _execCtrl.text,
    );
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

  @override
  void dispose() {
    _diagCtrl.dispose();
    _execCtrl.dispose();
    super.dispose();
  }

  Future<void> _reloadMaterials() async {
    final repo = _repo;
    if (repo == null) return;
    final materials = await repo.loadMaterials(widget.workOrderId);
    if (mounted && identical(repo, _repo)) {
      setState(() => _materials = materials);
    }
  }

  bool get _diagReady => _diagCtrl.text.trim().length >= _minDiagnosis;
  bool get _execReady => _execCtrl.text.trim().isNotEmpty;

  Future<void> _openStock() async {
    final added = await context.push<bool>(
      '/work-orders/${widget.workOrderId}/technician-stock',
    );
    if (added == true) await _reloadMaterials();
  }

  @override
  Widget build(BuildContext context) {
    // Mantém o repo observado: quando a sessão chega, materiais e notas são relidos.
    _bindRepo(widget.repository);
    return ErpScaffold(
      title: 'Atendimento',
      body: _phase == _Phase.diagnosis ? _buildDiagnosis() : _buildExecution(),
    );
  }

  Widget _notesSaveWarning() => Padding(
    key: const Key('service-notes-save-failed'),
    padding: const EdgeInsets.only(top: 6),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Não foi possível salvar no aparelho.',
          style: TextStyle(color: Theme.of(context).colorScheme.error),
        ),
        TextButton(
          onPressed: _retryingNotes ? null : _retryNotes,
          child: const Text('Tentar salvar novamente'),
        ),
      ],
    ),
  );

  Widget _buildDiagnosis() {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(
          'Diagnóstico técnico',
          style: Theme.of(context).textTheme.titleMedium,
        ),
        const SizedBox(height: 8),
        TextField(
          key: const Key('diagnosis-text'),
          controller: _diagCtrl,
          maxLines: 5,
          onChanged: (_) => _onNotesChanged(),
          decoration: const InputDecoration(
            border: OutlineInputBorder(),
            hintText: 'Descreva o diagnóstico técnico...',
          ),
        ),
        if (_notesSaveFailed) _notesSaveWarning(),
        const SizedBox(height: 8),
        Text(
          _diagReady
              ? 'Diagnóstico registrado · siga para a execução'
              : 'Descreva o diagnóstico técnico para avançar',
          style: Theme.of(context).textTheme.bodySmall,
        ),
        const SizedBox(height: 16),
        SizedBox(
          width: double.infinity,
          child: FilledButton(
            key: const Key('diagnosis-next'),
            onPressed: _diagReady
                ? () => setState(() => _phase = _Phase.execution)
                : null,
            child: const Text('Avançar para execução'),
          ),
        ),
      ],
    );
  }

  Widget _buildExecution() {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(
          children: [
            IconButton(
              key: const Key('execution-back'),
              icon: const Icon(Icons.arrow_back),
              onPressed: () => setState(() => _phase = _Phase.diagnosis),
            ),
            Expanded(
              child: Text(
                'Execução do serviço',
                style: Theme.of(context).textTheme.titleMedium,
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        TextField(
          key: const Key('execution-text'),
          controller: _execCtrl,
          maxLines: 4,
          onChanged: (_) => _onNotesChanged(),
          decoration: const InputDecoration(
            border: OutlineInputBorder(),
            hintText: 'Descreva o serviço executado...',
          ),
        ),
        if (_notesSaveFailed) _notesSaveWarning(),
        const SizedBox(height: 16),
        Text(
          'Materiais utilizados',
          style: Theme.of(context).textTheme.titleSmall,
        ),
        const SizedBox(height: 8),
        if (_materials.isEmpty)
          const Card(
            child: ListTile(
              leading: Icon(Icons.inventory_2_outlined),
              title: Text('Nenhum material adicionado'),
              subtitle: Text('Adicione peças do estoque do técnico.'),
            ),
          )
        else
          for (final m in _materials)
            MaterialUsadoCartao(
              key: Key('material-${m.sku}'),
              material: MaterialUsado(
                nome: m.name,
                codigo: m.sku,
                quantidade: m.quantity,
                unidade: m.unit,
                envio: switch (m.syncStatus) {
                  SyncStatus.synced => MaterialEnvio.sincronizado,
                  SyncStatus.local => MaterialEnvio.noAparelho,
                  SyncStatus.pending ||
                  SyncStatus.syncing => MaterialEnvio.pendente,
                  SyncStatus.failed => MaterialEnvio.falha,
                  SyncStatus.conflict => MaterialEnvio.conflito,
                },
              ),
              onRemover: (_) async {
                await _repo?.removeMaterial(m.localId);
                await _reloadMaterials();
              },
            ),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          key: const Key('open-technician-stock'),
          onPressed: _openStock,
          icon: const Icon(Icons.add_shopping_cart_outlined),
          label: const Text('Adicionar peças do estoque'),
        ),
        const SizedBox(height: 24),
        SizedBox(
          width: double.infinity,
          child: FilledButton.icon(
            key: const Key('execution-complete'),
            onPressed: _execReady
                ? () {
                    // B-SAN3-15b (P8) — o fim do atendimento leva à conclusão, onde o diagnóstico viaja.
                    context.go('/work-orders/${widget.workOrderId}/conclusion');
                  }
                : null,
            icon: const Icon(Icons.check_circle_outline),
            label: const Text('Concluir atendimento'),
          ),
        ),
      ],
    );
  }
}
