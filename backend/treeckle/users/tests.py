from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from authentication.logic import get_tokens
from organizations.models import Organization
from .models import Role, User


class UserSearchTests(TestCase):
    def setUp(self):
        org = Organization.objects.create(name="Org")
        other_org = Organization.objects.create(name="Other")
        self.me = User.objects.create(
            organization=org, name="Kenny", email="kenny@x.com", role=Role.RESIDENT
        )
        User.objects.create(
            organization=org, name="Jamie Lim", email="jamie@x.com", role=Role.RESIDENT
        )
        User.objects.create(
            organization=other_org,
            name="Jamie Outsider",
            email="jamie@other.com",
            role=Role.RESIDENT,
        )

    def search(self, q):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {get_tokens(self.me)['access']}")
        return client.get(reverse("user_search"), {"q": q}).json()

    def test_matches_same_organization_only(self):
        self.assertEqual(
            self.search("jam"), [{"name": "Jamie Lim", "email": "jamie@x.com"}]
        )

    def test_excludes_requester(self):
        self.assertEqual(self.search("kenny"), [])

    def test_short_query_returns_nothing(self):
        self.assertEqual(self.search("j"), [])
