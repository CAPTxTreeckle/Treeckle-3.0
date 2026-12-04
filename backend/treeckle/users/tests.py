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

    def test_matches_email_and_caps_results(self):
        org = self.me.organization
        for i in range(7):
            User.objects.create(
                organization=org,
                name=f"Zed {i}",
                email=f"zed{i}@x.com",
                role=Role.RESIDENT,
            )
        results = self.search("zed")
        self.assertEqual(len(results), 5)
        self.assertEqual(self.search("jamie@x")[0]["email"], "jamie@x.com")

    def test_wildcard_characters_are_literal(self):
        self.assertEqual(self.search("%%"), [])
        self.assertEqual(self.search("__"), [])
