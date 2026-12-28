from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth.hashers import check_password
from django.core.cache import cache
from django.core import mail
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from authentication.models import (
    PasswordAuthentication,
    PasswordAuthenticationData,
    PasswordResetToken,
)
from organizations.models import Organization
from users.models import Role, User, UserInvite


class PasswordResetTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        organization = Organization.objects.create(name="Reset Org")
        self.user = User.objects.create(
            organization=organization,
            name="Reset User",
            email="reset@example.com",
            role=Role.RESIDENT,
        )
        PasswordAuthentication.create(
            user=self.user,
            auth_data=PasswordAuthenticationData(
                name="", email=self.user.email, auth_id="Original-password-2026"
            ),
        )

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
    def test_email_contains_link_without_password(self):
        response = self.client.post(
            reverse("password_reset"), {"email": self.user.email}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn("/reset-password#userId=", mail.outbox[0].body)
        self.assertIn("account associated with reset@example.com", mail.outbox[0].body)
        self.assertIn(
            "forwarding this email to treeckle@googlegroups.com", mail.outbox[0].body
        )
        self.assertIn(
            "account associated with reset@example.com",
            mail.outbox[0].alternatives[0][0],
        )
        self.assertIn(
            "forwarding this email to treeckle@googlegroups.com",
            mail.outbox[0].alternatives[0][0],
        )
        self.assertNotIn("Original-password-2026", mail.outbox[0].body)

    @patch("authentication.serializers.send_password_reset_email")
    def test_request_keeps_password_until_valid_single_use_confirmation(
        self, send_email
    ):
        response = self.client.post(
            reverse("password_reset"), {"email": self.user.email}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        password_auth = PasswordAuthentication.objects.get(user=self.user)
        self.assertTrue(check_password("Original-password-2026", password_auth.auth_id))
        token = send_email.call_args.kwargs["token"]
        payload = {
            "userId": self.user.id,
            "token": token,
            "password": "Replacement-password-2026",
        }
        self.assertEqual(
            self.client.post(
                reverse("password_reset_confirm"), payload, format="json"
            ).status_code,
            200,
        )
        password_auth.refresh_from_db()
        self.assertTrue(check_password(payload["password"], password_auth.auth_id))
        self.assertFalse(PasswordResetToken.objects.filter(user=self.user).exists())
        self.assertEqual(
            self.client.post(
                reverse("password_reset_confirm"), payload, format="json"
            ).status_code,
            401,
        )

    @patch("authentication.serializers.send_password_reset_email")
    def test_unknown_and_federated_only_accounts_get_generic_response(self, send_email):
        password_response = self.client.post(
            reverse("password_reset"), {"email": self.user.email}, format="json"
        )
        PasswordAuthentication.objects.filter(user=self.user).delete()
        federated_response = self.client.post(
            reverse("password_reset"), {"email": self.user.email}, format="json"
        )
        unknown_response = self.client.post(
            reverse("password_reset"), {"email": "unknown@example.com"}, format="json"
        )
        self.assertEqual(password_response.json(), federated_response.json())
        self.assertEqual(password_response.json(), unknown_response.json())
        self.assertEqual(send_email.call_count, 1)

    @patch(
        "authentication.serializers.send_password_reset_email",
        side_effect=RuntimeError("mail down"),
    )
    def test_mail_failure_does_not_reveal_account_or_leave_unusable_link(
        self, send_email
    ):
        with self.assertLogs("authentication.serializers", level="ERROR"):
            response = self.client.post(
                reverse("password_reset"), {"email": self.user.email}, format="json"
            )
        unknown = self.client.post(
            reverse("password_reset"), {"email": "unknown@example.com"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), unknown.json())
        self.assertFalse(PasswordResetToken.objects.filter(user=self.user).exists())

    @patch("authentication.serializers.send_password_reset_email")
    def test_expired_token_cannot_change_password(self, send_email):
        self.client.post(
            reverse("password_reset"), {"email": self.user.email}, format="json"
        )
        token = send_email.call_args.kwargs["token"]
        PasswordResetToken.objects.filter(user=self.user).update(
            expires_at=timezone.now() - timedelta(seconds=1)
        )
        response = self.client.post(
            reverse("password_reset_confirm"),
            {
                "userId": self.user.id,
                "token": token,
                "password": "Replacement-password-2026",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 401)
        self.assertTrue(
            check_password(
                "Original-password-2026",
                PasswordAuthentication.objects.get(user=self.user).auth_id,
            )
        )

    @patch("authentication.serializers.send_password_reset_email")
    def test_request_limit_does_not_block_confirming_a_valid_link(self, send_email):
        for _ in range(5):
            response = self.client.post(
                reverse("password_reset"), {"email": self.user.email}, format="json"
            )
            self.assertEqual(response.status_code, 200)
        self.assertEqual(
            self.client.post(
                reverse("password_reset"), {"email": self.user.email}, format="json"
            ).status_code,
            429,
        )
        response = self.client.post(
            reverse("password_reset_confirm"),
            {
                "userId": self.user.id,
                "token": send_email.call_args.kwargs["token"],
                "password": "Replacement-password-2026",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 200)


class InvitationAcceptanceTests(TestCase):
    password = "A-strong-password-2026"

    def setUp(self):
        self.client = APIClient()
        self.organization = Organization.objects.create(name="Invitation Org")

    def create_invite(self, role=Role.ADMIN):
        return UserInvite.create_with_token(
            organization=self.organization,
            email="new-admin@example.com",
            role=role,
        )

    def accept(self, invite, token):
        return self.client.post(
            reverse("invitation_acceptance", kwargs={"invite_id": invite.id}),
            {"name": "New Admin", "password": self.password, "token": token},
            format="json",
        )

    def details(self, invite, token):
        return self.client.post(
            reverse("invitation_details", kwargs={"invite_id": invite.id}),
            {"token": token},
            format="json",
        )

    def test_valid_token_shows_email_to_the_sign_up_modal(self):
        invite, token = self.create_invite()

        response = self.details(invite, token)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"email": invite.email})
        self.assertEqual(self.details(invite, "wrong-token").status_code, 401)

    def test_email_alone_can_no_longer_claim_an_invitation(self):
        invite, _ = self.create_invite()

        response = self.client.post(
            reverse("password_login"),
            {"email": invite.email, "password": self.password},
            format="json",
        )

        self.assertEqual(response.status_code, 401)
        self.assertFalse(User.objects.filter(email__iexact=invite.email).exists())
        self.assertTrue(UserInvite.objects.filter(id=invite.id).exists())

    def test_existing_user_can_log_in_without_a_name(self):
        user = User.objects.create(
            organization=self.organization,
            name="Existing User",
            email="existing@example.test",
            role=Role.RESIDENT,
        )
        PasswordAuthentication.create(
            user=user,
            auth_data=PasswordAuthenticationData(
                name="", email=user.email, auth_id=self.password
            ),
        )

        response = self.client.post(
            reverse("password_login"),
            {"email": user.email, "password": self.password},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user"]["email"], user.email)

    def test_password_login_cannot_set_password_for_existing_account(self):
        user = User.objects.create(
            organization=self.organization,
            name="Existing User",
            email="existing@example.test",
            role=Role.RESIDENT,
        )

        response = self.client.post(
            reverse("password_login"),
            {"email": user.email, "password": self.password},
            format="json",
        )

        self.assertEqual(response.status_code, 401)
        self.assertFalse(PasswordAuthentication.objects.filter(user=user).exists())

    def test_valid_token_creates_user_with_invited_role_once(self):
        invite, token = self.create_invite()

        response = self.accept(invite, token)

        self.assertEqual(response.status_code, 200)
        user = User.objects.get(email=invite.email)
        self.assertEqual(user.organization, self.organization)
        self.assertEqual(user.role, Role.ADMIN)
        self.assertFalse(UserInvite.objects.filter(id=invite.id).exists())
        self.assertIn("tokens", response.json())

        response = self.accept(invite, token)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.details(invite, token).status_code, 401)

    def test_invalid_or_expired_token_does_not_create_an_account(self):
        invite, token = self.create_invite()

        response = self.accept(invite, "not-the-invitation-token")
        self.assertEqual(response.status_code, 401)
        self.assertFalse(User.objects.filter(email__iexact=invite.email).exists())

        invite.expires_at = timezone.now() - timedelta(seconds=1)
        invite.save(update_fields=["expires_at"])
        response = self.accept(invite, token)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.details(invite, token).status_code, 401)
        self.assertTrue(UserInvite.objects.filter(id=invite.id).exists())
