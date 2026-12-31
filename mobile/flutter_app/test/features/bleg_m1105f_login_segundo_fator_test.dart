import 'dart:async';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/second_factor_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

DioException _loginFailure(String code, {int status = 401}) {
  final request = RequestOptions(path: '/api/v1/auth/login');
  return DioException(
    requestOptions: request,
    type: DioExceptionType.badResponse,
    response: Response<Map<String, Object?>>(
      requestOptions: request,
      statusCode: status,
      data: {
        'error': {
          'code': code,
          'challenge_token': 'passe-sentinela-nao-persistir',
          'challenge_expires_in': 300,
          if (code == 'MFA_REQUIRED') 'methods': ['totp', 'recovery_code'],
        },
      },
    ),
  );
}

void main() {
  test(
    'T-F1 mapeia MFA_REQUIRED antes do 401 genérico e conserva o passe só no erro tipado',
    () {
      final error = mapLoginError(_loginFailure('MFA_REQUIRED'));

      expect(error, isA<SecondFactorRequiredError>());
      final challenge = (error as SecondFactorRequiredError).challenge;
      expect(challenge.token, 'passe-sentinela-nao-persistir');
      expect(challenge.purpose, SecondFactorPurpose.verify);
      expect(challenge.expiresIn, const Duration(minutes: 5));
      expect(error.safeMessage.toLowerCase().contains('credenciais'), isFalse);
    },
  );

  test(
    'T-F2 mapeia MFA_ENROLLMENT_REQUIRED para orientação, nunca para sessão autenticada',
    () {
      final error = mapLoginError(_loginFailure('MFA_ENROLLMENT_REQUIRED'));

      expect(error, isA<SecondFactorEnrollmentRequiredError>());
      final challenge =
          (error as SecondFactorEnrollmentRequiredError).challenge;
      expect(challenge.purpose, SecondFactorPurpose.enroll);
      expect(error.safeMessage, contains('portal web'));

      final state = AuthState.awaitingSecondFactor(challenge);
      expect(state.status, AuthStatus.secondFactorRequired);
      expect(state.isAuthenticated, isFalse);
      expect(state.session, isNull);
      expect(state.secondFactorChallenge?.token, challenge.token);
    },
  );

  testWidgets(
    'T-F3 tela de confirmação fica fechada nas demais rotas e alterna recuperação',
    (tester) async {
      final challenge = SecondFactorChallenge(
        token: 'passe-sentinela-nao-persistir',
        purpose: SecondFactorPurpose.verify,
        expiresIn: const Duration(minutes: 5),
      );
      String? submitted;
      var wentBack = false;

      await tester.pumpWidget(
        MaterialApp(
          home: SecondFactorScreen(
            challenge: challenge,
            onSubmit: (code) async => submitted = code,
            onBack: () => wentBack = true,
          ),
        ),
      );

      expect(find.text('Confirme que é você'), findsOneWidget);
      expect(find.text('Usar um código de recuperação'), findsOneWidget);
      await tester.tap(find.text('Usar um código de recuperação'));
      await tester.pump();
      await tester.enterText(
        find.byType(TextField),
        'AAAA-BBBB-CCCC-DDDD-EEEE',
      );
      await tester.tap(find.text('Confirmar'));
      await tester.pump();
      expect(submitted, 'AAAA-BBBB-CCCC-DDDD-EEEE');
      await tester.tap(find.text('Voltar ao login'));
      expect(wentBack, isTrue);
    },
  );

  testWidgets(
    'T-F3b "Voltar ao login" espera a confirmação em curso e volta a valer '
    'quando ela termina',
    (tester) async {
      final gravando = Completer<void>();
      var voltas = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: SecondFactorScreen(
            challenge: SecondFactorChallenge(
              token: 'passe-sentinela-nao-persistir',
              purpose: SecondFactorPurpose.verify,
              expiresIn: const Duration(minutes: 5),
            ),
            onSubmit: (_) => gravando.future,
            onBack: () => voltas++,
          ),
        ),
      );
      await tester.enterText(find.byType(TextField), '123456');
      await tester.tap(find.text('Confirmar'));
      await tester.pump();
      expect(find.text('Confirmando…'), findsOneWidget);
      await tester.tap(find.text('Voltar ao login'));
      expect(voltas, 0);

      gravando.complete();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Voltar ao login'));
      expect(voltas, 1);
    },
  );

  testWidgets(
    'T-F4 cadastro exigido orienta o portal e não oferece cadastro nem grava segredo',
    (tester) async {
      final challenge = SecondFactorChallenge(
        token: 'passe-sentinela-nao-persistir',
        purpose: SecondFactorPurpose.enroll,
        expiresIn: const Duration(minutes: 5),
      );

      await tester.pumpWidget(
        MaterialApp(
          home: SecondFactorScreen(
            challenge: challenge,
            onSubmit: (_) async => fail('cadastro não confirma código no app'),
            onBack: () {},
          ),
        ),
      );

      expect(find.text('Proteja sua conta'), findsOneWidget);
      expect(find.textContaining('portal web'), findsOneWidget);
      expect(find.text('Confirmar'), findsNothing);
      expect(find.textContaining('passe-sentinela'), findsNothing);
    },
  );
}
