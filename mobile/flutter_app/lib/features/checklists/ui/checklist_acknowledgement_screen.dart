import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/ui/erp_scaffold.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../domain/signature_image.dart';
import 'signature_pad.dart';
import '../data/checklist_repository.dart';

class ChecklistAcknowledgementScreen extends ConsumerStatefulWidget {
  const ChecklistAcknowledgementScreen({
    required this.checklistId,
    required this.runId,
    super.key,
  });

  final String checklistId;
  final String runId;

  @override
  ConsumerState<ChecklistAcknowledgementScreen> createState() =>
      _ChecklistAcknowledgementScreenState();
}

class _ChecklistAcknowledgementScreenState
    extends ConsumerState<ChecklistAcknowledgementScreen> {
  final _nameCtrl = TextEditingController();
  final _roleCtrl = TextEditingController();
  final _signature = SignaturePadController();
  bool _confirmed = false;

  @override
  void initState() {
    super.initState();
    _signature.addListener(_changed);
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  bool get _authorized {
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    return session?.permissions.contains('checklist_runs:acknowledge') == true;
  }

  bool _submitting = false;
  bool _done = false;

  @override
  void dispose() {
    _signature.removeListener(_changed);
    _signature.dispose();
    _nameCtrl.dispose();
    _roleCtrl.dispose();
    super.dispose();
  }

  bool get _canSubmit =>
      _authorized &&
      _confirmed &&
      _signature.isNotEmpty &&
      _nameCtrl.text.trim().isNotEmpty &&
      _roleCtrl.text.trim().isNotEmpty &&
      !_submitting &&
      !_done;

  Future<void> _submit() async {
    if (!_canSubmit) return;
    final repository = ref.read(checklistRepositoryProvider);
    setState(() => _submitting = true);
    try {
      final bytes = await SignatureImage.renderPng(_signature.encode());
      if (!mounted ||
          !_authorized ||
          !identical(repository, ref.read(checklistRepositoryProvider))) {
        return;
      }
      await repository.acknowledge(
        runId: widget.runId,
        signatureBytes: bytes,
        acknowledgedByName: _nameCtrl.text.trim(),
        acknowledgedByRole: _roleCtrl.text.trim(),
      );
      if (mounted) {
        setState(() {
          _done = true;
          _submitting = false;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Ciência guardada para envio.')),
        );
        context.pop();
      }
    } catch (_) {
      if (mounted) {
        setState(() => _submitting = false);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Não foi possível guardar a ciência. Tente novamente.',
            ),
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final authorized =
        ref
            .watch(bootstrapSessionProvider)
            .asData
            ?.value
            .permissions
            .contains('checklist_runs:acknowledge') ==
        true;
    return ErpScaffold(
      title: 'Ciência do responsável',
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      Icons.verified_user_outlined,
                      color: Theme.of(context).colorScheme.primary,
                      size: 32,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'Declaração de ciência',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'Ao confirmar, o responsável declara estar ciente das '
                      'informações registradas neste checklist e autoriza '
                      'a conclusão do serviço.',
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _nameCtrl,
              maxLength: 200,
              decoration: const InputDecoration(
                labelText: 'Nome do responsável *',
                border: OutlineInputBorder(),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _roleCtrl,
              maxLength: 100,
              decoration: const InputDecoration(
                labelText: 'Papel do responsável *',
                border: OutlineInputBorder(),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 16),
            const Text('Assinatura do responsável'),
            const SizedBox(height: 8),
            SignaturePad(controller: _signature),
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: _signature.clear,
                child: const Text('Limpar assinatura'),
              ),
            ),
            CheckboxListTile(
              value: _confirmed,
              title: const Text(
                'Confirmo que li e estou ciente das informações acima.',
              ),
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: EdgeInsets.zero,
              onChanged: (v) => setState(() => _confirmed = v ?? false),
            ),
            const SizedBox(height: 24),
            if (authorized)
              FilledButton.icon(
                onPressed: _canSubmit ? _submit : null,
                icon: const Icon(Icons.check_circle_outline),
                label: Text(
                  _submitting ? 'Registrando...' : 'Confirmar ciência',
                ),
              ),
          ],
        ),
      ),
    );
  }
}
