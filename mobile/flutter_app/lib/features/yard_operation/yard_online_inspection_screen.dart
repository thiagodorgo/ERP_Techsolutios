import 'dart:typed_data';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/evidence/evidence_picker.dart';
import '../../core/network/connectivity_repository.dart';
import '../../shared/theme/ps_cores.dart';
import '../checklists/data/checklist_remote_api.dart';
import '../checklists/domain/checklist_models.dart';
import '../checklists/domain/checklist_template_models.dart';
import '../checklists/domain/signature_image.dart';
import '../checklists/ui/checklist_question_renderer.dart';
import '../checklists/ui/signature_pad.dart';
import 'yard_operation_access.dart';
import 'yard_operation_http.dart';
import 'yard_stored_evidence.dart';
import 'yard_online_acknowledgement_screen.dart';
import '../checklists/ui/vehicle_asset_helper.dart';

/// Adaptador online do renderizador de vistoria existente. Rascunhos e imagens
/// vivem só na memória desta tela; nenhuma fila ou storage de navegador.
class YardOnlineInspectionScreen extends ConsumerStatefulWidget {
  const YardOnlineInspectionScreen({
    required this.client,
    required this.processId,
    required this.isOnline,
    this.permissions = const {},
    this.canCreate = true,
    this.canUpdate = true,
    super.key,
  });
  final Dio client;
  final String processId;
  final bool Function() isOnline;
  final Set<String> permissions;

  /// Sem criar, a tela só abre a vistoria que já existe; sem alterar, só mostra.
  final bool canCreate;
  final bool canUpdate;

  @override
  ConsumerState<YardOnlineInspectionScreen> createState() =>
      _YardOnlineInspectionScreenState();
}

