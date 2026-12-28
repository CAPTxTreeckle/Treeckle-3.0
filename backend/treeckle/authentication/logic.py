from rest_framework_simplejwt.tokens import RefreshToken

from treeckle.common.constants import REFRESH, ACCESS, TOKENS, USER

from users.models import User
from users.logic import requester_to_json


def get_tokens(user: User) -> dict:
    refreshToken = RefreshToken.for_user(user)

    return {
        REFRESH: str(refreshToken),
        ACCESS: str(refreshToken.access_token),
    }


def get_authenticated_data(user: User) -> dict:
    data = requester_to_json(user)
    tokens = get_tokens(user)

    return {USER: data, TOKENS: tokens}
