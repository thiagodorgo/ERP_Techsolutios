import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import '../../shared/ui/pending_work.dart';
import 'package:uuid/uuid.dart';

import '../../core/evidence/evidence_picker.dart';
import '../../shared/ui/campo_kit.dart';
import '../../features/campo/ui/checklist_coleta_tela.dart';
import '../../core/network/api_contracts.dart';
import '../../features/authority_web/authority_web_photo.dart';
import '../../features/checklists/data/checklist_remote_api.dart';
import '../../features/checklists/domain/checklist_models.dart';
import '../../features/checklists/domain/checklist_signature_answer.dart';
import '../../features/checklists/domain/signature_image.dart';
import '../../features/checklists/ui/checklist_partes.dart';
import '../../features/checklists/ui/collection_instruments_card.dart';
import '../../features/checklists/ui/signature_pad.dart';
import '../../features/checklists/ui/vehicle_asset_helper.dart';
import '../../shared/theme/ps_cores.dart';
import 'field_tow_web_api.dart';

/// Reuses the browser picker and URL revocation; preserves the actual image MIME.
class FieldTowWebPhotoPicker implements EvidencePickerService {
  const FieldTowWebPhotoPicker({
    this.delegate = const AuthorityWebPhotoPicker(),
  });
  final EvidencePickerService delegate;
  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async {
    final picked = await delegate.pickImage(source);
    if (picked == null) return null;
    final bytes = picked.bytes;
    String? mime;
    if (bytes != null &&
        bytes.length >= 8 &&
        bytes[0] == 0x89 &&
        bytes[1] == 0x50 &&
        bytes[2] == 0x4e &&
        bytes[3] == 0x47 &&
        bytes[4] == 0x0d &&
        bytes[5] == 0x0a &&
        bytes[6] == 0x1a &&
        bytes[7] == 0x0a) {
      mime = 'image/png';
    } else if (bytes != null &&
        bytes.length >= 3 &&
        bytes[0] == 0xff &&
        bytes[1] == 0xd8 &&
        bytes[2] == 0xff) {
      mime = 'image/jpeg';
    }
    if (mime == null) {
      throw const FieldTowWebError('Use foto JPG ou PNG de até 10 MB.');
    }
    return EvidencePickerResult(
      fileName: mime == 'image/png' ? 'foto.png' : 'foto.jpg',
      mimeType: mime,
      sizeBytes: bytes!.length,
      captureSource: source,
      sha256: picked.sha256,
      bytes: bytes,
    );
  }
}

class FieldTowWebInspectionScreen extends StatefulWidget {
  const FieldTowWebInspectionScreen({
    required this.api,
    required this.run,
    this.picker = const FieldTowWebPhotoPicker(),
    super.key,
  });
  final FieldTowWebApi api;
  final RemoteChecklistRun run;
  final EvidencePickerService picker;
  @override
  State<FieldTowWebInspectionScreen> createState() => _InspectionState();
}

