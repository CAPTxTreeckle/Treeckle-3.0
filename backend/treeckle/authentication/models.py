from abc import ABC, abstractmethod
from typing import Optional
import hashlib
import secrets
from datetime import timedelta

from django.db import models, transaction
from django.utils import timezone
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError

from treeckle.common.exceptions import BadRequest
from treeckle.common.models import TimestampedModel

from users.models import User


## DB models
class AuthenticationMethod(TimestampedModel):
    user = models.OneToOneField(User, on_delete=models.CASCADE)
    auth_id = models.CharField(max_length=255, unique=True)

    class Meta:
        abstract = True

    def __str__(self):
        return f"{self.user}"

    def is_valid(self, auth_data: "AuthenticationData") -> bool:
        return self.auth_id == auth_data.auth_id

    @classmethod
    def create(cls, user: User, auth_data: "AuthenticationData"):
        return cls.objects.create(user=user, auth_id=auth_data.auth_id)

    @classmethod
    def get_related_name(cls):
        return cls.__name__.lower()


class CustomProfileAuthenticationMethod(AuthenticationMethod):
    email = models.EmailField(unique=True)
    profile_image = models.URLField(max_length=500, blank=True)

    class Meta:
        abstract = True

    def __str__(self):
        return f"{self.email} | {super().__str__()}"

    @classmethod
    def create(cls, user: User, auth_data: "AuthenticationData"):
        return cls.objects.create(
            user=user,
            auth_id=auth_data.auth_id,
            email=auth_data.email,
            profile_image=auth_data.profile_image,
        )


## Alternative auth methods
class GoogleAuthentication(CustomProfileAuthenticationMethod):
    pass


class FacebookAuthentication(CustomProfileAuthenticationMethod):
    pass


class OpenIdAuthentication(AuthenticationMethod):
    pass


## IMPORTANT: to be updated every time the alternative auth methods are updated
ALTERNATIVE_AUTH_METHODS = [
    GoogleAuthentication,
    FacebookAuthentication,
    OpenIdAuthentication,
]


class PasswordAuthentication(AuthenticationMethod):
    def is_valid(self, auth_data: "AuthenticationData"):
        return check_password(auth_data.auth_id, self.auth_id)

    @classmethod
    def create(
        cls, user: User, auth_data: "AuthenticationData", check_alt_methods: bool = True
    ):
        if check_alt_methods and any(
            hasattr(user, method.get_related_name())
            for method in ALTERNATIVE_AUTH_METHODS
        ):
            return None

        try:
            validate_password(auth_data.auth_id)
        except ValidationError as e:
            detail = (
                "\n".join(e.messages) if not isinstance(e.messages, str) else e.message
            )
            raise BadRequest(detail=detail, code="bad_password")

        auth_data.auth_id = make_password(auth_data.auth_id)
        return super().create(user, auth_data)


class PasswordResetToken(TimestampedModel):
    """One outstanding, short-lived reset link per password account."""

    user = models.OneToOneField(User, on_delete=models.CASCADE)
    token_hash = models.CharField(max_length=64)
    expires_at = models.DateTimeField()

    @staticmethod
    def hash_token(token: str) -> str:
        return hashlib.sha256(token.encode()).hexdigest()

    @classmethod
    def issue(cls, user: User):
        token = secrets.token_urlsafe(32)
        cls.objects.update_or_create(
            user=user,
            defaults={
                "token_hash": cls.hash_token(token),
                "expires_at": timezone.now() + timedelta(hours=1),
            },
        )
        return token


## Non DB models
class AuthenticationData(ABC):
    @abstractmethod
    def __init__(
        self,
        name: str,
        email: str,
        auth_id: str,
        auth_method_class: AuthenticationMethod,
        profile_image: str = "",
    ):
        self.name = name
        self.email = email
        self.auth_id = auth_id
        self.auth_method_class = auth_method_class
        self.profile_image = profile_image

    def __str__(self):
        return f"{self.name} | {self.email} | {self.auth_id} | {self.profile_image}"

    @transaction.atomic
    def authenticate(self) -> Optional[User]:
        from users.logic import get_users

        ## try to login to associated user account if any
        if self.auth_method_class is not PasswordAuthentication:
            try:
                auth_method = self.auth_method_class.objects.select_related(
                    "user__organization",
                    "user__passwordauthentication",
                    "user__googleauthentication",
                    "user__facebookauthentication",
                ).get(auth_id=self.auth_id)

                user = auth_method.user

                ## update custom profile auth method if required
                if isinstance(auth_method, CustomProfileAuthenticationMethod) and (
                    auth_method.email != self.email
                    or auth_method.profile_image != self.profile_image
                ):
                    auth_method.email = self.email
                    auth_method.profile_image = self.profile_image
                    auth_method.save()

                return user
            except self.auth_method_class.DoesNotExist:
                pass

        ## check if is existing user
        try:
            user = (
                get_users(email__iexact=self.email)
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
            user = None

        # Invitations are credentials, not an email allow-list. A user can only
        # be created by the dedicated token-verified acceptance flow.
        if user is None:
            return None

        try:
            auth_method = self.auth_method_class.objects.get(user=user)
            ## matches with given auth_id
            return user if auth_method.is_valid(auth_data=self) else None
        except self.auth_method_class.DoesNotExist:
            if self.auth_method_class is PasswordAuthentication:
                return None

        ## Link a verified alternative authentication method to an existing user.
        new_auth_method = self.auth_method_class.create(user=user, auth_data=self)

        return user if new_auth_method is not None else None


class GoogleAuthenticationData(AuthenticationData):
    def __init__(self, name: str, email: str, auth_id: str, profile_image: str):
        super().__init__(
            name=name,
            email=email,
            auth_id=auth_id,
            auth_method_class=GoogleAuthentication,
            profile_image=profile_image,
        )


class FacebookAuthenticationData(AuthenticationData):
    def __init__(self, name: str, email: str, auth_id: str, profile_image: str):
        super().__init__(
            name=name,
            email=email,
            auth_id=auth_id,
            auth_method_class=FacebookAuthentication,
            profile_image=profile_image,
        )


class OpenIdAuthenticationData(AuthenticationData):
    def __init__(self, name: str, email: str, auth_id: str):
        super().__init__(
            name=name,
            email=email,
            auth_id=auth_id,
            auth_method_class=OpenIdAuthentication,
        )


class PasswordAuthenticationData(AuthenticationData):
    def __init__(self, name: str, email: str, auth_id: str):
        super().__init__(
            name=name,
            email=email,
            auth_id=auth_id,
            auth_method_class=PasswordAuthentication,
        )
