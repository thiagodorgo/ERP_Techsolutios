import 'package:dio/dio.dart';

import '../network/http_client.dart';

final class PersonalDataProgress {
  const PersonalDataProgress._(this.missingFields, this.deadline, this.blocked);

  final List<String> missingFields;
  final DateTime? deadline;
  final bool blocked;

  factory PersonalDataProgress._fromJson(Object? json) {
    if (json case {
      'falta': final List fields,
      'prazoEm': final rawDeadline,
      'bloqueado': final bool blocked,
    }) {
      final deadline = rawDeadline is String
          ? DateTime.tryParse(rawDeadline)
          : null;
      if ((rawDeadline == null || deadline != null) &&
          fields.every((field) => field is String)) {
        return PersonalDataProgress._(
          List<String>.unmodifiable(fields),
          deadline,
          blocked,
        );
      }
    }
    throw const FormatException('Progresso dos dados pessoais inválido.');
  }
}

/// Sessão emitida pelo PATCH. O coordenador aplica os dados à sessão vigente,
/// que já tem a identidade, o identificador de sessão e o token de renovação.
final class PersonalDataIssuedSession {
  const PersonalDataIssuedSession._({
    required this.accessToken,
    required this.expiresIn,
    required this.roles,
    required this.permissions,
    required this.mustChangePassword,
  });

  final String accessToken;
  final int expiresIn;
  final List<String> roles;
  final List<String> permissions;
  final bool mustChangePassword;

  factory PersonalDataIssuedSession._fromJson(Object? json) {
    if (json
        case {
          'accessToken': final String token,
          'expiresIn': final int expiresIn,
          'roles': final List roles,
          'permissions': final List permissions,
          'must_change_password': final bool mustChangePassword,
        }
        when token.trim().isNotEmpty &&
            expiresIn > 0 &&
            roles.every((role) => role is String) &&
            permissions.every((permission) => permission is String)) {
      return PersonalDataIssuedSession._(
        accessToken: token,
        expiresIn: expiresIn,
        roles: List<String>.unmodifiable(roles),
        permissions: List<String>.unmodifiable(permissions),
        mustChangePassword: mustChangePassword,
      );
    }
    throw const FormatException('Sessão inválida ao completar dados pessoais.');
  }
}

sealed class PersonalDataSaveResult {
  const PersonalDataSaveResult(this.progress);

  final PersonalDataProgress progress;
}

final class PersonalDataPartial extends PersonalDataSaveResult {
  const PersonalDataPartial(super.progress);
}

final class PersonalDataCompleted extends PersonalDataSaveResult {
  const PersonalDataCompleted(super.progress, this.session);

  final PersonalDataIssuedSession session;
}

enum PersonalDataFailure {
  cpfAlreadyUsed,
  invalidCpf,
  invalidData,
  emailMismatch,
  notPending,
}

final class PersonalDataValidationError implements Exception {
  const PersonalDataValidationError(this.failure);

  final PersonalDataFailure failure;
}

/// O caminho da complementação: o único que sai com a sessão restrita.
const kPersonalDataCompletionPath = '/api/v1/users/me/personal-data';

/// Recebe o Dio de `sessionHttpClient` fornecido pelo chamador autenticado.
/// A troca de sessão fica a cargo do coordenador que recebe o resultado.
final class PersonalDataCompletionClient {
  const PersonalDataCompletionClient(this._client);

  final Dio _client;

  static const _path = kPersonalDataCompletionPath;

  Future<PersonalDataSaveResult> save({
    String? cpf,
    String? phone,
    String? name,
    String? email,
  }) async {
    final Response<Object?> response;
    try {
      response = await _client.patch<Object?>(
        _path,
        data: {'cpf': ?cpf, 'phone': ?phone, 'name': ?name, 'email': ?email},
      );
    } on DioException catch (error) {
      final failure = _validationFailure(error.response);
      if (failure != null) throw PersonalDataValidationError(failure);
      throw mapDioError(error);
    }

    if (response.data case {'data': final Map data}) {
      if (data['completed'] case final bool completed) {
        final progress = PersonalDataProgress._fromJson(data['personalData']);
        if (!completed) return PersonalDataPartial(progress);
        return PersonalDataCompleted(
          progress,
          PersonalDataIssuedSession._fromJson(data['session']),
        );
      }
    }
    throw const FormatException('Resposta de dados pessoais inválida.');
  }

  static PersonalDataFailure? _validationFailure(Response<Object?>? response) {
    if (response?.data case {'error': final Map error}) {
      return switch ((response?.statusCode, error['reason'] ?? error['code'])) {
        (409, 'cpf_already_used') => PersonalDataFailure.cpfAlreadyUsed,
        (422, 'cpf_invalido') => PersonalDataFailure.invalidCpf,
        (422, 'invalid_personal_data') => PersonalDataFailure.invalidData,
        (422, 'email_confirmation_mismatch') =>
          PersonalDataFailure.emailMismatch,
        (409, 'personal_data_not_pending') => PersonalDataFailure.notPending,
        _ => null,
      };
    }
    return null;
  }
}
