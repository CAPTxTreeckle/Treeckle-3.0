from rest_framework_simplejwt.views import TokenViewBase
from rest_framework.throttling import SimpleRateThrottle
from drf_spectacular.utils import extend_schema, extend_schema_view
from drf_spectacular.openapi import OpenApiResponse
from .serializers import (
    OpenIdLoginSerializer,
    GoogleLoginSerializer,
    FacebookLoginSerializer,
    PasswordLoginSerializer,
    InvitationAcceptanceSerializer,
    InvitationDetailsSerializer,
    AccessTokenRefreshSerializer,
    CheckAccountSerializer,
    PasswordResetSerializer,
    PasswordResetConfirmSerializer,
)


class PasswordResetRateThrottle(SimpleRateThrottle):
    def get_cache_key(self, request, view):
        return self.cache_format % {
            "scope": self.scope,
            "ident": self.get_ident(request),
        }


class PasswordResetRequestThrottle(PasswordResetRateThrottle):
    scope = "password_reset_request"
    rate = "5/hour"


class PasswordResetConfirmThrottle(PasswordResetRateThrottle):
    scope = "password_reset_confirm"
    rate = "30/hour"


# Create your views here.
@extend_schema(
    summary="Google OAuth Login",
    description="Authenticate user using Google ID token and return JWT access/refresh tokens with user data",
    tags=["Authentication"],
    responses={
        200: OpenApiResponse(
            description="Successfully authenticated - returns user data and JWT tokens"
        ),
        400: OpenApiResponse(
            description="Invalid Google token or authentication failed"
        ),
    },
)
class GoogleLoginView(TokenViewBase):
    """
    Google OAuth login endpoint.

    Accepts a Google ID token (token_id), validates it with Google's tokeninfo endpoint,
    and returns JWT tokens along with user data. If the user doesn't exist, a new account
    will be created using the Google profile information.

    Request body:
    {
        "token_id": "google_id_token_string"
    }

    Response:
    {
        "user": {...user_data...},
        "tokens": {
            "access": "jwt_access_token",
            "refresh": "jwt_refresh_token"
        }
    }
    """

    serializer_class = GoogleLoginSerializer


@extend_schema(
    summary="Facebook OAuth Login",
    description="Authenticate user using Facebook access token and return JWT access/refresh tokens with user data",
    tags=["Authentication"],
    responses={
        200: OpenApiResponse(
            description="Successfully authenticated - returns user data and JWT tokens"
        ),
        400: OpenApiResponse(
            description="Invalid Facebook token or authentication failed"
        ),
    },
)
class FacebookLoginView(TokenViewBase):
    """
    Facebook OAuth login endpoint.

    Accepts a Facebook access token, validates it with Facebook's debug_token endpoint,
    and returns JWT tokens along with user data. If the user doesn't exist, a new account
    will be created using the Facebook profile information.

    Request body:
    {
        "access_token": "facebook_access_token_string"
    }

    Response:
    {
        "user": {...user_data...},
        "tokens": {
            "access": "jwt_access_token",
            "refresh": "jwt_refresh_token"
        }
    }
    """

    serializer_class = FacebookLoginSerializer


@extend_schema(
    summary="OpenID Connect Login",
    description="Authenticate user using OpenID Connect data and return JWT access/refresh tokens with user data",
    tags=["Authentication"],
    responses={
        200: OpenApiResponse(
            description="Successfully authenticated - returns user data and JWT tokens"
        ),
        400: OpenApiResponse(
            description="Invalid OpenID data or authentication failed"
        ),
    },
)
class OpenIdLoginView(TokenViewBase):
    """
    OpenID Connect login endpoint.

    Accepts OpenID Connect user data (name, email, user_id), creates a NUSNet email format,
    and returns JWT tokens along with user data. If the user doesn't exist, a new account
    will be created.

    Request body:
    {
        "name": "User Name",
        "email": "user@domain.com",
        "user_id": "user_identifier"
    }

    Response:
    {
        "user": {...user_data...},
        "tokens": {
            "access": "jwt_access_token",
            "refresh": "jwt_refresh_token"
        }
    }
    """

    serializer_class = OpenIdLoginSerializer


