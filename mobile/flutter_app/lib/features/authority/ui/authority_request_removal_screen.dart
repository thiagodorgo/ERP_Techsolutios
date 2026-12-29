import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/evidence/evidence_picker.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../../../shared/ui/ps_fotos.dart';
import '../domain/authority_removal.dart';
import '../state/authority_auth_notifier.dart';
import '../state/authority_position_controller.dart';
import '../state/authority_removals_controller.dart';
import 'authority_layout.dart';
import 'authority_requests_list.dart';

/// "Pedir remoção" (maquete). O pedido nunca é recusado por falta de dado: a
/// tela mostra o que falta e deixa enviar.
class AuthorityRequestRemovalScreen extends ConsumerStatefulWidget {
  const AuthorityRequestRemovalScreen({super.key});

  @override
  ConsumerState<AuthorityRequestRemovalScreen> createState() =>
      _AuthorityRequestRemovalScreenState();
}

/// Teto de fotos por pedido (o mesmo do servidor).
const int _maxPhotos = 4;

class _AuthorityRequestRemovalScreenState
    extends ConsumerState<AuthorityRequestRemovalScreen> {
  String? _owner;
  final _plate = TextEditingController();
  final _location = TextEditingController();
  final _reason = TextEditingController();

  /// A pessoa mexeu no local: daí em diante a posição não escreve mais nele.
  bool _locationTyped = false;

  /// As fotos escolhidas, ainda só na tela (opcionais).
  List<AuthorityRemovalPhotoInput> _photos = const [];
  bool _picking = false;
  String? _photoProblem;

  /// A gravação em curso (um toque, um pedido).
  bool _saving = false;

  /// Só na web: por que o último toque terminou sem confirmação.
  AuthoritySendFailure? _unconfirmed;

  /// O pedido gravado agora, com o que foi escrito.
  ({String id, AuthorityRemovalDraft draft, int photos, int photosNotSaved})?
  _done;

  AuthorityRemovalDraft get _draft => AuthorityRemovalDraft(
    plate: _plate.text,
    location: _location.text,
    reason: _reason.text,
  );

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _fillLocation();
      unawaited(ref.read(authorityPositionProvider.notifier).refresh());
    });
  }

  /// O local vem da posição enquanto a pessoa não escrever nele.
  void _fillLocation() {
    if (_locationTyped || _done != null) return;
    final suggestion = ref.read(authorityPositionProvider).suggestion;
    if (suggestion == null || suggestion == _location.text) return;
    setState(() => _location.text = suggestion);
  }

  @override
  void dispose() {
    _plate.dispose();
    _location.dispose();
    _reason.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_saving) return;
    final draft = _draft;
    final owner = _owner;
    final count = _photos.length;
    var photosNotSaved = 0;
    setState(() {
      _saving = true;
      _unconfirmed = null;
    });
    final id = await ref
        .read(authorityRemovalsProvider.notifier)
        .submit(
          draft,
          photos: _photos,
          onPhotosNotSaved: (count) => photosNotSaved = count,
        );
    if (!mounted || owner != _owner) return;
    setState(() {
      _saving = false;
      if (id == null) {
        if (!ref.read(authorityOfflineQueueProvider)) {
          _unconfirmed =
              ref.read(authorityRemovalsProvider).failure ??
              AuthoritySendFailure.transient;
        }
        return;
      }
      _done = (
        id: id,
        draft: draft,
        photos: count - photosNotSaved,
        photosNotSaved: photosNotSaved,
      );
      _photos = const [];
      _photoProblem = null;
      _plate.clear();
      _location.clear();
      _locationTyped = false;
      _reason.clear();
    });
  }

  Future<void> _addPhoto() async {
    if (_picking || _saving) return;
    final owner = _owner;
    final source = await showEvidenceSourcePicker(context);
    if (source == null || !mounted) return;
    setState(() {
      _picking = true;
      _photoProblem = null;
    });
    EvidencePickerResult? picked;
    try {
      picked = await ref.read(evidencePickerProvider).pickImage(source);
    } on EvidenceTooLargeException {
      if (!mounted) return;
      setState(() {
        _picking = false;
        if (owner == _owner) {
          _photoProblem = 'Use foto JPG ou PNG de até 10 MB';
        }
      });
      return;
    }
    if (!mounted) return;
    setState(() {
      _picking = false;
      final bytes = picked?.bytes;
      // A foto de uma credencial nunca entra no pedido de outra.
      if (bytes == null || owner != _owner || _photos.length >= _maxPhotos) {
        return;
      }
      final photo = _photoInput(bytes);
      if (photo == null) {
        _photoProblem = 'Use uma foto em JPG ou PNG.';
        return;
      }
      _photos = [..._photos, photo];
    });
  }

  /// O tipo vem do conteúdo: o servidor confere os bytes.
  static AuthorityRemovalPhotoInput? _photoInput(Uint8List bytes) {
    bool starts(List<int> magic) =>
        bytes.length > magic.length &&
        Iterable<int>.generate(magic.length).every((i) => bytes[i] == magic[i]);
    if (starts(const [0xFF, 0xD8, 0xFF])) {
      return AuthorityRemovalPhotoInput(bytes, 'foto.jpg', 'image/jpeg');
    }
    if (starts(const [0x89, 0x50, 0x4E, 0x47])) {
      return AuthorityRemovalPhotoInput(bytes, 'foto.png', 'image/png');
    }
    return null;
  }

  Widget _photoSection(BuildContext context) {
    final c = context.psCores;
    final muted = TextStyle(fontSize: PsMedidas.letra13, color: c.textoMudo);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const PsSectionTitle('Fotos (se quiser)'),
        if (_photos.isEmpty)
          Text('Nenhuma foto. Até $_maxPhotos fotos.', style: muted)
        else
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              spacing: 8,
              children: [
                for (final (index, photo) in _photos.indexed)
                  PsPhotoThumb(
                    bytes: photo.bytes,
                    label: 'Foto ${index + 1}',
                    onRemove: _saving
                        ? null
                        : () => setState(
                            () => _photos = [..._photos]..removeAt(index),
                          ),
                  ),
              ],
            ),
          ),
        if (_photoProblem != null) ...[
          const SizedBox(height: 4),
          Text(_photoProblem!, style: muted),
        ],
        const SizedBox(height: 8),
        if (_photos.length < _maxPhotos)
          AuthorityKeyboardAction(
            onPressed: _picking || _saving ? null : _addPhoto,
            child: PsSecondaryButton(
              label: _picking ? 'Abrindo…' : 'Adicionar foto',
              icon: Icons.photo_camera_outlined,
              onPressed: _picking || _saving ? null : _addPhoto,
            ),
          )
        else
          Text('O pedido já tem $_maxPhotos fotos.', style: muted),
        const SizedBox(height: 12),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(
      authorityAuthStateProvider.select(
        (v) => v.asData?.value.session?.credentialKey,
      ),
      (previous, next) {
        _owner = next;
        if (previous != next) {
          setState(() {
            _photos = const [];
            _done = null;
            _photoProblem = null;
            _unconfirmed = null;
            _saving = false;
          });
        }
      },
    );
    ref.listen(authorityPositionProvider, (_, _) => _fillLocation());
    final session = ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    );
    _owner = session?.credentialKey;
    final allowed =
        session != null &&
        AuthorityMobileGates.pedirRemocao.permite(session.capabilities);
    return AuthorityScaffold(
      title: 'Pedir remoção',
      destination: AuthorityDestination.request,
      child: allowed
          ? (_done == null ? _form(context) : _result(context))
          : AuthorityPage(
              children: [
                PsEmptyState(
                  icon: Icons.lock_outline,
                  title: 'Acesso não permitido',
                  message:
                      'Sua credencial não pode pedir remoção. Fale com o '
                      'pátio.',
                  // Pelo endereço digitado, a tela não tem a barra de baixo.
                  action: ref.watch(authorityOfflineQueueProvider)
                      ? null
                      : _backHome(context),
                ),
              ],
            ),
    );
  }

  Widget _backHome(BuildContext context) {
    void home() => context.go('/authority');
    return AuthorityKeyboardAction(
      onPressed: home,
      child: PsSecondaryButton(label: 'Voltar para o início', onPressed: home),
    );
  }

  Widget _form(BuildContext context) {
    final c = context.psCores;
    final state = ref.watch(authorityRemovalsProvider);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final missing = _draft.missingLabels;
    final queue = ref.watch(authorityOfflineQueueProvider);
    // Na web o pedido só sai com internet; no app ele espera na fila.
    final submit = _saving || (offline && !queue) ? null : _submit;
    return AuthorityPage(
      children: [
        ...authorityNotices(ref, state),
        if (offline)
          AuthorityNotice(
            icon: Icons.wifi_off_outlined,
            message: queue
                ? 'Sem conexão. Pode pedir: o pedido fica no aparelho e vai '
                      'quando a internet voltar.'
                : 'Sem conexão. O pedido só sai com internet. O que você '
                      'escreveu fica nesta tela: quando a internet voltar, '
                      'toque em Pedir remoção.',
          ),
        if (_unconfirmed case final failure?)
          AuthorityNotice(message: _unconfirmedMessage(failure)),
        Text(
          'Informe os dados do veículo a ser removido.',
          style: TextStyle(fontSize: PsMedidas.letra16, color: c.textoMudo),
        ),
        const SizedBox(height: 12),
        _field(
          key: const Key('authority-plate'),
          controller: _plate,
          label: 'Placa do veículo',
          hint: 'ABC1D23',
          maxLength: 20,
          capitalization: TextCapitalization.characters,
        ),
        _field(
          key: const Key('authority-location'),
          controller: _location,
          label: 'Local do veículo',
          hint: 'Endereço ou ponto de referência',
          maxLength: 500,
          onTyped: () => _locationTyped = true,
        ),
        if (_locationHint(offline) case final hint?)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(
              hint,
              style: TextStyle(fontSize: PsMedidas.letra13, color: c.textoMudo),
            ),
          ),
        _field(
          key: const Key('authority-reason'),
          controller: _reason,
          label: 'Motivo (fundamento legal)',
          maxLength: 240,
          lines: 3,
        ),
        if (missing.isNotEmpty)
          AuthorityNotice(
            icon: Icons.info_outline,
            message:
                'Falta: ${missing.join(', ')}. Pode enviar assim mesmo; o '
                'pátio completa depois.',
          ),
        if (ref.watch(
          authorityAuthStateProvider.select(
            (value) => value.asData?.value.session?.canUploadPhotos == true,
          ),
        ))
          _photoSection(context),
        const SizedBox(height: 4),
        AuthorityKeyboardAction(
          onPressed: submit,
          child: PsPrimaryButton(
            label: !_saving
                ? 'Pedir remoção'
                : queue
                ? 'Guardando o pedido…'
                : _photos.isEmpty
                ? 'Enviando o pedido…'
                : 'Enviando o pedido e as fotos…',
            icon: Icons.local_shipping_outlined,
            onPressed: submit,
          ),
        ),
        const SizedBox(height: 8),
        Text(
          'O órgão é identificado pela sua credencial.',
          style: TextStyle(fontSize: PsMedidas.letra12, color: c.textoMudo),
        ),
      ],
    );
  }

  /// De onde veio o que está no local (só enquanto for o da posição).
  String? _locationHint(bool offline) {
    final position = ref.watch(authorityPositionProvider);
    if (_locationTyped ||
        position.suggestion == null ||
        _location.text != position.suggestion) {
      return null;
    }
    if (position.address != null) {
      return 'Preenchido pela posição do celular. Toque para corrigir.';
    }
    return offline
        ? 'Posição do celular guardada. O endereço aparece quando a internet '
              'voltar.'
        : 'Posição do celular encontrada. Toque para corrigir.';
  }

  static String _unconfirmedMessage(AuthoritySendFailure failure) =>
      switch (failure) {
        AuthoritySendFailure.rateLimited =>
          'O pedido não foi enviado: muitos pedidos em pouco tempo. Aguarde '
              'alguns minutos e toque de novo. O que você escreveu continua '
              'nesta tela.',
        AuthoritySendFailure.rejected =>
          'O pedido não foi aceito e nada foi registrado. Confira os dados e '
              'toque de novo.',
        AuthoritySendFailure.sessionEnded || AuthoritySendFailure.transient =>
          'Não houve confirmação do envio. O que você escreveu continua nesta '
              'tela. Confira a internet e toque de novo: sem mudar os dados, o '
              'pedido não se repete.',
      };

  Widget _field({
    required Key key,
    required TextEditingController controller,
    required String label,
    required int maxLength,
    String? hint,
    int lines = 1,
    TextCapitalization capitalization = TextCapitalization.sentences,
    VoidCallback? onTyped,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(
      key: key,
      controller: controller,
      maxLength: maxLength,
      maxLines: lines,
      textCapitalization: capitalization,
      onChanged: (_) => setState(() => onTyped?.call()),
      decoration: InputDecoration(
        labelText: label,
        hintText: hint,
        counterText: '',
      ),
    ),
  );

  Widget _result(BuildContext context) {
    final c = context.psCores;
    final done = _done!;
    final state = ref.watch(authorityRemovalsProvider);
    final queue = ref.watch(authorityOfflineQueueProvider);
    // Fora da fila e sem falha, o pedido já está no servidor (quando ele junta
    // a um pedido vivo, a lista mostra a chave do primeiro).
    final situation = state.items
        .where((item) => item.clientActionId == done.id)
        .map((item) => item.situation)
        .firstOrNull;
    final (icon, title, message) = switch (situation) {
      AuthorityRequestSituation.waiting => (
        Icons.schedule,
        AuthorityRequestSituation.waiting.labelFor(offlineQueue: queue),
        queue
            ? 'O pedido está guardado neste aparelho. Vai sozinho, uma vez '
                  'só, quando a conexão voltar.'
            : 'Não houve confirmação do envio. Peça de novo quando a internet '
                  'voltar.',
      ),
      AuthorityRequestSituation.failed => (
        Icons.error_outline,
        'O pedido não foi aceito',
        queue
            ? 'Nada foi registrado; o pedido continua no aparelho, em "Meus '
                  'pedidos".'
            : 'Nada foi registrado. Confira os dados e peça de novo.',
      ),
      _ => (
        Icons.check_circle_outline,
        'Pedido enviado',
        queue
            ? 'O servidor recebeu o pedido. Quando o pátio abrir o '
                  'atendimento, a situação muda para Recebido.'
            : 'O seu pedido chegou. Quando o pátio abrir o atendimento, a '
                  'situação muda para Recebido.',
      ),
    };
    final missing = done.draft.missingLabels;
    final pendingPhotos = state.pendingPhotos[done.id] ?? 0;
    void another() {
      setState(() => _done = null);
      _fillLocation();
    }

    return AuthorityPage(
      children: [
        ...authorityNotices(ref, state),
        PsEmptyState(icon: icon, title: title, message: message),
        PsCard(
          padding: const EdgeInsets.all(14),
          child: Text(
            [
              'Placa: ${_shown(done.draft.plate)}',
              'Local: ${_shown(done.draft.location)}',
              'Motivo: ${_shown(done.draft.reason)}',
              if (missing.isNotEmpty) 'Falta: ${missing.join(', ')}',
            ].join('\n'),
            style: TextStyle(fontSize: PsMedidas.letra16, color: c.texto),
          ),
        ),
        if (done.photosNotSaved > 0) ...[
          const SizedBox(height: 8),
          AuthorityNotice(
            icon: Icons.warning_amber,
            message: done.photosNotSaved == 1
                ? '1 foto não foi incluída no pedido.'
                : '${done.photosNotSaved} fotos não foram incluídas no pedido.',
          ),
        ],
        if (done.photos > 0) ...[
          const SizedBox(height: 8),
          if (pendingPhotos > 0)
            AuthorityNotice(
              icon: Icons.schedule,
              message: authorityPendingPhotosMessage(pendingPhotos),
            )
          else
            Text(
              done.photos == 1
                  ? '1 foto enviada.'
                  : '${done.photos} fotos enviadas.',
              style: TextStyle(fontSize: PsMedidas.letra14, color: c.textoMudo),
            ),
        ],
        const SizedBox(height: 16),
        AuthorityKeyboardAction(
          onPressed: another,
          child: PsPrimaryButton(
            label: 'Pedir outra',
            icon: Icons.add,
            onPressed: another,
          ),
        ),
        const SizedBox(height: 8),
        _backHome(context),
      ],
    );
  }

  static String _shown(String value) =>
      value.trim().isEmpty ? 'não informado' : value.trim();
}
