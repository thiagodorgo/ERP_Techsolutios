import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import '../../shared/ui/pending_work.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/network/connectivity_repository.dart';
import '../../shared/theme/ps_cores.dart';
import '../checklists/domain/signature_image.dart';
import '../checklists/ui/signature_pad.dart';
import 'yard_operation_access.dart';
import 'yard_operation_http.dart';

/// A mesma ciência assinada do app, confirmada online antes de voltar à ficha.
class YardOnlineAcknowledgementScreen extends ConsumerStatefulWidget {
  const YardOnlineAcknowledgementScreen({
    required this.client,
    required this.runId,
    required this.componentId,
    required this.authorized,
    super.key,
  });
  final Dio client;
  final String runId;
  final String componentId;
  final bool Function() authorized;
  @override
  ConsumerState<YardOnlineAcknowledgementScreen> createState() =>
      _YardOnlineAcknowledgementScreenState();
}

class _YardOnlineAcknowledgementScreenState
    extends ConsumerState<YardOnlineAcknowledgementScreen>
    with PendingWorkState<YardOnlineAcknowledgementScreen> {
  @override
  bool get hasPendingWork =>
      !_submitted &&
      (_busy ||
          _confirmed ||
          _name.text.isNotEmpty ||
          _role.text.isNotEmpty ||
          _signature.isNotEmpty);

  final _name = TextEditingController();
  final _role = TextEditingController();
  final _signature = SignaturePadController();
  bool _submitted = false;
  bool _confirmed = false;
  bool _busy = false;
  String? _error;
  String? _attachmentId;
  String _actionId = const Uuid().v4();
  bool get _allowed =>
      mounted &&
      widget.authorized() &&
      ref.read(yardOperationAccessProvider).enabled &&
      ref.read(networkStatusProvider) == NetworkStatus.online;
  void _changed() => setState(() {
    _attachmentId = null;
    _actionId = const Uuid().v4();
  });

  Future<void> _submit() async {
    if (!_allowed ||
        _busy ||
        !_confirmed ||
        _signature.isEmpty ||
        _name.text.trim().isEmpty ||
        _role.text.trim().isEmpty) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final name = _name.text.trim();
      final role = _role.text.trim();
      final base =
          '/api/v1/mobile/checklist-runs/${Uri.encodeComponent(widget.runId)}';
      if (_attachmentId == null) {
        final png = await SignatureImage.renderPng(_signature.encode());
        if (!_allowed) return;
        final response = await widget.client.post(
          '$base/acknowledgement-signature',
          data: FormData.fromMap({
            'componentId': widget.componentId,
            'metadata': jsonEncode({
              'clientActionId': _actionId,
              'signerName': name,
              'signerRole': role,
            }),
            'file': MultipartFile.fromBytes(
              png,
              filename: 'assinatura.png',
              contentType: DioMediaType.parse('image/png'),
            ),
          }),
        );
        final id = yardStoredAttachmentId(
          response,
          runId: widget.runId,
          componentId: widget.componentId,
        );
        _attachmentId = id;
      }
      if (!_allowed) return;
      await widget.client.post(
        '$base/acknowledgement',
        data: {
          'message': 'Ciência registrada por $name ($role).',
          'metadata': {'signatureAttachmentId': _attachmentId},
        },
      );
      if (mounted && _allowed) {
        _submitted = true;
        Navigator.pop(context, true);
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'A ciência não foi confirmada. A assinatura continua nesta tela; tente novamente.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _role.dispose();
    _signature.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final access = ref.watch(yardOperationAccessProvider);
    ref.watch(networkStatusProvider);
    if (!access.enabled || !widget.authorized()) {
      return const Scaffold(
        body: Center(child: Text('Sem acesso à operação do pátio.')),
      );
    }
    return protectPendingWork(
      Scaffold(
        appBar: AppBar(title: const Text('Declaração de ciência')),
        body: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text(
              'Ao confirmar, o responsável declara estar ciente das informações registradas neste checklist e autoriza a conclusão do serviço.',
            ),
            if (_error != null)
              Text(_error!, style: TextStyle(color: context.psCores.erro)),
            AbsorbPointer(
              absorbing: _busy || !_allowed,
              child: Column(
                children: [
                  TextField(
                    controller: _name,
                    decoration: const InputDecoration(labelText: 'Nome'),
                    onChanged: (_) => _changed(),
                  ),
                  TextField(
                    controller: _role,
                    decoration: const InputDecoration(labelText: 'Papel'),
                    onChanged: (_) => _changed(),
                  ),
                  SignaturePad(controller: _signature, onStrokeEnd: _changed),
                  CheckboxListTile(
                    value: _confirmed,
                    title: const Text(
                      'Confirmo que li e estou ciente das informações acima.',
                    ),
                    onChanged: (value) =>
                        setState(() => _confirmed = value == true),
                  ),
                ],
              ),
            ),
            FilledButton(
              onPressed: _allowed && !_busy && _confirmed ? _submit : null,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              child: const Text('Confirmar ciência'),
            ),
            if (_busy) const LinearProgressIndicator(),
          ],
        ),
      ),
    );
  }
}
