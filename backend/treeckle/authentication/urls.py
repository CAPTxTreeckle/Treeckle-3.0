from django.urls import path
from .views import (
    GoogleLoginView,
    FacebookLoginView,
    PasswordLoginView,
    InvitationAcceptanceView,
    InvitationDetailsView,
    AccessTokenRefreshView,
    CheckAccountView,
    PasswordResetView,
    PasswordResetConfirmView,
)

urlpatterns = [
    path("google", GoogleLoginView.as_view(), name="google_login"),
    path("facebook", FacebookLoginView.as_view(), name="facebook_login"),
    path("login", PasswordLoginView.as_view(), name="password_login"),
    path(
        "invitations/<int:invite_id>/accept",
        InvitationAcceptanceView.as_view(),
        name="invitation_acceptance",
    ),
    path(
        "invitations/<int:invite_id>/details",
        InvitationDetailsView.as_view(),
        name="invitation_details",
    ),
    path("refresh", AccessTokenRefreshView.as_view(), name="token_refresh"),
    path("check", CheckAccountView.as_view(), name="check_account"),
    path("reset", PasswordResetView.as_view(), name="password_reset"),
    path(
        "reset/confirm",
        PasswordResetConfirmView.as_view(),
        name="password_reset_confirm",
    ),
]
