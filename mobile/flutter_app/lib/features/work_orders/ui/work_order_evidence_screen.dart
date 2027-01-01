import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/evidence/evidence_document_picker.dart';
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
  static const _refreshMinutes = 15;
  Future<({List<WorkOrderEvidence> items, DateTime readAt})>? _evidence;
  Timer? _refreshTimer;
  StreamSubscription<void>? _queueChanges;

  @override
  void initState() {
    super.initState();
    _refreshTimer = Timer.periodic(const Duration(minutes: 1), (timer) {
      final repository = ref.read(workOrderRepositoryProvider);
      if (timer.tick % _refreshMinutes == 0) {
        _reload(repository);
      } else {
        setState(() {});
      }
    });
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    unawaited(_queueChanges?.cancel());
    super.dispose();
  }

  Future<({List<WorkOrderEvidence> items, DateTime readAt})> _readEvidence(
    WorkOrderRepository repository,
  ) async => (
    items: await repository.loadEvidence(widget.workOrderId),
    readAt: DateTime.now(),
  );

  bool get _canAttach {
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    return session != null &&
        const PermissionResolver().has(
          session.permissions,
          'work_orders:update',
        );
  }

  bool _canEditDescription(WorkOrderRepository repository) =>
      mounted &&
      _canAttach &&
      identical(repository, ref.read(workOrderRepositoryProvider));

  void _reload(WorkOrderRepository repository) {
    if (!mounted ||
        !identical(repository, ref.read(workOrderRepositoryProvider))) {
      return;
    }
    final evidence = _readEvidence(repository);
    setState(() {
      _evidence = evidence;
    });
  }

  Future<void> _attach(WorkOrderRepository repository) async {
    if (_busy || !_canAttach) return;
    setState(() => _busy = true);
    try {
      final photo = await pickWorkOrderEvidence(
        context,
        images: ref.read(evidencePickerProvider),
        documents: ref.read(evidenceDocumentPickerProvider),
      );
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
        captureSource: photo.mimeType == 'application/pdf'
            ? 'document'
            : photo.captureSource.name,
        checksum: photo.sha256,
        bytes: photo.bytes,
        draft: true,
      );
      if (mounted) _reload(repository);
    } on EvidenceTooLargeException {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Use foto JPG, PNG ou PDF de até 10 MB'),
          ),
        );
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Não foi possível guardar o arquivo.')),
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
            content: Text(
              'Não foi possível reenviar. O arquivo continua no aparelho.',
            ),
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
    final bootstrap = ref.watch(bootstrapSessionProvider);
    final permissions = bootstrap.asData?.value.permissions;
    final canRead =
        permissions != null &&
        const PermissionResolver().has(permissions, 'work_orders:read');
    if (!canRead) {
      return RegistroEvidenciaTela(
        codigoOs: widget.code,
        arquivos: const [],
        situacao: bootstrap.isLoading
            ? CampoSituacao.carregando
            : bootstrap.hasError
            ? CampoSituacao.erro
            : CampoSituacao.semAcesso,
        onVoltar: () => Navigator.of(context).maybePop(),
        onTentarDeNovo: () => ref.invalidate(bootstrapSessionProvider),
      );
    }
    final repository = ref.watch(workOrderRepositoryProvider);
    if (!identical(repository, _repository)) {
      _repository = repository;
      _evidence = _readEvidence(repository);
      unawaited(_queueChanges?.cancel());
      _queueChanges = repository.queueChanges.listen(
        (_) => _reload(repository),
      );
    }
    ref.listen(autoSyncCoordinatorProvider.select((state) => state.isRunning), (
      previous,
      running,
    ) {
      if (previous == true && !running) _reload(repository);
    });
    final canAttach = _canAttach;
    return FutureBuilder(
      key: ObjectKey(repository),
      future: _evidence,
      builder: (context, snapshot) => RegistroEvidenciaTela(
        codigoOs: widget.code,
        situacao:
            snapshot.connectionState == ConnectionState.waiting &&
                !snapshot.hasData
            ? CampoSituacao.carregando
            : snapshot.hasError
            ? CampoSituacao.erro
            : CampoSituacao.normal,
        minutosDesdeAtualizacao: switch (snapshot.data) {
          final data? =>
            DateTime.now()
                .difference(data.readAt)
                .inMinutes
                .clamp(0, _refreshMinutes),
          null => null,
        },
        arquivos: [
          if (!snapshot.hasError)
            for (final evidence in snapshot.data?.items ?? const [])
              ArquivoEvidencia(
                id: evidence.localId,
                titulo: evidence.fileName,
                documento: evidence.mimeType == 'application/pdf',
                descricao: evidence.caption ?? '',
                envio: switch ((evidence.syncStatus, evidence.uploadStatus)) {
                  (SyncStatus.local, _) => EnvioEvidencia.rascunho,
                  (_, SyncStatus.synced) => EnvioEvidencia.armazenado,
                  (SyncStatus.syncing, _) ||
                  (_, SyncStatus.syncing) => EnvioEvidencia.enviando,
                  (SyncStatus.failed, _) ||
                  (_, SyncStatus.failed) => EnvioEvidencia.falha,
                  (SyncStatus.conflict, _) ||
                  (_, SyncStatus.conflict) => EnvioEvidencia.conflito,
                  _ => EnvioEvidencia.noAparelho,
                },
              ),
        ],
        onVoltar: () => Navigator.of(context).maybePop(),
        onTentarDeNovo: () => _reload(repository),
        onAnexar: canAttach && !_busy ? () => _attach(repository) : null,
        onCarregarDescricao: canAttach
            ? (id) async {
                if (!_canEditDescription(repository)) {
                  throw StateError('Acesso não permitido.');
                }
                final draft = repository.evidenceDescriptionDraft(
                  widget.workOrderId,
                  id,
                );
                return (await draft?.load())?['description'];
              }
            : null,
        onEditarDescricao: canAttach
            ? (id, text) async {
                if (!_canEditDescription(repository)) {
                  throw StateError('Acesso não permitido.');
                }
                await repository
                    .evidenceDescriptionDraft(widget.workOrderId, id)
                    ?.save({'description': text});
              }
            : null,
        onSalvarDescricao: canAttach
            ? (id, caption) async {
                if (!_canEditDescription(repository)) {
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