class _InspectionState extends State<FieldTowWebInspectionScreen>
    with PendingWorkState<FieldTowWebInspectionScreen> {
  @override
  bool get hasPendingWork => _busy || _draft.isNotEmpty;

  FieldTowInspection? _data;
  final _draft = <String, Object?>{};
  final _previews = <String, Uint8List>{};
  FieldTowInspection? _collection;
  bool _busy = false;
  String? _error;
  String? _confirmed;
  int _part = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final data = await widget.api.inspection(widget.run);
      FieldTowInspection? collection;
      if (widget.run.kind == MobileChecklistRunKind.delivery) {
        final wo = towWebMap(data.details['run'])['relatedEntityId'];
        if (wo is String) {
          final runs = await widget.api.runs(wo);
          final collections = runs
              .where((r) => r.kind == MobileChecklistRunKind.collection)
              .toList();
          if (collections.length == 1 &&
              !runs.any((r) => r.kind == MobileChecklistRunKind.unknown)) {
            collection = await widget.api.inspection(collections.single);
          }
        }
      }
      if (mounted) {
        setState(() {
          _data = data;
          _collection = collection;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = _safe(e));
    }
  }

  String _safe(Object e) => e is FieldTowWebError
      ? e.message
      : 'Não foi possível confirmar. Confira sua conexão e atualize.';

  Future<void> _send(Future<void> Function() send) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
      _confirmed = null;
    });
    try {
      await send();
      if (!mounted) return;
      setState(() => _confirmed = 'Confirmado pelo servidor.');
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = _safe(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Object? _value(MobileChecklistField field) => _draft.containsKey(field.id)
      ? _draft[field.id]
      : _data!.answers[field.id];

  Future<void> _save(MobileChecklistField field) => _send(() async {
    final value = _value(field);
    if (field.type == MobileChecklistFieldType.number && value is String) {
      final parsed = double.tryParse(value.replaceAll(',', '.'));
      if (parsed == null || !parsed.isFinite) {
        throw const FieldTowWebError('Informe um número válido.');
      }
      await widget.api.saveAnswer(_data!, field, parsed);
    } else {
      await widget.api.saveAnswer(_data!, field, value);
    }
    _draft.remove(field.id);
  });

  Future<void> _photo(
    MobileChecklistField field,
    EvidenceCaptureSource source, {
    String? side,
  }) => _send(() async {
    final picked = await widget.picker.pickImage(source);
    if (picked == null) {
      throw const FieldTowWebError('Nenhuma foto foi selecionada.');
    }
    final bytes = picked.bytes;
    if (bytes == null) {
      throw const FieldTowWebError('Não foi possível ler a foto.');
    }
    final id = await widget.api.upload(
      _data!,
      side == null ? field.id : '${field.id}_$side',
      bytes,
      picked.mimeType,
    );
    final Object value;
    if (side == null) {
      value = id;
    } else {
      final old = _value(field);
      value = <String>[
        if (old is List)
          ...old.whereType<String>().where((v) => !v.startsWith('$side:')),
        '$side:$id',
      ];
    }
    await widget.api.saveAnswer(_data!, field, value);
    if (mounted) _previews[id] = bytes;
    _draft.remove(field.id);
  });

  Future<void> _signature(MobileChecklistField field) async {
    final role =
        field.metadata?['signatureRole'] ??
        (widget.run.kind == MobileChecklistRunKind.delivery
            ? 'responsible'
            : 'inspector');
    final result = await showDialog<_SignatureCapture>(
      context: context,
      builder: (_) => const _SignatureDialog(),
    );
    if (result == null || !mounted) return;
    await _send(() async {
      String? attachment;
      if (!result.refused) {
        final bytes = await SignatureImage.renderPng(result.strokes);
        attachment = await widget.api.upload(
          _data!,
          field.id,
          bytes,
          'image/png',
          metadata: {
            'signatureStatus': 'signed',
            'signatureRole': role,
            'signerName': result.name,
          },
        );
      }
      final value = MobileChecklistSignatureAnswer(
        status: result.refused ? 'refused' : 'signed',
        role: role,
        name: result.name,
        attachmentId: attachment,
      );
      await widget.api.saveAnswer(_data!, field, jsonDecode(value.encode()));
    });
  }

  Future<void> _damage(MobileChecklistField field) async {
    final description = await showDialog<String>(
      context: context,
      builder: (_) => const _DamageDialog(),
    );
    if (description == null || !mounted) return;
    await _send(() async {
      await widget.api.exclusive(
        'run:${widget.run.id}',
        () => widget.api.sync(
          ChecklistApiEndpoints.mobileChecklistSync,
          'checklist.marker_create',
          {
            'run_id': widget.run.id,
            'component_id': field.id,
            'marker_type': 'damage',
            'description': description,
          },
        ),
      );
    });
  }

  Future<void> _acknowledge(MobileChecklistField field) async {
    final result = await showDialog<_SignatureCapture>(
      context: context,
      builder: (_) => const _SignatureDialog(acknowledgement: true),
    );
    if (result == null || !mounted) return;
    await _send(() async {
      final bytes = await SignatureImage.renderPng(result.strokes);
      const role = 'responsible';
      final attachment = await widget.api.upload(
        _data!,
        field.id,
        bytes,
        'image/png',
        acknowledgementSignature: true,
        metadata: {
          'clientActionId': const Uuid().v4(),
          'signerName': result.name,
          'signerRole': role,
        },
      );
      await widget.api.acknowledge(_data!, result.name, role, attachment);
    });
  }

  Map<String, MobileChecklistAnswer> get _instrumentAnswers => {
    for (final entry in {...?_data?.answers, ..._draft}.entries)
      entry.key: MobileChecklistAnswer(
        fieldId: entry.key,
        answeredAt: DateTime.now().toUtc(),
        numberValue: entry.value is num
            ? (entry.value as num).toDouble()
            : null,
        choiceValue: entry.value is String ? entry.value as String : null,
        textValue: entry.value is String ? entry.value as String : null,
      ),
  };

  Widget _instruments(bool locked) {
    final data = _data!;
    if (!widget.api.canInspect || data.closed) {
      final instruments = towWebMap(data.details['collectionInstruments']);
      final fuel = switch (instruments['fuelLevel']) {
        'empty' => 'Vazio',
        'quarter' => '1/4',
        'half' => '1/2',
        'three_quarters' => '3/4',
        'full' => 'Cheio',
        _ => 'Não informado',
      };
      return Text(
        'Km no hodômetro: ${instruments['odometerKm'] ?? 'Não informado'} · Combustível: $fuel',
      );
    }
    final ids = collectionInstrumentIds(data.schema.fields);
    final fields = <MobileChecklistField>[
      ...data.schema.fields.where((f) => ids.contains(f.id)),
      const MobileChecklistField(
        id: 'collection-odometer',
        type: MobileChecklistFieldType.number,
        label: 'Km no hodômetro',
        required: false,
        order: 0,
      ),
      const MobileChecklistField(
        id: 'collection-fuel-level',
        type: MobileChecklistFieldType.singleChoice,
        label: 'Nível de combustível',
        required: false,
        order: 0,
      ),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        AbsorbPointer(
          absorbing: locked,
          child: CollectionInstrumentsCard(
            fields: data.schema.fields,
            answers: _instrumentAnswers,
            onAnswer: (answer) => setState(
              () => _draft[answer.fieldId] =
                  answer.numberValue ??
                  answer.choiceValue ??
                  answer.textValue ??
                  answer.observationText,
            ),
          ),
        ),
        if (!locked)
          for (final field in fields.where((f) => _draft.containsKey(f.id)))
            OutlinedButton(
              onPressed: () => _save(field),
              child: Text('Salvar ${field.label.toLowerCase()}'),
            ),
      ],
    );
  }

  Widget _comparison() {
    final collection = _collection;
    if (collection == null) {
      return const Text(
        'Não foi possível comparar agora. A coleta não está disponível de forma única.',
      );
    }
    final current = _data!;
    const ignored = {
      MobileChecklistFieldType.signature,
      MobileChecklistFieldType.photoUpload,
      MobileChecklistFieldType.beforeAfter,
      MobileChecklistFieldType.damageMap,
    };
    final changed = current.schema.fields
        .where(
          (f) =>
              !ignored.contains(f.type) &&
              collection.answers[f.id] != null &&
              current.answers[f.id] != null &&
              jsonEncode(collection.answers[f.id]) !=
                  jsonEncode(current.answers[f.id]),
        )
        .toList();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('O que mudou desde a coleta'),
            if (!collection.closed) const Text('Coleta ainda em andamento.'),
            for (final field in changed)
              Text(
                '${field.label}: coleta ${collection.answers[field.id]} → entrega ${current.answers[field.id]}',
              ),
            if (changed.isEmpty)
              const Text(
                'Nenhuma diferença entre as respostas comparáveis confirmadas.',
              ),
            for (final marker
                in collection.details['markers'] as List? ?? const [])
              if (marker is Map)
                Text(
                  'Na coleta: ${marker['description'] ?? 'Avaria registrada'}',
                ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final data = _data;
    final locked =
        _busy || data == null || data.closed || !widget.api.canInspect;
    final groups = data == null
        ? <GrupoVistoria>[]
        : agruparPartes(data.schema.sortedFields);
    final active = groups.isEmpty
        ? null
        : groups[_part.clamp(0, groups.length - 1)];
    final screen = ChecklistColetaTela(
      titulo: widget.run.kind == MobileChecklistRunKind.delivery
          ? 'Vistoria de entrega'
          : 'Vistoria de coleta',
      etapaOs: widget.run.kind == MobileChecklistRunKind.delivery ? 4 : 2,
      situacao: data == null && _error == null
          ? CampoSituacao.carregando
          : CampoSituacao.normal,
      onVoltar: () => Navigator.of(context).maybePop(),
      onTentarDeNovo: _load,
      campos: [
        Align(
          alignment: Alignment.centerRight,
          child: IconButton(
            tooltip: 'Atualizar',
            onPressed: _busy ? null : _load,
            icon: const Icon(Icons.refresh),
          ),
        ),

        if (_busy || data == null && _error == null)
          const LinearProgressIndicator(),
        if (_error != null)
          Text(
            _error!,
            key: const Key('inspection-error'),
            style: TextStyle(color: context.psCores.erro),
          ),
        if (_confirmed != null)
          Text(_confirmed!, key: const Key('inspection-confirmed')),
        if (data != null) ...[
          Text(
            data.schema.title,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          if (data.closed)
            const Text('Vistoria encerrada no servidor. Consulta somente.'),
          if (_draft.isNotEmpty)
            const Text(
              'Há respostas ainda não enviadas. Salve cada resposta antes de concluir.',
            ),
          if (widget.run.kind == MobileChecklistRunKind.delivery) _comparison(),
          if (_part == 0 &&
              widget.run.kind == MobileChecklistRunKind.collection)
            _instruments(locked),
          if (active != null) ...[
            VistoriaParteIndicador(
              atual: _part,
              total: groups.length,
              rotulo: active.parte.rotulo,
            ),
            for (final field in active.campos)
              if (widget.run.kind != MobileChecklistRunKind.collection ||
                  !collectionInstrumentIds(
                    data.schema.fields,
                  ).contains(field.id))
                _field(field, locked),
            Wrap(
              spacing: 12,
              children: [
                if (_part > 0)
                  OutlinedButton(
                    onPressed: _busy ? null : () => setState(() => _part--),
                    child: const Text('Voltar'),
                  ),
                if (_part < groups.length - 1)
                  FilledButton(
                    onPressed: _busy ? null : () => setState(() => _part++),
                    child: Text(groups[_part + 1].parte.acao),
                  ),
              ],
            ),
          ],
          if (!data.closed &&
              widget.api.canInspect &&
              widget.api.session.permissions.contains(
                'checklist_runs:complete',
              ))
            FilledButton(
              onPressed: locked || _draft.isNotEmpty
                  ? null
                  : () => _send(() => widget.api.completeInspection(data)),
              child: const Text('Concluir checklist'),
            ),
          if (data.pendingAcknowledgement && widget.api.canAcknowledge)
            for (final field
                in data.schema.fields
                    .where(
                      (f) =>
                          f.type == MobileChecklistFieldType.acknowledgement ||
                          f.type == MobileChecklistFieldType.signature,
                    )
                    .take(1))
              FilledButton(
                onPressed: _busy ? null : () => _acknowledge(field),
                child: const Text('Registrar ciência do responsável'),
              ),
        ],
      ],
    );
    return protectPendingWork(screen);
  }

  Widget _field(MobileChecklistField field, bool locked) {
    final value = _value(field);
    if (!widget.api.canInspect || _data!.closed) {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(field.label, style: Theme.of(context).textTheme.titleMedium),
              Text(_displayAnswer(field, value)),
              if (field.type == MobileChecklistFieldType.photoUpload ||
                  field.type == MobileChecklistFieldType.beforeAfter)
                _photos(field),
              if (field.type == MobileChecklistFieldType.damageMap)
                for (final marker
                    in _data!.details['markers'] as List? ?? const [])
                  if (marker is Map && marker['componentId'] == field.id)
                    Text(
                      marker['description'] as String? ?? 'Avaria registrada',
                    ),
            ],
          ),
        ),
      );
    }
    final input = switch (field.type) {
      MobileChecklistFieldType.boolean => Wrap(
        spacing: 12,
        children: [
          ChoiceChip(
            label: const Text('Sim'),
            selected: value == true,
            onSelected: locked
                ? null
                : (_) => setState(() => _draft[field.id] = true),
          ),
          ChoiceChip(
            label: const Text('Não'),
            selected: value == false,
            onSelected: locked
                ? null
                : (_) => setState(() => _draft[field.id] = false),
          ),
        ],
      ),
      MobileChecklistFieldType.singleChoice ||
      MobileChecklistFieldType.vehicleSelector => Wrap(
        spacing: 8,
        children: [
          for (final option
              in field.options ??
                  (field.type == MobileChecklistFieldType.vehicleSelector
                      ? VehicleAssetHelper.defaultOptions
                      : const <MobileChecklistFieldOption>[]))
            ChoiceChip(
              label: Text(option.label),
              selected: value == option.value,
              onSelected: locked
                  ? null
                  : (_) => setState(() => _draft[field.id] = option.value),
            ),
        ],
      ),
      MobileChecklistFieldType.multiChoice => Column(
        children: [
          for (final option
              in field.options ?? const <MobileChecklistFieldOption>[])
            CheckboxListTile(
              title: Text(option.label),
              value: value is List && value.contains(option.value),
              onChanged: locked
                  ? null
                  : (checked) => setState(() {
                      final values = value is List
                          ? value.whereType<String>().toSet()
                          : <String>{};
                      checked == true
                          ? values.add(option.value)
                          : values.remove(option.value);
                      _draft[field.id] = values.toList();
                    }),
            ),
        ],
      ),
      MobileChecklistFieldType.photoUpload ||
      MobileChecklistFieldType.beforeAfter => Column(
        children: [
          if (field.type == MobileChecklistFieldType.beforeAfter) ...[
            _photoButtons(field, locked, side: 'before'),
            _photoButtons(field, locked, side: 'after'),
          ] else
            _photoButtons(field, locked),
          _photos(field),
        ],
      ),
      MobileChecklistFieldType.signature => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (value != null)
            Text(
              MobileChecklistSignatureAnswer.tryDecode(
                        value is String ? value : jsonEncode(value),
                      )?.isRefused ==
                      true
                  ? 'Recusa de assinatura confirmada'
                  : 'Assinatura recebida pelo servidor',
            ),
          OutlinedButton(
            onPressed: locked ? null : () => _signature(field),
            child: const Text('Colher a assinatura'),
          ),
        ],
      ),
      MobileChecklistFieldType.damageMap => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final marker in _data!.details['markers'] as List? ?? const [])
            if (marker is Map && marker['componentId'] == field.id)
              Text(marker['description'] as String? ?? 'Avaria registrada'),
          OutlinedButton(
            onPressed: locked ? null : () => _damage(field),
            child: const Text('Marcar avarias'),
          ),
        ],
      ),
      MobileChecklistFieldType.acknowledgement => const Text(
        'Consulte a ciência e as divergências abaixo antes de concluir.',
      ),
      MobileChecklistFieldType.unsupported => const Text(
        'Componente não suportado nesta versão.',
      ),
      _ => TextFormField(
        key: ValueKey('${widget.run.id}-${field.id}'),
        initialValue: value?.toString() ?? '',
        enabled: !locked,
        keyboardType: field.type == MobileChecklistFieldType.number
            ? const TextInputType.numberWithOptions(decimal: true)
            : TextInputType.text,
        maxLines: field.type == MobileChecklistFieldType.observation ? 4 : 1,
        decoration: const InputDecoration(
          border: OutlineInputBorder(),
          hintText: 'Digite o valor',
        ),
        onChanged: (v) => setState(() => _draft[field.id] = v),
      ),
    };
    final answerType = !{
      MobileChecklistFieldType.photoUpload,
      MobileChecklistFieldType.beforeAfter,
      MobileChecklistFieldType.signature,
      MobileChecklistFieldType.damageMap,
      MobileChecklistFieldType.acknowledgement,
      MobileChecklistFieldType.unsupported,
    }.contains(field.type);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              '${field.label}${field.required ? ' *' : ''}',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            if (field.description != null) Text(field.description!),
            const SizedBox(height: 8),
            input,
            if (answerType && !locked)
              OutlinedButton(
                onPressed: _draft.containsKey(field.id)
                    ? () => _save(field)
                    : null,
                child: const Text('Salvar resposta'),
              ),
            if (_data!.answers.containsKey(field.id) &&
                !_draft.containsKey(field.id))
              const Text('Resposta confirmada no servidor.'),
          ],
        ),
      ),
    );
  }

  String _displayAnswer(MobileChecklistField field, Object? value) {
    if (value == null) return 'Não informado';
    if (field.type == MobileChecklistFieldType.photoUpload ||
        field.type == MobileChecklistFieldType.beforeAfter) {
      return 'Foto recebida pelo servidor.';
    }
    if (field.type == MobileChecklistFieldType.signature) {
      final signature = MobileChecklistSignatureAnswer.tryDecode(
        value is String ? value : jsonEncode(value),
      );
      if (signature == null) return 'Assinatura não informada';
      return '${signature.isRefused ? 'Recusou assinar' : 'Assinatura confirmada'} · ${signature.name}';
    }
    if (value is bool) return value ? 'Sim' : 'Não';
    String label(Object? item) {
      final options =
          field.options ??
          (field.type == MobileChecklistFieldType.vehicleSelector
              ? VehicleAssetHelper.defaultOptions
              : const <MobileChecklistFieldOption>[]);
      return options.where((o) => o.value == item).firstOrNull?.label ??
          item.toString();
    }

    if (value is List) return value.map(label).join(', ');
    if (value is Map) return 'Informação registrada.';
    return label(value);
  }

  Widget _photoButtons(
    MobileChecklistField field,
    bool locked, {
    String? side,
  }) => Wrap(
    spacing: 12,
    children: [
      OutlinedButton.icon(
        onPressed: locked
            ? null
            : () => _photo(field, EvidenceCaptureSource.camera, side: side),
        icon: const Icon(Icons.photo_camera_outlined),
        label: Text(
          side == null
              ? 'Tirar foto'
              : 'Tirar foto · ${side == 'before' ? 'Antes' : 'Depois'}',
        ),
      ),
      OutlinedButton.icon(
        onPressed: locked
            ? null
            : () => _photo(field, EvidenceCaptureSource.gallery, side: side),
        icon: const Icon(Icons.file_upload_outlined),
        label: const Text('Escolher arquivo'),
      ),
    ],
  );

  Widget _photos(MobileChecklistField field) {
    final attachments = (_data!.details['attachments'] as List? ?? const [])
        .whereType<Map>()
        .where(
          (a) =>
              a['componentId'] == field.id ||
              a['componentId'] == '${field.id}_before' ||
              a['componentId'] == '${field.id}_after',
        )
        .toList();
    if (attachments.isEmpty) return const SizedBox.shrink();
    return SizedBox(
      height: 130,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: attachments.length,
        separatorBuilder: (_, _) => const SizedBox(width: 8),
        itemBuilder: (context, i) {
          final id = attachments[i]['id'] as String;
          return _TowPhoto(
            key: ValueKey(id),
            api: widget.api,
            runId: widget.run.id,
            id: id,
            bytes: _previews[id],
          );
        },
      ),
    );
  }
}

