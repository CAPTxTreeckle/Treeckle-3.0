import os
import logging
import requests

from django.db import transaction
from django.contrib.auth.hashers import make_password
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.utils.crypto import constant_time_compare
from django.utils.timezone import now
from datetime import timedelta

from rest_framework import serializers, exceptions

from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.settings import api_settings


from treeckle.common.constants import (
    NAME,
    EMAIL,
    USER_ID,
    REFRESH,
    TOKEN_ID,
    ACCESS_TOKEN,
    PASSWORD,
    USER,
    TOKENS,
)
from treeckle.common.exceptions import InternalServerError, BadRequest
from users.models import User, UserInvite
from users.logic import requester_to_json, get_users
from email_service.logic import send_password_reset_email
from .logic import get_authenticated_data

from .models import (
    AuthenticationData,
    GoogleAuthenticationData,
    FacebookAuthenticationData,
    OpenIdAuthenticationData,
    PasswordAuthentication,
    PasswordAuthenticationData,
    PasswordResetToken,
)

logger = logging.getLogger(__name__)


class GoogleAuthenticationSerializer(serializers.Serializer):
    token_id = serializers.CharField()

    def validate(self, attrs):
        token_id = attrs[TOKEN_ID]

        params = {"id_token": token_id}

        response = requests.get(
            url="https://oauth2.googleapis.com/tokeninfo",
            params=params,
        )
        response_data = response.json()

        name = response_data.get("name")
        email = response_data.get("email")
        auth_id = response_data.get("sub")

        if not all((name, email, auth_id)):
            raise BadRequest(
                detail="Invalid google token.",
                code="fail_google_token_verification",
            )

        auth_data = GoogleAuthenticationData(
            name=name,
            email=email,
            auth_id=auth_id,
            profile_image=response_data.get("picture", ""),
        )

        return auth_data


FACEBOOK_APP_ID = os.getenv("FACEBOOK_APP_ID")
FACEBOOK_APP_SECRET = os.getenv("FACEBOOK_APP_SECRET")
VALID_SCOPES = {"email", "public_profile"}


class FacebookAuthenticationSerializer(serializers.Serializer):
    access_token = serializers.CharField()

    def verify_access_token(self, access_token: str):
        params = {
            "input_token": access_token,
            "access_token": f"{FACEBOOK_APP_ID}|{FACEBOOK_APP_SECRET}",
        }

        response = requests.get(
            url="https://graph.facebook.com/v11.0/debug_token",
            params=params,
        )

        response_data = response.json()

        data = response_data.get("data")

        if data is None:
            try:
                error_message = response_data.get("error").get("message")

                if not error_message:
                    raise Exception()
            except Exception:
                raise BadRequest(
                    detail="Invalid facebook token.",
                    code="fail_facebook_token_verification",
                )

            raise InternalServerError(
                detail=error_message, code="fail_facebook_token_verification"
            )

        app_id = data.get("app_id")
        is_valid = data.get("is_valid")
        scopes = set(data.get("scopes", []))

        if app_id != FACEBOOK_APP_ID or not is_valid or scopes != VALID_SCOPES:
            raise BadRequest(
                detail="Invalid facebook token.",
                code="fail_facebook_token_verification",
            )

    def validate(self, attrs):
        access_token = attrs[ACCESS_TOKEN]

        self.verify_access_token(access_token)

        params = {
            "fields": "id,name,email,picture.width(512).height(512)",
            "access_token": access_token,
        }

        response = requests.get(
            url="https://graph.facebook.com/v11.0/me",
            params=params,
        )
        response_data = response.json()

        try:
            profile_image = response_data.get("picture").get("data").get("url")
        except Exception:
            profile_image = ""

        auth_data = FacebookAuthenticationData(
            name=response_data.get("name"),
            email=response_data.get("email"),
            auth_id=response_data.get("id"),
            profile_image=profile_image,
        )

        return auth_data


class PasswordAuthenticationSerializer(serializers.Serializer):
    password = serializers.CharField()

    def validate(self, attrs):
        password = attrs[PASSWORD]

        auth_data = PasswordAuthenticationData(
            name="",
            email="",
            auth_id=password,
        )

        return auth_data


class BaseAuthenticationSerializer(serializers.Serializer):
    default_error_messages = {"invalid_user": "Invalid user."}

    def raise_invalid_user(self):
        authentication_failed_exception = exceptions.AuthenticationFailed(
            detail=self.error_messages.get("invalid_user"),
            code="invalid_user",
        )
        raise authentication_failed_exception

    def authenticate(self, auth_data: AuthenticationData) -> dict:
        authenticated_user = auth_data.authenticate()

        if authenticated_user is None:
            self.raise_invalid_user()

        authenticated_user.last_login = now()
        authenticated_user.save()

        return get_authenticated_data(user=authenticated_user)


class GoogleLoginSerializer(
    GoogleAuthenticationSerializer, BaseAuthenticationSerializer
):
    def validate(self, attrs):
        try:
            auth_data = super().validate(attrs)
        except BadRequest:
            self.raise_invalid_user()

        return self.authenticate(auth_data)


class FacebookLoginSerializer(
    FacebookAuthenticationSerializer, BaseAuthenticationSerializer
):
    def validate(self, attrs):
        try:
            auth_data = super().validate(attrs)
        except BadRequest:
            self.raise_invalid_user()

        return self.authenticate(auth_data)


class OpenIdLoginSerializer(BaseAuthenticationSerializer):
    name = serializers.CharField()
    email = serializers.EmailField()
    user_id = serializers.CharField()

    def validate(self, attrs):
        name = attrs[NAME]
        email = attrs[EMAIL]
        user_id = attrs[USER_ID]

        email_domain = email[email.rfind("@") + 1 :]
        nusnet_email = f"{user_id}@{email_domain}".lower()

        auth_data = OpenIdAuthenticationData(
            name=name, email=nusnet_email, auth_id=user_id
        )

        return self.authenticate(auth_data)


