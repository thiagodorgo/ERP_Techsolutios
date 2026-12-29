import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../shared/ui/ps_componentes.dart';
import '../../../shared/ui/ps_fotos.dart';
import '../state/authority_auth_notifier.dart';

/// As fotos que ESTA credencial mandou num pedido (dono, 27/12: veem a triagem,
/// o guincheiro que vai buscar e a autoridade que enviou).
class AuthorityRemovalPhotos extends ConsumerStatefulWidget {
  const AuthorityRemovalPhotos({required this.photoTargetRef, super.key});

  final String photoTargetRef;

  @override
  ConsumerState<AuthorityRemovalPhotos> createState() =>
      _AuthorityRemovalPhotosState();
}

class _AuthorityRemovalPhotosState
    extends ConsumerState<AuthorityRemovalPhotos> {
  final _gallery = GlobalKey<PsPhotoGalleryState>();
  bool _shown = false;

  /// De quem são as fotos abertas.
  String? _owner;

  Future<void> _openPhoto(PsPhoto photo) async =>
      _gallery.currentState?.open(photo);

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    );
    if (session == null) return const SizedBox.shrink();
    if (_owner != session.credentialKey) {
      _owner = session.credentialKey;
      _shown = false;
    }
    final repository = ref.read(authorityRepositoryProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 8),
        PsSecondaryButton(
          label: _shown ? 'Esconder fotos' : 'Ver fotos',
          icon: Icons.photo_library_outlined,
          onPressed: () => setState(() => _shown = !_shown),
        ),
        if (_shown) ...[
          const SizedBox(height: 8),
          PsPhotoGallery(
            key: _gallery,
            load: () =>
                repository.photoRefs(session.token, widget.photoTargetRef),
            fetch: (photoRef) => repository.photoBytes(
              session.token,
              widget.photoTargetRef,
              photoRef,
            ),
            emptyMessage: 'Este pedido não tem fotos no pátio.',
            deniedMessage:
                'Acesso não permitido às fotos deste pedido. Entre de novo ou '
                'fale com o pátio.',
            thumb: (photo, number) => PsPhotoThumb(
              bytes: photo.bytes,
              label: 'Abrir a foto $number',
              onTap: () => _openPhoto(photo),
            ),
          ),
        ],
      ],
    );
  }
}
