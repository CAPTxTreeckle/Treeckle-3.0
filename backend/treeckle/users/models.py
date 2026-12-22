import hashlib
import secrets
from datetime import timedelta

from django.db import models
from django.utils import timezone
from django.db.models.signals import post_delete

from treeckle.common.models import TimestampedModel
from organizations.models import Organization
from content_delivery_service.models import Image


# Create your models here.


class PatchUserAction(models.TextChoices):
    PASSWORD = "PASSWORD"
    GOOGLE = "GOOGLE"
    FACEBOOK = "FACEBOOK"
    NAME = "NAME"
    PROFILE_IMAGE = "PROFILE_IMAGE"


class Role(models.TextChoices):
    ADMIN = "ADMIN"
    ORGANIZER = "ORGANIZER"
    RESIDENT = "RESIDENT"


MAX_ROLE_LENGTH = max(map(len, Role))


class User(TimestampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    name = models.CharField(max_length=255)
    email = models.EmailField(unique=True)
    role = models.CharField(
        max_length=MAX_ROLE_LENGTH, choices=Role.choices, default=Role.RESIDENT
    )
    profile_image = models.ForeignKey(
        Image, null=True, blank=True, on_delete=models.SET_NULL
    )
    last_login = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"{self.name} | {self.email} ({self.organization})"


def user_cleanup(sender, instance: User, **kwargs):
    if not instance.profile_image:
        return

    instance.profile_image.delete()


## set up listener to delete profile image when a user is deleted
post_delete.connect(
    user_cleanup,
    sender=User,
    dispatch_uid="users.user.user_cleanup",
)


class UserInvite(TimestampedModel):
    TOKEN_BYTES = 32
    EXPIRY_DAYS = 7

    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    email = models.EmailField(unique=True)
    role = models.CharField(
        max_length=MAX_ROLE_LENGTH, choices=Role.choices, default=Role.RESIDENT
    )
    token_hash = models.CharField(max_length=64)
    expires_at = models.DateTimeField()

    @classmethod
    def create_with_token(cls, **kwargs):
        """Create an invitation and return it with its one-time raw token.

        The raw token is deliberately not persisted. Callers may use it only to
        construct the invitation email sent to the intended recipient.
        """
        token = secrets.token_urlsafe(cls.TOKEN_BYTES)
        invite = cls(
            **kwargs,
            token_hash=cls.hash_token(token),
            expires_at=timezone.now() + timedelta(days=cls.EXPIRY_DAYS),
        )
        invite.save()
        return invite, token

    @staticmethod
    def hash_token(token: str) -> str:
        return hashlib.sha256(token.encode()).hexdigest()

    def is_expired(self) -> bool:
        return self.expires_at <= timezone.now()

    def __str__(self):
        return f"{self.email} ({self.organization})"
