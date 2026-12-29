import 'package:flutter/material.dart';

import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../shared/ui/ps_fotos.dart';
import '../data/work_order_removal_photos_api.dart';

/// Quem vê as fotos da autoridade no app: o guincheiro (papel de campo e as
/// duas chaves). A atribuição da OS quem confere é o servidor.
bool canSeeAuthorityRemovalPhotos(BootstrapSession session) {
  final roles = {session.user.tenantRole, ...session.user.tenantRoles};
  return (roles.contains('technician') || roles.contains('field_technician')) &&
      session.permissions.contains('work_orders:read') &&
      session.permissions.contains('mobile:tow:access');
}

/// As fotos que a autoridade mandou no pedido desta OS.
class WorkOrderRemovalPhotos extends StatefulWidget {
  const WorkOrderRemovalPhotos({
    required this.api,
    required this.workOrderId,
    super.key,
  });

  final WorkOrderRemovalPhotosApi api;

  /// O id da OS no servidor.
  final String workOrderId;

  @override
  State<WorkOrderRemovalPhotos> createState() => _WorkOrderRemovalPhotosState();
}

class _WorkOrderRemovalPhotosState extends State<WorkOrderRemovalPhotos> {
  final _gallery = GlobalKey<PsPhotoGalleryState>();

  Future<void> _openPhoto(PsPhoto photo) async =>
      _gallery.currentState?.open(photo);

  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.centerLeft,
    child: PsPhotoGallery(
      key: _gallery,
      load: () => widget.api.photoRefs(widget.workOrderId),
      fetch: (photoRef) => widget.api.photoBytes(widget.workOrderId, photoRef),
      emptyMessage: 'Esta OS não tem fotos de pedido de autoridade.',
      deniedMessage:
          'Acesso não permitido: as fotos aparecem só para quem está com a OS.',
      thumb: (photo, number) => PsPhotoThumb(
        bytes: photo.bytes,
        label: 'Abrir a foto $number',
        onTap: () => _openPhoto(photo),
      ),
    ),
  );
}