class _TowPhoto extends StatefulWidget {
  const _TowPhoto({
    required this.api,
    required this.runId,
    required this.id,
    this.bytes,
    super.key,
  });
  final FieldTowWebApi api;
  final String runId;
  final String id;
  final Uint8List? bytes;
  @override
  State<_TowPhoto> createState() => _TowPhotoState();
}

class _TowPhotoState extends State<_TowPhoto> {
  late final Future<Uint8List> _bytes = widget.bytes != null
      ? Future.value(widget.bytes!)
      : widget.api.online(() async {
          final response = await widget.api.client.get<List<int>>(
            ChecklistApiEndpoints.downloadAttachment(widget.runId, widget.id),
            options: Options(responseType: ResponseType.bytes),
          );
          return Uint8List.fromList(response.data ?? []);
        });
  @override
  void dispose() {
    // Evict only this transient browser photo, including a late download.
    _bytes.then((bytes) => MemoryImage(bytes).evict()).ignore();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox(
    width: 150,
    child: FutureBuilder<Uint8List>(
      future: _bytes,
      builder: (context, snapshot) => snapshot.hasData
          ? Image.memory(
              snapshot.data!,
              fit: BoxFit.contain,
              semanticLabel: 'Foto confirmada',
              errorBuilder: (_, _, _) =>
                  const Text('Não foi possível abrir a foto.'),
            )
          : Center(
              child: Text(
                snapshot.hasError ? 'Foto indisponível' : 'Carregando foto…',
              ),
            ),
    ),
  );
}

class _SignatureCapture {
  const _SignatureCapture(this.name, this.strokes, this.refused);
  final String name;
  final String strokes;
  final bool refused;
}

class _SignatureDialog extends StatefulWidget {
  const _SignatureDialog({this.acknowledgement = false});
  final bool acknowledgement;
  @override
  State<_SignatureDialog> createState() => _SignatureDialogState();
}

class _SignatureDialogState extends State<_SignatureDialog>
    with PendingWorkState<_SignatureDialog> {
  @override
  bool get hasPendingWork => _name.text.isNotEmpty || _pad.isNotEmpty;

  final _name = TextEditingController();
  final _pad = SignaturePadController();
  @override
  void dispose() {
    _name.dispose();
    _pad.dispose();
    super.dispose();
  }

  void _finish(bool refused) {
    if (_name.text.trim().isEmpty || !refused && _pad.isEmpty) return;
    Navigator.pop(
      context,
      _SignatureCapture(_name.text.trim(), _pad.encode(), refused),
    );
  }

  @override
  Widget build(BuildContext context) => protectPendingWork(
    AlertDialog(
      constraints: const BoxConstraints(maxWidth: 720),
      title: const Text('Identificação de quem assina'),
      content: SizedBox(
        width: 640,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: _name,
                decoration: const InputDecoration(labelText: 'Nome completo'),
              ),
              const SizedBox(height: 12),
              SignaturePad(controller: _pad),
              TextButton(
                onPressed: _pad.clear,
                child: const Text('Limpar assinatura'),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.maybePop(context),
          child: const Text('Voltar'),
        ),
        if (!widget.acknowledgement)
          OutlinedButton(
            onPressed: () => _finish(true),
            child: const Text('Recusou assinar'),
          ),
        FilledButton(
          onPressed: () => _finish(false),
          child: Text(
            widget.acknowledgement
                ? 'Confirmar ciência e enviar assinatura'
                : 'Enviar assinatura',
          ),
        ),
      ],
    ),
    checkOnPop: true,
  );
}

