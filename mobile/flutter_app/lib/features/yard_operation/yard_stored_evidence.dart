import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import '../../core/network/api_contracts.dart';
import '../../shared/theme/ps_medidas.dart';
import '../../shared/ui/ps_fotos.dart';
import '../checklists/domain/checklist_signature_answer.dart';

/// A assinatura que o servidor já guardou: quem assinou e o anexo da imagem.
typedef YardSentSignature = ({String name, bool refused, String? attachmentId});

/// O que a vistoria reaberta já tem no servidor, por campo do modelo.
class YardSentEvidence {
  YardSentEvidence._(this._files, this._answers);

  /// A ciência do cliente também vira anexo, preso ao primeiro campo do
  /// modelo: ela não é foto nem assinatura daquele campo.
  factory YardSentEvidence.fromComparison(Map<String, dynamic> data) {
    List<Map<dynamic, dynamic>> rows(String key) => data[key] is List
        ? (data[key] as List).whereType<Map<dynamic, dynamic>>().toList()
        : const [];
    final files = <String, List<({String id, Map<dynamic, dynamic> meta})>>{};
    for (final file in rows('attachments')) {
      final id = file['id'];
      final field = file['componentId'];
      final meta = file['metadata'] is Map ? file['metadata'] as Map : const {};
      if (id is! String || field is! String || meta['purpose'] != null) {
        continue;
      }
      (files[field] ??= []).add((id: id, meta: meta));
    }
    return YardSentEvidence._(files, {
      for (final answer in rows('answers'))
        if (answer['componentId'] is String)
          answer['componentId'] as String: answer['value'],
    });
  }

  final Map<String, List<({String id, Map<dynamic, dynamic> meta})>> _files;
  final Map<String, Object?> _answers;

  List<String> photos(String field) => [
    for (final file in _files[field] ?? const []) file.id,
  ];

  YardSentSignature? signature(String field) {
    final raw = _answers[field];
    final answer = MobileChecklistSignatureAnswer.tryDecode(
      raw is String ? raw : jsonEncode(raw),
    );
    if (answer != null) {
      return (
        name: answer.name,
        refused: answer.isRefused,
        attachmentId: answer.attachmentId,
      );
    }
    final file = _files[field]?.lastOrNull;
    final name = file?.meta['signerName'];
    return file == null
        ? null
        : (
            name: name is String ? name : '',
            refused: false,
            attachmentId: file.id,
          );
  }

  /// A resposta a reenviar quando o anexo chegou e a resposta não.
  Object? signatureAnswer(String field, String role) {
    final sent = signature(field);
    if (sent == null || sent.refused || sent.name.trim().isEmpty) return null;
    return {
      'status': 'signed',
      'role': _files[field]?.lastOrNull?.meta['signatureRole'] ?? role,
      'name': sent.name,
      'attachmentId': sent.attachmentId,
    };
  }
}

/// Imagens já enviadas de um campo. O servidor confere o acesso a cada pedido;
/// os bytes vivem só nesta tela.
class YardSentImages extends StatefulWidget {
  const YardSentImages({
    required this.client,
    required this.runId,
    required this.attachmentIds,
    required this.label,
    super.key,
  });

  final Dio client;
  final String runId;
  final List<String> attachmentIds;
  final String Function(int number) label;

  @override
  State<YardSentImages> createState() => _YardSentImagesState();
}

class _YardSentImagesState extends State<YardSentImages>
    with AutomaticKeepAliveClientMixin {
  // Rolar a vistoria não baixa as imagens de novo.
  @override
  bool get wantKeepAlive => true;

  final _gallery = GlobalKey<PsPhotoGalleryState>();

  Future<Uint8List> _fetch(String id) async {
    try {
      final response = await widget.client.get<List<int>>(
        ChecklistApiEndpoints.downloadAttachment(
          Uri.encodeComponent(widget.runId),
          Uri.encodeComponent(id),
        ),
        options: Options(responseType: ResponseType.bytes),
      );
      final bytes = response.data;
      if (bytes == null || bytes.isEmpty) {
        throw const PsPhotoError(PsPhotoFailure.failed);
      }
      return Uint8List.fromList(bytes);
    } on DioException catch (error) {
      throw psPhotoErrorFrom(error);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: PsMedidas.espaco8),
      child: PsPhotoGallery(
        key: _gallery,
        load: () async => widget.attachmentIds,
        fetch: _fetch,
        emptyMessage: 'Sem fotos.',
        deniedMessage: 'Acesso não permitido.',
        thumb: (photo, number) => PsPhotoThumb(
          bytes: photo.bytes,
          label: widget.label(number),
          onTap: () => _gallery.currentState?.open(photo),
        ),
      ),
    );
  }
}
