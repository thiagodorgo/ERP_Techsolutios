import '../domain/authority_removal.dart';

typedef AuthorityPhotoSender =
    Future<String> Function(
      String photoTargetRef,
      String photoClientActionId,
      AuthorityRemovalPhotoInput photo,
    );

bool authorityPhotoStored(String status) => status == 'stored';
