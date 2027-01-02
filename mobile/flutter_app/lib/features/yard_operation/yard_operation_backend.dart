import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'dart:typed_data';

import '../../core/evidence/evidence_picker.dart';
import '../checklists/domain/yard_entry_photo.dart';
import '../checklists/domain/yard_process_models.dart';
import 'yard_fleet.dart';
import 'yard_operation_backend_stub.dart'
    if (dart.library.io) 'yard_operation_backend_native.dart'
    as platform;

class YardOperationPage {
  const YardOperationPage(
    this.items, {
    this.cached = false,
    this.hasMore = false,
  });
  final List<YardProcessItem> items;
  final bool cached;
  final bool hasMore;
}

class YardReception {
  const YardReception({this.canReceive = false, this.confirmed = false});
  final bool canReceive;
  final bool confirmed;
}

class YardCollectionValue {
  const YardCollectionValue(this.label, this.collection, this.arrival);
  final String label;
  final String collection;
  final String arrival;
}

/// A coleta existe, mas a chegada ainda não foi vistoriada.
class YardArrivalMissing implements Exception {
  const YardArrivalMissing();
}

abstract class YardOperationListCache {
  Future<Map<String, String>> load();
  Future<void> save(Map<String, String> values);
}

class YardArrivalPhoto {
  const YardArrivalPhoto({
    required this.position,
    required this.status,
    this.bytes,
    this.serverId,
  });
  final String position;
  final String status;
  final Uint8List? bytes;
  final String? serverId;
}

class YardArrivalPhotos {
  const YardArrivalPhotos({required this.requirements, this.photos = const []});
  final List<YardPhotoRequirement> requirements;
  final List<YardArrivalPhoto> photos;
}

abstract class YardOperationBackend {
  bool get onlineOnly;
  bool get canReceive => false;
  bool get canCompare => false;

  /// Começar a vistoria de chegada; sem isso, só se vê a que já existe.
  bool get canCreateInspection => false;
  bool get canReadInspection => false;

  /// Consultar os veículos da frota do pátio.
  bool get canViewFleet => false;
  Future<YardFleet> fleet() => throw UnimplementedError();
  bool get supportsArrivalPhotos => false;
  Future<Uint8List> loadArrivalPhoto(String processId, String photoId) =>
      throw UnimplementedError();
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) => throw UnimplementedError();

  /// `queued` significa guardada na fila durável nativa; na web só `stored`
  /// libera a imagem da memória. Qualquer outro resultado mantém a captura.
  Future<String> saveArrivalPhoto({
    required String processId,
    required String position,
    required String clientActionId,
    required EvidencePickerResult picked,
  }) => throw UnimplementedError();
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  });
  Future<Widget> inspection(String processId);
  Future<List<YardCollectionValue>?> compare(String processId);
  Future<YardReception> reception(String processId);
  Future<void> receive(String processId);
}

/// No navegador a casca injeta DioYardOperationBackend com seu cliente de
/// sessão em memória. Nenhum banco ou arquivo nativo entra na compilação web.
final yardOperationBackendProvider = Provider<YardOperationBackend>(
  platform.createYardOperationBackend,
);
