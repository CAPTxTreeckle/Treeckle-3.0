from datetime import timedelta

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from authentication.models import PasswordAuthentication, PasswordAuthenticationData
from organizations.models import Organization
from users.models import Role, User, UserInvite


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
