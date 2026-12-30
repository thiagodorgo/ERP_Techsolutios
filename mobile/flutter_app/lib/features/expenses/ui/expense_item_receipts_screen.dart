import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/evidence/evidence_blob_store.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/local_form_draft.dart';
import '../../../core/network/api_error.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../campo/ui/revisar_leitura_recibo_tela.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../data/expense_repository.dart';
import '../domain/expense_models.dart';

class ExpenseItemReceiptsScreen extends ConsumerStatefulWidget {
  const ExpenseItemReceiptsScreen({
    required this.reportId,
    required this.itemId,
    super.key,
  });

  final String reportId;
  final String itemId;

  @override
  ConsumerState<ExpenseItemReceiptsScreen> createState() =>
      _ExpenseItemReceiptsScreenState();
}

class _ExpenseItemReceiptsScreenState
    extends ConsumerState<ExpenseItemReceiptsScreen> {
  bool _adding = false;
  bool _openingReview = false;
  LocalExpenseRepository? _loadedRepository;
  Future<void>? _load;

  Future<void> _loadOnce(LocalExpenseRepository repository) {
    if (!identical(repository, _loadedRepository)) {
      _loadedRepository = repository;
      _load = repository.load();
    }
    return _load!;
  }

  bool _podeEditarComprovante(
    ExpenseReport? report,
    BootstrapSession? session,
  ) =>
      report != null &&
      session != null &&
      report.tenantId == session.activeTenant.tenantId &&
      report.employeeId == session.user.userId &&
      _editavel(report.status) &&
      const PermissionResolver().has(
        session.permissions,
        'expense_receipt:attach',
      );

  bool _editavel(ExpenseReportStatus status) => switch (status) {
    ExpenseReportStatus.draft ||
    ExpenseReportStatus.syncPending ||
    ExpenseReportStatus.readyToSubmit ||
    ExpenseReportStatus.returned => true,
    _ => false,
  };

  bool _podeEditarNesteItem(
    LocalExpenseRepository repository,
    String reportId,
    String itemId,
  ) {
    if (!mounted ||
        widget.reportId != reportId ||
        widget.itemId != itemId ||
        !identical(ref.read(expenseRepositoryProvider), repository)) {
      return false;
    }
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    final report = repository.findReport(reportId);
    return _podeEditarComprovante(report, session) &&
        report!.items.any((item) => item.localId == itemId);
  }

  bool _reviewStillAllowed(
    LocalExpenseRepository repository,
    String reportId,
    String itemId,
    String receiptId,
  ) =>
      _podeEditarNesteItem(repository, reportId, itemId) &&
      repository
          .receiptsForItem(reportId, itemId)
          .any((r) => r.localId == receiptId);

  Future<void> _openReview(
    LocalExpenseRepository repository,
    Receipt receipt,
  ) async {
    final reportId = widget.reportId;
    final itemId = widget.itemId;
    if (_openingReview ||
        !_reviewStillAllowed(repository, reportId, itemId, receipt.localId)) {
      return;
    }
    _openingReview = true;
    try {
      ImageProvider? photo;
      final reference = receipt.localReference;
      if (reference != null && receipt.mimeType.startsWith('image/')) {
        try {
          final bytes = await ref
              .read(evidenceBlobStoreProvider)
              .load(reference);
          if (bytes != null && bytes.isNotEmpty) photo = MemoryImage(bytes);
        } catch (_) {
          // O arquivo pode já ter saído do aparelho após o envio.
        }
      }
      if (!mounted ||
          !_reviewStillAllowed(repository, reportId, itemId, receipt.localId)) {
        return;
      }
      final session = ref.read(bootstrapSessionProvider).requireValue;
      final rascunho = LocalFormDraft(
        ref.read(appDatabaseProvider),
        session,
        form: 'expense_receipt_review',
        recordId: reportId,
        fieldId: receipt.localId,
      );
      final edicao = await rascunho.load();
      if (!mounted ||
          !_reviewStillAllowed(repository, reportId, itemId, receipt.localId)) {
        return;
      }
      final fields = receipt.ocrExtractedFields ?? const <String, Object?>{};
      final reviewed = receipt.userReviewedFields ?? const <String, Object?>{};
      CampoLido? field(String key) {
        final value = reviewed[key] ?? fields[key];
        return switch (value) {
          String() when value.trim().isNotEmpty => CampoLido(valor: value),
          num() => CampoLido(valor: value.toString()),
          _ => null,
        };
      }

      final value = field('amount');
      final date = field('date');
      final vendor = field('vendor_name');
      final leitura = receipt.ocrStatus == ReceiptOcrStatus.reviewed
          ? LeituraRecibo.conferida
          : (value != null || date != null || vendor != null)
          ? LeituraRecibo.lida
          : LeituraRecibo.naoLeu;
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (reviewContext) => RevisarLeituraReciboTela(
            leitura: leitura,
            titulo: 'Revisar comprovante',
            subtitulo: receipt.fileName,
            valor: value,
            data: date,
            estabelecimento: vendor,
            foto: photo,
            rascunho: edicao,
            onEditar: (value, date, vendor) async {
              if (!_reviewStillAllowed(
                repository,
                reportId,
                itemId,
                receipt.localId,
              )) {
                throw StateError('A despesa mudou.');
              }
              await rascunho.save({
                'amount': value,
                'date': date,
                'vendor_name': vendor,
              });
            },
            onConcluir: (value, date, vendor) async {
              if (!_reviewStillAllowed(
                repository,
                reportId,
                itemId,
                receipt.localId,
              )) {
                throw StateError('A despesa mudou.');
              }
              await repository.markReceiptOcrReviewed(
                reportId,
                receipt.localId,
                reviewedFields: {
                  ...reviewed,
                  'amount': value,
                  'date': date,
                  'vendor_name': vendor,
                },
              );
              await rascunho.clear();
              if (reviewContext.mounted) Navigator.of(reviewContext).pop();
            },
          ),
        ),
      );
      if (mounted) setState(() {});
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Não foi possível abrir a revisão.')),
        );
      }
    } finally {
      _openingReview = false;
    }
  }

  Future<void> _addReceipt() async {
    final repository = ref.read(expenseRepositoryProvider);
    final reportId = widget.reportId;
    final itemId = widget.itemId;
    if (_adding || !_podeEditarNesteItem(repository, reportId, itemId)) return;
    setState(() => _adding = true);
    try {
      final source = await showEvidenceSourcePicker(context);
      if (source == null || !mounted) return;
      final picker = ref.read(evidencePickerProvider);
      final result = await picker.pickImage(source);
      if (result == null ||
          !_podeEditarNesteItem(repository, reportId, itemId)) {
        return;
      }
      final captureSource = source == EvidenceCaptureSource.camera
          ? ReceiptCaptureSource.camera
          : ReceiptCaptureSource.gallery;
      await repository.attachReceiptPlaceholder(
        reportLocalId: reportId,
        itemLocalId: itemId,
        fileName: result.fileName,
        mimeType: result.mimeType,
        captureSource: captureSource,
        // B-RDV-COMPROVANTE: com os bytes o comprovante entra na fila e
        // sobe ao servidor; sem eles ficaria so no aparelho.
        bytes: result.bytes,
        sha256: result.sha256,
      );
    } on EvidenceTooLargeException {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text(kEvidenceTooLargeMessage)));
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Não foi possível anexar o comprovante.'),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _adding = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final repository = ref.watch(expenseRepositoryProvider);
    final session = ref.watch(bootstrapSessionProvider).asData?.value;

    return FutureBuilder<void>(
      future: _loadOnce(repository),
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const ErpScaffold(
            title: 'Comprovantes',
            body: Center(child: CircularProgressIndicator()),
          );
        }

        if (snapshot.hasError) {
          final semAcesso = snapshot.error is ApiUnauthorizedError;
          return ErpScaffold(
            title: 'Comprovantes',
            body: EmptyState(
              icon: semAcesso ? Icons.lock_outline : Icons.error_outline,
              title: semAcesso
                  ? 'Acesso não permitido'
                  : 'Não foi possível abrir os comprovantes',
              message: semAcesso
                  ? 'Fale com o responsável pela sua organização.'
                  : 'Confira a conexão e tente de novo.',
              action: semAcesso
                  ? null
                  : FilledButton(
                      onPressed: () => setState(() => _loadedRepository = null),
                      child: const Text('Tentar de novo'),
                    ),
            ),
          );
        }

        final receipts = repository.receiptsForItem(
          widget.reportId,
          widget.itemId,
        );

        final podeEditar = _podeEditarComprovante(
          repository.findReport(widget.reportId),
          session,
        );
        final anexar = podeEditar
            ? FilledButton.icon(
                onPressed: _adding ? null : _addReceipt,
                icon: const Icon(Icons.add_photo_alternate_outlined),
                label: Text(
                  _adding ? 'Registrando...' : 'Adicionar comprovante',
                ),
              )
            : null;
        return ErpScaffold(
          title: 'Comprovantes',
          body: receipts.isEmpty
              ? EmptyState(
                  icon: Icons.receipt_long_outlined,
                  title: 'Sem comprovantes',
                  message: podeEditar
                      ? 'Adicione um comprovante a este item.'
                      : 'Nenhum comprovante foi registrado para este item.',
                  action: anexar,
                )
              : ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    for (final receipt in receipts)
                      _ReceiptCard(
                        receipt: receipt,
                        onReview: podeEditar
                            ? () => _openReview(repository, receipt)
                            : null,
                      ),
                    if (anexar != null) ...[const SizedBox(height: 16), anexar],
                  ],
                ),
        );
      },
    );
  }
}

