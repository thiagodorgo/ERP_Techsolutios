import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_fotos.dart';

import '../../capturas/captura_helper.dart' show capturaKey;

const fotoRef = 'e05a7b26-32ec-481e-96d8-1d0394458656';

/// Um PNG real (1x1), para os bytes passarem pelo tipo e pelo desenho.
final pngBytes = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
);

AuthoritySession sessao(String dono, {bool canUploadPhotos = true}) =>
    AuthoritySession(
      token: 'jwe-$dono',
      authorityName: 'Órgão $dono',
      locationNoticeRequired: false,
      capabilities: const {'request_removal', 'my_requests', 'profile'},
      credentialKey: dono,
      canUploadPhotos: canUploadPhotos,
    );

class Sessao extends AuthorityAuthNotifier {
  Sessao({required this.canUploadPhotos});

  final bool canUploadPhotos;

  @override
  Future<AuthorityAuthState> build() async => AuthorityAuthState.authenticated(
    sessao('a', canUploadPhotos: canUploadPhotos),
  );

  void trocar(String dono) =>
      state = AsyncValue.data(AuthorityAuthState.authenticated(sessao(dono)));
}

class Servidor extends AuthorityRepository {
  Servidor() : super(erpDio: Dio(), portalDio: Dio());

  bool offline = false;
  bool recusarEnvioDeFoto = false;
  final recibos = <Map<String, Object?>>[];
  final fotos = <({String target, String id, List<int> bytes, String tipo})>[];
  List<AuthorityRequestItem> itens = const [];
  List<String> refs = const ['f1'];
  PsPhotoFailure? recusaFoto;
  final leituras = <String>[];

  @override
  Future<AuthorityRemovalReceipt> sendRemoval(
    String token,
    Map<String, Object?> body,
  ) async {
    if (offline) {
      throw const AuthoritySendError(AuthoritySendFailure.transient);
    }
    recibos.add(body);
    return const AuthorityRemovalReceipt(photoTargetRef: fotoRef);
  }

  @override
  Future<String> sendRemovalPhoto(
    String token,
    String photoTargetRef,
    String photoClientActionId,
    AuthorityRemovalPhotoInput photo,
  ) async {
    if (recusarEnvioDeFoto) {
      throw const AuthoritySendError(AuthoritySendFailure.rejected);
    }
    fotos.add((
      target: photoTargetRef,
      id: photoClientActionId,
      bytes: photo.bytes,
      tipo: photo.contentType,
    ));
    return 'stored';
  }

  @override
  Future<List<AuthorityRequestItem>> myRequests(
    String token, {
    bool Function()? stillCurrent,
  }) async => itens;

  @override
  Future<List<String>> photoRefs(String token, String photoTargetRef) async {
    leituras.add('$token lista $photoTargetRef');
    final falha = recusaFoto;
    if (falha != null) throw PsPhotoError(falha);
    return refs;
  }

  @override
  Future<Uint8List> photoBytes(
    String token,
    String photoTargetRef,
    String photoRef,
  ) async {
    leituras.add('$token foto $photoRef');
    final falha = recusaFoto;
    if (falha != null) throw PsPhotoError(falha);
    return pngBytes;
  }
}

class Galeria implements EvidencePickerService {
  Uint8List? proxima = pngBytes;

  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async {
    final bytes = proxima;
    if (bytes == null) return null;
    return EvidencePickerResult(
      fileName: 'IMG_0001.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      captureSource: source,
      bytes: bytes,
    );
  }
}

class Cofre extends InMemoryAuthorityRemovalStore {
  bool falhar = false;

  @override
  Future<void> saveQueue(List<SyncAction> actions) async {
    if (falhar) throw const FileSystemException('Sem espaço');
    await super.saveQueue(actions);
  }
}

class Sinal extends NetworkStatusNotifier {
  Sinal(this.inicial);

  final NetworkStatus inicial;

  @override
  NetworkStatus build() => inicial;
}

Widget appAutoridade({
  required Widget tela,
  required Servidor servidor,
  required AuthorityRemovalStore cofre,
  required EvidenceBlobStore blobs,
  Galeria? galeria,
  bool offline = false,
  bool canUploadPhotos = true,
  ThemeData? tema,
  Key? chave,
}) => ProviderScope(
  key: chave,
  overrides: [
    authorityAuthStateProvider.overrideWith(
      () => Sessao(canUploadPhotos: canUploadPhotos),
    ),
    authorityRepositoryProvider.overrideWithValue(servidor),
    authorityRemovalStoreProvider.overrideWithValue(cofre),
    evidenceBlobStoreProvider.overrideWithValue(blobs),
    evidencePickerProvider.overrideWithValue(galeria ?? Galeria()),
    networkStatusProvider.overrideWith(
      () => Sinal(offline ? NetworkStatus.offline : NetworkStatus.online),
    ),
  ],
  child: RepaintBoundary(
    key: capturaKey,
    child: MaterialApp.router(
      debugShowCheckedModeBanner: false,
      theme: tema ?? ErpMobileTheme.light(),
      routerConfig: GoRouter(
        routes: [GoRoute(path: '/', builder: (_, _) => tela)],
      ),
    ),
  ),
);
