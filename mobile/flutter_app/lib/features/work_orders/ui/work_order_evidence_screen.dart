import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../core/sync/sync_models.dart';
import '../../../shared/ui/campo_kit.dart';
import '../../campo/ui/evidencia_assinatura_telas.dart';
import '../data/work_order_repository.dart';
import '../domain/work_order_models.dart';

class WorkOrderEvidenceScreen extends ConsumerStatefulWidget {
  const WorkOrderEvidenceScreen({
    required this.workOrderId,
    required this.code,
    super.key,
  });

  final String workOrderId;
  final String code;

  @override
  ConsumerState<WorkOrderEvidenceScreen> createState() =>
      _WorkOrderEvidenceScreenState();
}

class _WorkOrderEvidenceScreenState
    extends ConsumerState<WorkOrderEvidenceScreen> {
  bool _busy = false;
  WorkOrderRepository? _repository;
  Future<List<WorkOrderEvidence>>? _evidence;

  bool get _canAttach {
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    return session != null &&
        const PermissionResolver().has(
          session.permissions,
          'work_orders:update',
        );
  }

  void _reload(WorkOrderRepository repository) => setState(() {
    _evidence = repository.loadEvidence(widget.workOrderId);
  });

  Future<void> _attach(WorkOrderRepository repository) async {
    if (_busy || !_canAttach) return;
    setState(() => _busy = true);
    try {
      final source = await showEvidenceSourcePicker(context);
      if (source == null || !mounted) return;
      final photo = await ref.read(evidencePickerProvider).pickImage(source);
      if (photo == null ||
          !mounted ||
          !_canAttach ||
          !identical(repository, ref.read(workOrderRepositoryProvider))) {
        return;
      }
      await repository.attachEvidence(
        workOrderLocalId: widget.workOrderId,
        fileName: photo.fileName,
        mimeType: photo.mimeType,
        sizeBytes: photo.sizeBytes,
        captureSource: source.name,
        checksum: photo.sha256,
        bytes: photo.bytes,
        draft: true,
      );
      if (mounted) _reload(repository);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Não foi possível guardar a foto.')),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _retry(WorkOrderRepository repository, String id) async {
    if (_busy || !_canAttach) return;
    setState(() => _busy = true);
    try {
      await repository.retryEvidence(widget.workOrderId, id);
      if (mounted &&
          identical(repository, ref.read(workOrderRepositoryProvider))) {
        await ref.read(autoSyncCoordinatorProvider.notifier).triggerManual();
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Não foi possível reenviar a evidência.'),
          ),
        );
      }
    } finally {
      if (mounted) {
        _reload(repository);
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(bootstrapSessionProvider);
    final repository = ref.watch(workOrderRepositoryProvider);
    if (!identical(repository, _repository)) {
      _repository = repository;
      _evidence = repository.loadEvidence(widget.workOrderId);
    }
    ref.listen(autoSyncCoordinatorProvider.select((state) => state.isRunning), (
      previous,
      running,
    ) {
      if (previous == true && !running) _reload(repository);
    });
    final canAttach = _canAttach;
    return FutureBuilder<List<WorkOrderEvidence>>(
      future: _evidence,
      builder: (context, snapshot) => RegistroEvidenciaTela(
        codigoOs: widget.code,
        situacao: snapshot.connectionState == ConnectionState.waiting
            ? CampoSituacao.carregando
            : snapshot.hasError
            ? CampoSituacao.erro
            : CampoSituacao.normal,
        arquivos: [
          if (snapshot.connectionState == ConnectionState.done)
            for (final evidence in snapshot.data ?? const [])
              ArquivoEvidencia(
                id: evidence.localId,
                titulo: evidence.fileName,
                descricao: evidence.caption ?? '',
                envio: switch ((evidence.syncStatus, evidence.uploadStatus)) {
                  (SyncStatus.local, _) => EnvioEvidencia.rascunho,
                  (_, SyncStatus.synced) => EnvioEvidencia.armazenado,
                  (SyncStatus.failed, _) ||
                  (_, SyncStatus.failed) => EnvioEvidencia.falha,
                  (SyncStatus.syncing, _) ||
                  (_, SyncStatus.syncing) => EnvioEvidencia.enviando,
                  (SyncStatus.conflict, _) ||
                  (_, SyncStatus.conflict) => EnvioEvidencia.conflito,
                  _ => EnvioEvidencia.noAparelho,
                },
              ),
        ],
        onVoltar: () => Navigator.of(context).maybePop(),
        onTentarDeNovo: () => _reload(repository),
        onAnexar: canAttach && !_busy ? () => _attach(repository) : null,
        onSalvarDescricao: canAttach
            ? (id, caption) async {
                if (!mounted ||
                    !_canAttach ||
                    !identical(
                      repository,
                      ref.read(workOrderRepositoryProvider),
                    )) {
                  throw StateError('Acesso não permitido.');
                }
                await repository.submitEvidenceDraft(
                  workOrderLocalId: widget.workOrderId,
                  evidenceId: id,
                  caption: caption,
                );
                if (mounted) _reload(repository);
              }
            : null,
        onReenviar: canAttach && !_busy
            ? (item) => _retry(repository, item.id)
            : null,
      ),
    );
  }
}
