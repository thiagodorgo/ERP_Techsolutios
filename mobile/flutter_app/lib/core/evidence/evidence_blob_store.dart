import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:uuid/uuid.dart';

import 'evidence_blob_store_contract.dart';

export 'evidence_blob_store_contract.dart'
    show EvidenceBlobStore, newEvidenceBlobRef;

class FileEvidenceBlobStore implements EvidenceBlobStore {
  FileEvidenceBlobStore({String? rootPath, Uuid? uuid})
    : _rootPath = rootPath,
      _uuid = uuid ?? const Uuid();

  final String? _rootPath;
  final Uuid _uuid;

  @override
  Future<String> save(
    Uint8List bytes, {
    required String contentType,
    String? ref,
  }) async {
    if (bytes.isEmpty || bytes.length > evidenceMaxFileSizeBytes) {
      throw ArgumentError.value(bytes.length, 'bytes', 'Invalid evidence size');
    }

    final target = ref ?? newEvidenceBlobRef(_uuid);
    final file = await _fileForRef(target);
    await file.parent.create(recursive: true);
    // Escreve ao lado e renomeia: arquivo no nome certo é arquivo inteiro.
    final partial = File('${file.path}.tmp');
    await partial.writeAsBytes(bytes, flush: true);
    await partial.rename(file.path);
    return target;
  }

  @override
  Future<Uint8List?> load(String localBlobRef) async {
    final file = await _fileForRef(localBlobRef);
    if (!await file.exists()) return null;
    return Uint8List.fromList(await file.readAsBytes());
  }

  @override
  Future<void> delete(String localBlobRef) async {
    final file = await _fileForRef(localBlobRef);
    if (await file.exists()) {
      await file.delete();
    }
  }

  Future<File> _fileForRef(String localBlobRef) async {
    final id = _idFromRef(localBlobRef);
    final rootPath =
        _rootPath ?? (await getApplicationDocumentsDirectory()).path;
    return File('$rootPath/evidence_blobs/$id.bin');
  }
}

class InMemoryEvidenceBlobStore implements EvidenceBlobStore {
  InMemoryEvidenceBlobStore({Uuid? uuid}) : _uuid = uuid ?? const Uuid();

  final Uuid _uuid;
  final Map<String, Uint8List> _blobs = {};

  @override
  Future<String> save(
    Uint8List bytes, {
    required String contentType,
    String? ref,
  }) async {
    if (bytes.isEmpty || bytes.length > evidenceMaxFileSizeBytes) {
      throw ArgumentError.value(bytes.length, 'bytes', 'Invalid evidence size');
    }
    final target = ref ?? newEvidenceBlobRef(_uuid);
    _blobs[target] = Uint8List.fromList(bytes);
    return target;
  }

  @override
  Future<Uint8List?> load(String localBlobRef) async {
    final bytes = _blobs[localBlobRef];
    return bytes == null ? null : Uint8List.fromList(bytes);
  }

  @override
  Future<void> delete(String localBlobRef) async {
    _blobs.remove(localBlobRef);
  }
}

final evidenceBlobStoreProvider = Provider<EvidenceBlobStore>(
  (ref) => FileEvidenceBlobStore(),
);

String _idFromRef(String localBlobRef) {
  const prefix = 'evidence-blob:';
  if (!localBlobRef.startsWith(prefix)) {
    throw ArgumentError.value(localBlobRef, 'localBlobRef', 'Invalid blob ref');
  }
  final id = localBlobRef.substring(prefix.length);
  if (!RegExp(r'^[A-Za-z0-9-]{8,80}$').hasMatch(id)) {
    throw ArgumentError.value(localBlobRef, 'localBlobRef', 'Invalid blob ref');
  }
  return id;
}
