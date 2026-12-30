import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../shared/ui/ps_componentes.dart';
import '../../../shared/ui/ps_fotos.dart';
import '../../authority_web/authority_web_auth_notifier.dart';
import '../data/authority_repository.dart';
import '../domain/authority_session.dart';
import '../state/authority_auth_notifier.dart';
import 'authority_layout.dart';

/// As fotos que ESTA credencial mandou num pedido (dono, 27/12: veem a triagem,
/// o guincheiro que vai buscar e a autoridade que enviou).
class AuthorityRemovalPhotos extends ConsumerStatefulWidget {
  const AuthorityRemovalPhotos({
    required this.photoTargetRef,
    this.inline = false,
    super.key,
  });

  final String photoTargetRef;
  final bool inline;

  @override
  ConsumerState<AuthorityRemovalPhotos> createState() =>
      _AuthorityRemovalPhotosState();
}

class _AuthorityRemovalPhotosState
    extends ConsumerState<AuthorityRemovalPhotos> {
  var _gallery = GlobalKey<PsPhotoGalleryState>();
  bool _shown = false;

  /// De quem são as fotos abertas.
  AuthoritySession? _owner;

  Future<void> _openPhoto(PsPhoto photo) async =>
      _gallery.currentState?.open(photo);

  void _toggle() => setState(() => _shown = !_shown);

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    );
    if (session == null) return const SizedBox.shrink();
    if (!identical(_owner, session)) {
      _owner = session;
      _gallery = GlobalKey<PsPhotoGalleryState>();
      _shown = false;
    }
    final repository = ref.read(authorityRepositoryProvider);
    final auth = ref.read(authorityAuthStateProvider.notifier);
    Future<T> readPhoto<T>(Future<T> Function() read) async {
      try {
        return await read();
      } on AuthorityPhotoSessionEnded {
        if (auth is AuthorityWebAuthNotifier) {
          await auth.expireSession(expected: session);
        }
        rethrow;
      }
    }

    final gallery = PsPhotoGallery(
      key: _gallery,
      load: () => readPhoto(
        () => repository.photoRefs(session.token, widget.photoTargetRef),
      ),
      fetch: (photoRef) => readPhoto(
        () => repository.photoBytes(
          session.token,
          widget.photoTargetRef,
          photoRef,
        ),
      ),
      emptyMessage: 'Este pedido não tem fotos no pátio.',
      deniedMessage:
          'Acesso não permitido às fotos deste pedido. Entre de novo ou '
          'fale com o pátio.',
      thumb: (photo, number) {
        void open() => _openPhoto(photo);
        final thumb = PsPhotoThumb(
          bytes: photo.bytes,
          label: 'Abrir a foto $number',
          onTap: open,
        );
        return widget.inline
            ? AuthorityKeyboardAction(onPressed: open, child: thumb)
            : thumb;
      },
    );
    if (widget.inline) {
      final scroll = ScrollConfiguration.of(context);
      return Padding(
        padding: const EdgeInsets.only(top: 8),
        child: ScrollConfiguration(
          behavior: scroll.copyWith(
            dragDevices: {...scroll.dragDevices, PointerDeviceKind.mouse},
          ),
          child: gallery,
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 8),
        AuthorityKeyboardAction(
          onPressed: _toggle,
          child: PsSecondaryButton(
            label: _shown ? 'Esconder fotos' : 'Ver fotos',
            icon: Icons.photo_library_outlined,
            onPressed: _toggle,
          ),
        ),
        if (_shown) ...[const SizedBox(height: 8), gallery],
      ],
    );
  }
}