class _ReceiptCard extends StatelessWidget {
  const _ReceiptCard({required this.receipt, required this.onReview});

  final Receipt receipt;
  final VoidCallback? onReview;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(receipt.fileName),
            Text(
              '${_formatBytes(receipt.sizeBytes)} · ${_captureLabel(receipt.captureSource)}',
            ),
            const SizedBox(height: 8),
            OperationalStatusChip(
              label: _uploadLabel(receipt.uploadStatus),
              status: _uploadTone(receipt.uploadStatus),
            ),
            if (onReview != null)
              TextButton(
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                onPressed: onReview,
                child: const Text('Revisar comprovante'),
              ),
          ],
        ),
      ),
    );
  }

  String _formatBytes(int bytes) {
    if (bytes == 0) return '0 B';
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1048576) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    return '${(bytes / 1048576).toStringAsFixed(1)} MB';
  }

  String _captureLabel(ReceiptCaptureSource source) {
    return switch (source) {
      ReceiptCaptureSource.camera => 'Câmera',
      ReceiptCaptureSource.gallery => 'Galeria',
      ReceiptCaptureSource.file => 'Arquivo',
      ReceiptCaptureSource.manualPlaceholder => 'Registro manual',
    };
  }

  String _uploadLabel(ReceiptUploadStatus status) {
    return switch (status) {
      ReceiptUploadStatus.local => 'Local',
      ReceiptUploadStatus.pending => 'Pendente',
      ReceiptUploadStatus.uploading => 'Enviando',
      ReceiptUploadStatus.uploaded => 'Enviado',
      ReceiptUploadStatus.failed => 'Falhou',
      ReceiptUploadStatus.conflict => 'Conflito',
    };
  }

  String _uploadTone(ReceiptUploadStatus status) {
    return switch (status) {
      ReceiptUploadStatus.local => 'info',
      ReceiptUploadStatus.pending => 'warning',
      ReceiptUploadStatus.uploading => 'info',
      ReceiptUploadStatus.uploaded => 'success',
      ReceiptUploadStatus.failed => 'danger',
      ReceiptUploadStatus.conflict => 'warning',
    };
  }
}