class PasswordLoginSerializer(
    PasswordAuthenticationSerializer, BaseAuthenticationSerializer
):
    email = serializers.EmailField()

    def validate(self, attrs):
        email = attrs[EMAIL]

        auth_data = super().validate(attrs)
        auth_data.email = email

        return self.authenticate(auth_data)


def get_valid_invitation(invite_id: int, token: str, lock: bool = False) -> UserInvite:
    invites = UserInvite.objects.select_related("organization")
    if lock:
        invites = invites.select_for_update()

    try:
        invite = invites.get(id=invite_id)
    except UserInvite.DoesNotExist:
        invite = None

    if (
        invite is None
        or invite.is_expired()
        or not constant_time_compare(UserInvite.hash_token(token), invite.token_hash)
        or User.objects.filter(email__iexact=invite.email).exists()
    ):
        raise exceptions.AuthenticationFailed(
            detail="Invitation is invalid or has expired.",
            code="invalid_invitation",
        )

    return invite


class InvitationDetailsSerializer(serializers.Serializer):
    token = serializers.CharField(write_only=True, max_length=128)

    def validate(self, attrs):
        invite = get_valid_invitation(self.context["invite_id"], attrs["token"])
        return {EMAIL: invite.email}


class InvitationAcceptanceSerializer(PasswordAuthenticationSerializer):
    """Create a password account only after verifying a one-time invite token."""

    name = serializers.CharField()
    token = serializers.CharField(write_only=True, max_length=128)

    @transaction.atomic
    def validate(self, attrs):
        invite = get_valid_invitation(
            self.context["invite_id"], attrs["token"], lock=True
        )

        auth_data = PasswordAuthenticationData(
            name=attrs[NAME], email=invite.email, auth_id=attrs[PASSWORD]
        )
        user = User.objects.create(
            organization=invite.organization,
            name=auth_data.name,
            email=invite.email,
            role=invite.role,
        )

        # This performs the existing password-strength validation and hashes it.
        password_authentication = PasswordAuthentication.create(
            user=user, auth_data=auth_data, check_alt_methods=False
        )
        if password_authentication is None:
            raise InternalServerError("Could not create password authentication.")

        invite.delete()
        user.last_login = now()
        user.save(update_fields=["last_login"])
        return get_authenticated_data(user=user)


class AccessTokenRefreshSerializer(
    TokenRefreshSerializer,
    BaseAuthenticationSerializer,
):
    def validate(self, attrs):
        tokens = super().validate(attrs)

        user_id = RefreshToken(tokens[REFRESH]).get(key=api_settings.USER_ID_CLAIM)

        try:
            user = (
                get_users(id=user_id)
                .select_related(
                    "organization",
                    "profile_image",
                    "passwordauthentication",
                    "googleauthentication",
                    "facebookauthentication",
                )
                .get()
            )
        except User.DoesNotExist:
            self.raise_invalid_user()

        data = requester_to_json(user)

        return {USER: data, TOKENS: tokens}


class CheckAccountSerializer(BaseAuthenticationSerializer):
    email = serializers.EmailField()

    def validate(self, attrs):
        email = attrs[EMAIL]

        try:
            user = get_users(email=email).get()
            return {EMAIL: user.email, NAME: user.name}
        except User.DoesNotExist:
            pass

        self.raise_invalid_user()


class PasswordResetSerializer(serializers.Serializer):
    email = serializers.EmailField()

    def validate(self, attrs):
        # Return the same response for unknown and federated-only accounts.
        user = User.objects.filter(email__iexact=attrs[EMAIL]).first()
        if user and PasswordAuthentication.objects.filter(user=user).exists():
            existing = PasswordResetToken.objects.filter(user=user).first()
            if existing is None or existing.updated_at <= now() - timedelta(minutes=10):
                token = PasswordResetToken.issue(user)
                try:
                    send_password_reset_email(user=user, token=token)
                except Exception:
                    PasswordResetToken.objects.filter(user=user).delete()
                    logger.exception("Unable to send password reset email")

        return {
            "message": "If this account uses a password, a reset link has been emailed."
        }


class PasswordResetConfirmSerializer(serializers.Serializer):
    user_id = serializers.IntegerField(min_value=1)
    token = serializers.CharField(max_length=128, write_only=True)
    password = serializers.CharField(write_only=True, trim_whitespace=False)

    @transaction.atomic
    def validate(self, attrs):
        error = exceptions.AuthenticationFailed(
            detail="Reset link is invalid or has expired.", code="invalid_reset_link"
        )
        try:
            reset = PasswordResetToken.objects.select_for_update().get(
                user_id=attrs[USER_ID]
            )
            password_auth = PasswordAuthentication.objects.select_for_update().get(
                user_id=attrs[USER_ID]
            )
        except (PasswordResetToken.DoesNotExist, PasswordAuthentication.DoesNotExist):
            raise error

        if reset.expires_at <= now() or not constant_time_compare(
            reset.token_hash, PasswordResetToken.hash_token(attrs["token"])
        ):
            raise error

        try:
            validate_password(attrs[PASSWORD], user=reset.user)
        except ValidationError as exc:
            raise serializers.ValidationError({PASSWORD: exc.messages})

        password_auth.auth_id = make_password(attrs[PASSWORD])
        password_auth.save(update_fields=["auth_id", "updated_at"])
        reset.delete()
        return {"message": "Password updated. You can sign in now."}