@extend_schema(
    summary="Password Login",
    description="Authenticate an existing account using email and password.",
    tags=["Authentication"],
    responses={
        200: OpenApiResponse(
            description="Successfully authenticated - returns user data and JWT tokens"
        ),
        400: OpenApiResponse(
            description="Invalid credentials or authentication failed"
        ),
    },
)
class PasswordLoginView(TokenViewBase):
    """
    Traditional email/password login endpoint.

    Accepts email and password credentials for an existing account and returns
    JWT tokens along with user data.

    Request body:
    {
        "email": "user@example.com",
        "password": "user_password"
    }

    Response:
    {
        "user": {...user_data...},
        "tokens": {
            "access": "jwt_access_token",
            "refresh": "jwt_refresh_token"
        }
    }
    """

    serializer_class = PasswordLoginSerializer


@extend_schema(
    summary="Accept invitation",
    description="Create an account from a valid, unexpired one-time invitation token.",
    tags=["Authentication"],
)
class InvitationAcceptanceView(TokenViewBase):
    serializer_class = InvitationAcceptanceSerializer

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["invite_id"] = self.kwargs["invite_id"]
        return context


@extend_schema(
    summary="View invitation details",
    description="Return the invited email for a valid, unexpired one-time token.",
    tags=["Authentication"],
)
class InvitationDetailsView(TokenViewBase):
    serializer_class = InvitationDetailsSerializer

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["invite_id"] = self.kwargs["invite_id"]
        return context


@extend_schema(
    summary="Refresh Access Token",
    description="Refresh an expired access token using a valid refresh token and return user data",
    tags=["Authentication"],
    responses={
        200: OpenApiResponse(
            description="New access token generated successfully with user data"
        ),
        400: OpenApiResponse(description="Invalid refresh token"),
        401: OpenApiResponse(description="Refresh token expired or invalid"),
    },
)
class AccessTokenRefreshView(TokenViewBase):
    """
    JWT token refresh endpoint.

    Accepts a valid refresh token and returns a new access token along with current user data.
    The refresh token remains valid for future use until it expires.

    Request body:
    {
        "refresh": "jwt_refresh_token"
    }

    Response:
    {
        "user": {...user_data...},
        "tokens": {
            "access": "new_jwt_access_token",
            "refresh": "jwt_refresh_token"
        }
    }
    """

    serializer_class = AccessTokenRefreshSerializer


@extend_schema(
    summary="Check Account Status",
    description="Check if an account exists for the given email and return basic account information",
    tags=["Authentication"],
    responses={
        200: OpenApiResponse(description="Account found - returns email and name"),
        400: OpenApiResponse(description="Account not found"),
    },
)
class CheckAccountView(TokenViewBase):
    """
    Account verification endpoint.

    Checks if an account exists for the provided email address.

    Request body:
    {
        "email": "user@example.com"
    }

    Response (if user exists):
    {
        "email": "user@example.com",
        "name": "User Name"
    }

    """

    serializer_class = CheckAccountSerializer


@extend_schema(
    summary="Password Reset",
    description="Email a time-limited reset link without changing the current password",
    tags=["Authentication"],
    responses={
        200: OpenApiResponse(description="Generic reset request response"),
        429: OpenApiResponse(description="Too many reset requests"),
    },
)
class PasswordResetView(TokenViewBase):
    throttle_classes = [PasswordResetRequestThrottle]
    serializer_class = PasswordResetSerializer


@extend_schema(
    summary="Confirm Password Reset",
    description="Set a new password using the single-use link sent to the account email",
    tags=["Authentication"],
)
class PasswordResetConfirmView(TokenViewBase):
    throttle_classes = [PasswordResetConfirmThrottle]
    serializer_class = PasswordResetConfirmSerializer
