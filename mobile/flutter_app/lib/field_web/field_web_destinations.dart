import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'field_web_access.dart';
import 'field_web_tow_destination.dart';
import 'field_web_yard_destination.dart';

typedef FieldWebDestination =
    Widget Function(
      Dio client,
      FieldWebAccess access,
      bool Function() isOnline,
    );

/// Operação de cada perfil. Quem abre a porta é o acesso do servidor.
final fieldTowWebDestinationProvider = Provider<FieldWebDestination?>(
  (_) =>
      (client, access, _) =>
          FieldWebTowDestination(client: client, access: access),
);
final fieldYardWebDestinationProvider = Provider<FieldWebDestination?>(
  (_) =>
      (client, access, isOnline) => FieldWebYardDestination(
        client: client,
        access: access,
        isOnline: isOnline,
      ),
);