class _DamageDialog extends StatefulWidget {
  const _DamageDialog();
  @override
  State<_DamageDialog> createState() => _DamageDialogState();
}

class _DamageDialogState extends State<_DamageDialog>
    with PendingWorkState<_DamageDialog> {
  @override
  bool get hasPendingWork => _text.text.isNotEmpty || _view != 'left';

  final _text = TextEditingController();
  String _view = 'left';
  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => protectPendingWork(
    AlertDialog(
      constraints: const BoxConstraints(maxWidth: 720),
      title: const Text('Marcar avarias'),
      content: SizedBox(
        width: 640,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Wrap(
                spacing: 8,
                children: [
                  for (final view in VehicleAssetHelper.views)
                    ChoiceChip(
                      label: Text(VehicleAssetHelper.viewLabels[view]!),
                      selected: _view == view,
                      onSelected: (_) => setState(() => _view = view),
                    ),
                ],
              ),
              SizedBox(
                height: 140,
                child: Image.asset(
                  VehicleAssetHelper.assetPath('sedan', _view),
                  fit: BoxFit.contain,
                ),
              ),
              TextField(
                controller: _text,
                decoration: const InputDecoration(
                  labelText: 'Descrição e posição da avaria',
                ),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.maybePop(context),
          child: const Text('Voltar'),
        ),
        FilledButton(
          onPressed: () {
            if (_text.text.trim().isNotEmpty) {
              Navigator.pop(
                context,
                '${VehicleAssetHelper.viewLabels[_view]}: ${_text.text.trim()}',
              );
            }
          },
          child: const Text('Registrar avaria'),
        ),
      ],
    ),
    checkOnPop: true,
  );
}