class _YardOnlineInspectionScreenState
    extends ConsumerState<YardOnlineInspectionScreen> {
  late final _load = _prepare();
  final _answers = <String, ChecklistAnswer>{};
  final _files =
      <
        String,
        List<({String id, String name, String mime, Uint8List bytes})>
      >{};
  final _uploaded = <String, String>{};
  final _renderer = ChecklistQuestionRendererRegistry();
  final _signatures = <String, SignaturePadController>{};
  final _signers = <String, TextEditingController>{};
  final _storedValues = <String, Object?>{};
  final _versions = <String, Object?>{};
  final _markers = <String, List<String>>{};
  final _acknowledged = <String>{};
  // O que já está no servidor; assinar de novo é escolha de quem reabre.
  final _sentSignatures = <String, YardSentSignature>{};
  final _sentPhotos = <String, List<String>>{};
  final _signingAgain = <String>{};
  bool _busy = false;
  bool _dirty = false;
  bool _completed = false;
  String? _error;
  String? _runId;
  String? _closedLabel;
  // Repetir a abertura usa a mesma identidade enquanto esta tela existir.
  final _createId = const Uuid().v4();

  bool get _allowed =>
      mounted &&
      ref.read(yardOperationAccessProvider).enabled &&
      widget.isOnline();

  Future<YardChecklistAvailability> _prepare() async {
    if (!_allowed) throw StateError('Conecte-se para abrir a vistoria.');
    final api = DioChecklistRemoteApi(widget.client);
    final available = await api.fetchYardAvailability(widget.processId);
    if (!_allowed) throw StateError('Sessão indisponível.');
    // A vistoria que já existe, mesmo concluída, abre sem pedir outra.
    _runId = available.stateRunId;
    if (_runId == null) {
      if (!widget.canCreate) throw StateError('Vistoria não iniciada.');
      _runId = await api.createYardRun(
        processId: widget.processId,
        clientActionId: _createId,
      );
    }
    if (!_allowed) throw StateError('Sessão indisponível.');
    // Recupera as respostas guardadas no servidor antes de permitir edição.
    final data = yardResponseData(
      (await widget.client.get(
        '/api/v1/mobile/checklist-runs/${Uri.encodeComponent(_runId!)}/comparison',
      )).data,
    );
    final run = data['run'];
    _completed = run is Map && run['status'] != 'in_progress';
    if (_completed) {
      _closedLabel = run is Map && run['status'] == 'cancelled'
          ? 'Vistoria cancelada.'
          : 'Vistoria concluída';
    }
    final saved = data['answers'];
    if (data['markers'] is List) {
      for (final marker in (data['markers'] as List).whereType<Map>()) {
        if (marker['componentId'] is String) {
          (_markers[marker['componentId'] as String] ??= []).add(
            '${marker['description'] ?? 'Avaria registrada'}',
          );
        }
      }
    }
    if (saved is List) {
      for (final answer in saved.whereType<Map>()) {
        final id = answer['componentId'];
        final field = available.schema.fields
            .where((f) => f.id == id)
            .firstOrNull;
        if (field == null) continue;
        final q = _question(field);
        final value = answer['value'];
        _storedValues[field.id] = value;
        _versions[field.id] = answer['updatedAt'];
        _answers[field.id] = ChecklistAnswer(
          questionId: field.id,
          questionCode: field.id,
          type: q.type,
          answeredAt: DateTime.now().toUtc(),
          textValue: value is String ? value : null,
          numberValue: value is num ? value.toDouble() : null,
          boolValue: value is bool ? value : null,
          singleChoiceValue:
              field.type == MobileChecklistFieldType.singleChoice &&
                  value is String
              ? value
              : null,
          multiChoiceValues: value is List
              ? value.whereType<String>().toList()
              : null,
        );
      }
    }
    _readSentEvidence(available, YardSentEvidence.fromComparison(data));
    return available;
  }

  bool get _readOnly => _completed || !widget.canUpdate;

  static bool _isPhoto(MobileChecklistField field) =>
      field.type == MobileChecklistFieldType.photoUpload ||
      field.type == MobileChecklistFieldType.beforeAfter;

  static bool _isSignature(MobileChecklistField field) =>
      field.type == MobileChecklistFieldType.signature;

  void _readSentEvidence(
    YardChecklistAvailability available,
    YardSentEvidence sent,
  ) {
    for (final field in available.schema.fields) {
      if (_isPhoto(field)) {
        final photos = sent.photos(field.id);
        if (photos.isEmpty) continue;
        _sentPhotos[field.id] = photos;
        _storedValues[field.id] = photos;
      } else if (_isSignature(field)) {
        final signature = sent.signature(field.id);
        if (signature == null) continue;
        _sentSignatures[field.id] = signature;
        _storedValues[field.id] ??= sent.signatureAnswer(
          field.id,
          field.metadata?['signatureRole'] ?? 'inspector',
        );
      }
    }
  }

  void _clearSignature(String field) {
    _signatures[field]?.clear();
    _signers[field]?.clear();
    _files.remove(field);
  }

  /// Nome sem traço, ou traço sem nome, não é assinatura.
  bool _halfSigned(MobileChecklistField field) =>
      _isSignature(field) &&
      (_signatures[field.id]?.isNotEmpty ?? false) !=
          (_signers[field.id]?.text.trim().isNotEmpty ?? false);

  Future<void> _markDamage(MobileChecklistField field) async {
    if (!_allowed || _busy) return;
    var view = 'front';
    var type = 'Risco';
    final detail = TextEditingController();
    final accepted = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, update) => AlertDialog(
          title: const Text('Marcar avaria'),
          content: SizedBox(
            width: 640,
            child: SingleChildScrollView(
              child: Wrap(
                spacing: 16,
                runSpacing: 16,
                children: [
                  SizedBox(
                    width: 240,
                    child: DropdownButtonFormField<String>(
                      initialValue: view,
                      decoration: const InputDecoration(labelText: 'Vista'),
                      items: [
                        for (final v in VehicleAssetHelper.views)
                          DropdownMenuItem(
                            value: v,
                            child: Text(VehicleAssetHelper.viewLabels[v]!),
                          ),
                      ],
                      onChanged: (v) => update(() => view = v!),
                    ),
                  ),
                  SizedBox(
                    width: 240,
                    child: DropdownButtonFormField<String>(
                      initialValue: type,
                      decoration: const InputDecoration(labelText: 'Avaria'),
                      items: [
                        for (final v in ['Amassado', 'Risco', 'Quebrado'])
                          DropdownMenuItem(value: v, child: Text(v)),
                      ],
                      onChanged: (v) => update(() => type = v!),
                    ),
                  ),
                  TextField(
                    controller: detail,
                    decoration: const InputDecoration(
                      labelText: 'Detalhe (se precisar)',
                    ),
                  ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Voltar'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Registrar'),
            ),
          ],
        ),
      ),
    );
    final description =
        '$type, ${VehicleAssetHelper.viewLabels[view]}${detail.text.trim().isEmpty ? '' : ': ${detail.text.trim()}'}';
    detail.dispose();
    if (accepted != true || !_allowed) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.client.post(
        '/api/v1/mobile/checklist-runs/${Uri.encodeComponent(_runId!)}/markers',
        data: {
          'componentId': field.id,
          'markerType': 'damage',
          'x': 0.5,
          'y': 0.5,
          'description': description,
          'metadata': {'view': view},
        },
      );
      if (mounted) setState(() => (_markers[field.id] ??= []).add(description));
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'A avaria não foi confirmada. Consulte a vistoria antes de repetir.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _acknowledge(
    MobileChecklistField field,
    YardChecklistAvailability available,
  ) async {
    if (!_allowed ||
        _busy ||
        !widget.permissions.contains('checklist_runs:acknowledge')) {
      return;
    }
    final accepted = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => YardOnlineAcknowledgementScreen(
          client: widget.client,
          runId: _runId!,
          componentId: available.schema.fields.first.id,
          authorized: () =>
              widget.permissions.contains('checklist_runs:acknowledge'),
        ),
      ),
    );
    if (accepted == true && mounted) {
      setState(() => _acknowledged.add(field.id));
    }
  }

  ChecklistQuestion _question(MobileChecklistField f) => ChecklistQuestion(
    id: f.id,
    code: f.id,
    label: f.label,
    helpText: f.description,
    required: f.required,
    order: f.order,
    type: switch (f.type) {
      MobileChecklistFieldType.number => ChecklistQuestionType.decimal,
      MobileChecklistFieldType.boolean => ChecklistQuestionType.yesNo,
      MobileChecklistFieldType.singleChoice ||
      MobileChecklistFieldType.vehicleSelector =>
        ChecklistQuestionType.singleChoice,
      MobileChecklistFieldType.multiChoice => ChecklistQuestionType.multiChoice,
      MobileChecklistFieldType.observation => ChecklistQuestionType.longText,
      _ => ChecklistQuestionType.text,
    },
    options:
        (f.type == MobileChecklistFieldType.vehicleSelector &&
                    (f.options == null || f.options!.isEmpty)
                ? VehicleAssetHelper.defaultOptions
                : f.options)
            ?.map((o) => ChecklistOption(value: o.value, label: o.label))
            .toList(),
  );

  Future<void> _photo(MobileChecklistField field) async {
    if (!_allowed || _busy) return;
    try {
      final photo = await ref
          .read(evidencePickerProvider)
          .pickImage(EvidenceCaptureSource.gallery);
      if (!_allowed || photo == null || photo.bytes == null) return;
      setState(() {
        (_files[field.id] ??= []).add((
          id: const Uuid().v4(),
          name: photo.fileName,
          mime: photo.mimeType,
          bytes: photo.bytes!,
        ));
        _dirty = true;
      });
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Não foi possível carregar a foto. Tente novamente.',
        );
      }
    }
  }

  Future<String> _upload(
    String field,
    ({String id, String name, String mime, Uint8List bytes}) file, {
    Map<String, Object?> metadata = const {},
  }) async {
    final previous = _uploaded[file.id];
    if (previous != null) return previous;
    if (!_allowed) throw StateError('Conecte-se para enviar.');
    final response = await widget.client.post(
      '/api/v1/mobile/checklist-runs/${Uri.encodeComponent(_runId!)}/attachments',
      data: FormData.fromMap({
        'componentId': field,
        'metadata': jsonEncode({'clientActionId': file.id, ...metadata}),
        'file': MultipartFile.fromBytes(
          file.bytes,
          filename: file.name,
          contentType: DioMediaType.parse(file.mime),
        ),
      }),
    );
    final id = yardStoredAttachmentId(
      response,
      runId: _runId!,
      componentId: field,
    );
    _uploaded[file.id] = id;
    return id;
  }

  Future<void> _save(
    YardChecklistAvailability available, {
    required bool complete,
  }) async {
    if (!_allowed || _busy || _readOnly) return;
    if (available.schema.fields.any(_halfSigned)) {
      setState(() => _error = 'Falta o nome ou a assinatura.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final signed = <String, YardSentSignature>{};
      final answers = <String, Object?>{..._storedValues};
      for (final field in available.schema.fields) {
        final a = _answers[field.id];
        if (a != null && !_isPhoto(field) && !_isSignature(field)) {
          answers[field.id] =
              a.boolValue ??
              a.numberValue ??
              a.singleChoiceValue ??
              a.multiChoiceValues ??
              a.textValue;
        }
        final files = _files[field.id];
        if (field.type != MobileChecklistFieldType.signature &&
            files != null &&
            files.isNotEmpty) {
          final saved = _storedValues[field.id];
          final ids = <String>{
            if (saved is List) ...saved.whereType<String>(),
            ...?_sentPhotos[field.id],
          };
          for (final file in files) {
            ids.add(await _upload(field.id, file));
          }
          answers[field.id] = ids.toList();
        }
        final signature = _signatures[field.id];
        final signer = _signers[field.id];
        if (field.type == MobileChecklistFieldType.signature &&
            signature != null &&
            signature.isNotEmpty &&
            signer != null &&
            signer.text.trim().isNotEmpty) {
          final signatureFiles = _files.putIfAbsent(field.id, () => []);
          if (signatureFiles.isEmpty) {
            signatureFiles.add((
              id: const Uuid().v4(),
              name: 'assinatura.png',
              mime: 'image/png',
              bytes: await SignatureImage.renderPng(signature.encode()),
            ));
          }
          final role = field.metadata?['signatureRole'] ?? 'inspector';
          final attachmentId = await _upload(
            field.id,
            signatureFiles.single,
            metadata: {
              'signatureStatus': 'signed',
              'signatureRole': role,
              'signerName': signer.text.trim(),
            },
          );
          answers[field.id] = {
            'status': 'signed',
            'role': role,
            'name': signer.text.trim(),
            'attachmentId': attachmentId,
          };
          signed[field.id] = (
            name: signer.text.trim(),
            refused: false,
            attachmentId: attachmentId,
          );
        }
      }
      if (complete &&
          available.schema.requiredFields.any(
            (f) =>
                (answers[f.id] == null &&
                    !_acknowledged.contains(f.id) &&
                    !(_markers[f.id]?.isNotEmpty ?? false)) ||
                answers[f.id] == '' ||
                (answers[f.id] is List && (answers[f.id] as List).isEmpty),
          )) {
        throw StateError('Responda todos os campos obrigatórios.');
      }
      if (!_allowed) throw StateError('Conecte-se para enviar.');
      final api = DioChecklistRemoteApi(widget.client);
      // O contrato REST usa a lista de componentId/value, com a versão da
      // resposta para não sobrescrever silenciosamente trabalho de outra aba.
      final result = yardResponseData(
        (await widget.client.patch(
          '/api/v1/mobile/checklist-runs/${Uri.encodeComponent(_runId!)}',
          data: {
            'answers': [
              for (final entry in answers.entries)
                if (entry.value != null)
                  {
                    'componentId': entry.key,
                    'value': entry.value,
                    'metadata': <String, Object?>{},
                    'expectedVersion': _versions[entry.key],
                  },
            ],
          },
        )).data,
      );
      if (result['answers'] is List) {
        for (final answer in (result['answers'] as List).whereType<Map>()) {
          if (answer['componentId'] is String) {
            _versions[answer['componentId'] as String] = answer['updatedAt'];
          }
        }
      }
      // A assinatura confirmada passa a ser a enviada.
      if (mounted) {
        setState(() {
          for (final MapEntry(:key, :value) in signed.entries) {
            _sentSignatures[key] = value;
            _storedValues[key] = answers[key];
            _signingAgain.remove(key);
            _clearSignature(key);
          }
        });
      }
      if (complete) {
        if (!_allowed) throw StateError('Conecte-se para concluir.');
        await api.completeRun(_runId!);
      }
      if (!mounted) return;
      setState(() {
        _dirty = false;
        _completed = complete;
        if (complete) _closedLabel = 'Vistoria concluída';
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(complete ? 'Vistoria concluída' : 'Respostas salvas'),
        ),
      );
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Não enviado. Não feche esta página.');
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    for (final c in _signatures.values) {
      c.dispose();
    }
    for (final c in _signers.values) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final access = ref.watch(yardOperationAccessProvider);
    final network = ref.watch(networkStatusProvider);
    if (!access.enabled) {
      return const Scaffold(
        body: Center(child: Text('Sem acesso à operação do pátio.')),
      );
    }
    return PopScope(
      canPop: !_busy && !_dirty,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop || _busy) return;
        final leave = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Há respostas não enviadas'),
            content: const Text(
              'Sair descarta as respostas não enviadas. Sair mesmo?',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('Continuar vistoria'),
              ),
              TextButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('Sair sem enviar'),
              ),
            ],
          ),
        );
        if (leave == true && context.mounted) {
          setState(() => _dirty = false);
          Navigator.pop(context);
        }
      },
      child: Scaffold(
        appBar: AppBar(title: const Text('Vistoria de chegada')),
        bottomNavigationBar: FutureBuilder<YardChecklistAvailability>(
          future: _load,
          builder: (context, snapshot) {
            if (!snapshot.hasData || _readOnly) return const SizedBox.shrink();
            final available = snapshot.requireData;
            return SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    OutlinedButton(
                      onPressed: _busy || network != NetworkStatus.online
                          ? null
                          : () => _save(available, complete: false),
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size.fromHeight(48),
                      ),
                      child: const Text('Salvar e continuar depois'),
                    ),
                    const SizedBox(height: 8),
                    FilledButton(
                      onPressed: _busy || network != NetworkStatus.online
                          ? null
                          : () => _save(available, complete: true),
                      style: FilledButton.styleFrom(
                        minimumSize: const Size.fromHeight(48),
                      ),
                      child: const Text('Concluir vistoria'),
                    ),
                    if (_busy) const LinearProgressIndicator(),
                  ],
                ),
              ),
            );
          },
        ),
        body: FutureBuilder<YardChecklistAvailability>(
          future: _load,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              return const Center(
                child: Text(
                  'Vistoria indisponível · volte e tente com internet.',
                ),
              );
            }
            final available = snapshot.requireData;
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (network != NetworkStatus.online)
                  const Text('Sem internet · não feche esta página.'),
                if (_error != null)
                  Text(_error!, style: TextStyle(color: context.psCores.erro)),
                if (_closedLabel != null) Text(_closedLabel!),
                Text(
                  available.schema.title,
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                for (final field in available.schema.fields)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: _evidence(
                      field,
                      AbsorbPointer(
                        absorbing:
                            _busy ||
                            _readOnly ||
                            network != NetworkStatus.online,
                        child: _field(field, available),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }

  /// O que já foi enviado, fora da trava de edição: dá para conferir sempre.
  Widget _evidence(MobileChecklistField field, Widget editor) {
    final photos = _sentPhotos[field.id];
    final signature = _sentSignatures[field.id];
    if (!_isPhoto(field) && !_isSignature(field)) return editor;
    final image = signature?.attachmentId;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(field.label),
        if (photos != null)
          YardSentImages(
            client: widget.client,
            runId: _runId!,
            attachmentIds: photos,
            label: (number) => 'Abrir a foto $number',
          ),
        if (signature != null && !_signingAgain.contains(field.id)) ...[
          if (signature.refused) const Text('Assinatura recusada'),
          if (image != null)
            YardSentImages(
              key: ValueKey(image),
              client: widget.client,
              runId: _runId!,
              attachmentIds: [image],
              label: (_) => 'Abrir a assinatura',
              whole: true,
            ),
          if (signature.name.isNotEmpty) Text(signature.name),
        ],
        if (_readOnly &&
            photos == null &&
            signature == null &&
            (_files[field.id]?.isEmpty ?? true))
          const Text('Não informado'),
        editor,
      ],
    );
  }

  Widget _field(
    MobileChecklistField field,
    YardChecklistAvailability available,
  ) {
    if (_isPhoto(field)) {
      final files = _files[field.id] ?? [];
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (files.isNotEmpty)
            SizedBox(
              height: 120,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: [
                  for (final f in files)
                    Padding(
                      padding: const EdgeInsets.all(4),
                      child: Image.memory(
                        f.bytes,
                        width: 140,
                        fit: BoxFit.cover,
                      ),
                    ),
                ],
              ),
            ),
          if (!_readOnly)
            OutlinedButton.icon(
              onPressed: () => _photo(field),
              style: OutlinedButton.styleFrom(minimumSize: const Size(48, 48)),
              icon: const Icon(Icons.add_a_photo_outlined),
              label: const Text('Adicionar foto'),
            ),
        ],
      );
    }
    if (_isSignature(field)) {
      if (_readOnly) return const SizedBox.shrink();
      final sent = _sentSignatures.containsKey(field.id);
      if (sent && !_signingAgain.contains(field.id)) {
        return TextButton(
          onPressed: () => setState(() => _signingAgain.add(field.id)),
          style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
          child: const Text('Assinar de novo'),
        );
      }
      final signature = _signatures.putIfAbsent(
        field.id,
        SignaturePadController.new,
      );
      final signer = _signers.putIfAbsent(field.id, TextEditingController.new);
      return Column(
        children: [
          TextField(
            controller: signer,
            decoration: const InputDecoration(labelText: 'Nome de quem assina'),
            onChanged: (_) => setState(() {
              _dirty = true;
              _files.remove(field.id);
            }),
          ),
          SignaturePad(
            controller: signature,
            onStrokeEnd: () => setState(() {
              _dirty = true;
              _files.remove(field.id);
            }),
          ),
          TextButton(
            onPressed: () => setState(() {
              signature.clear();
              _files.remove(field.id);
              _dirty = true;
            }),
            child: const Text('Limpar assinatura'),
          ),
          if (sent)
            TextButton(
              onPressed: () => setState(() {
                _clearSignature(field.id);
                _signingAgain.remove(field.id);
              }),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              child: const Text('Manter a enviada'),
            ),
        ],
      );
    }
    if (field.type == MobileChecklistFieldType.damageMap) {
      return Column(
        children: [
          for (final marker in _markers[field.id] ?? <String>[]) Text(marker),
          if (_readOnly)
            Text(field.label)
          else
            OutlinedButton.icon(
              onPressed: () => _markDamage(field),
              style: OutlinedButton.styleFrom(minimumSize: const Size(48, 48)),
              icon: const Icon(Icons.car_crash_outlined),
              label: Text(field.label),
            ),
        ],
      );
    }
    if (field.type == MobileChecklistFieldType.acknowledgement) {
      return !_readOnly &&
              widget.permissions.contains('checklist_runs:acknowledge')
          ? OutlinedButton(
              onPressed: () => _acknowledge(field, available),
              style: OutlinedButton.styleFrom(minimumSize: const Size(48, 48)),
              child: Text(
                _acknowledged.contains(field.id)
                    ? 'Ciência confirmada'
                    : 'Registrar ciência',
              ),
            )
          : const SizedBox.shrink();
    }
    if (field.type == MobileChecklistFieldType.unsupported) {
      return Text('${field.label} · abra no aplicativo.');
    }
    final question = _question(field);
    return _renderer.render(
      question: question,
      answer: _answers[field.id],
      onChanged: (answer) => setState(() {
        _answers[field.id] = answer;
        _dirty = true;
      }),
      context: ChecklistRunContext(
        runId: _runId!,
        templateId: available.template.id,
        templateVersion: int.tryParse(available.template.schemaVersion) ?? 1,
        tenantId: '',
        userId: '',
        workOrderId: widget.processId,
      ),
    );
  }
}
