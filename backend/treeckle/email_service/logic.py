import os
from typing import Iterable
from datetime import timedelta
from urllib.parse import quote


from django.core.mail import get_connection, EmailMultiAlternatives
from django.template.loader import render_to_string
from django.utils.html import strip_tags

from treeckle.common.constants import DATE_TIME_FORMAT, SUPPORT_EMAIL, TREECKLE_URL
from venues.logic import get_booking_notification_subscriptions
from users.models import UserInvite, User
from bookings.models import Booking, BookingStatus

HOST = os.getenv("HOST")


def send_password_reset_email(user: User, token: str):
    subject = "Reset your Treeckle password"
    reset_url = (
        f"{HOST or TREECKLE_URL}/reset-password#userId={user.id}&token={token}"
        f"&email={quote(user.email)}&name={quote(user.name)}"
    )
    html_message = render_to_string(
        "password_reset_email_template.html",
        context={
            "name": user.name,
            "email": user.email,
            "reset_url": reset_url,
            "support_email": SUPPORT_EMAIL,
        },
    )
    plain_message = (
        f"Dear {user.name},\n\n"
        f"We received a request to reset the password for the Treeckle account associated with {user.email}.\n\n"
        f"Set a new password: {reset_url}\n\n"
        "This link expires in one hour and can be used once. Your current password has not changed.\n\n"
        "If you did not request a new password, please let us know immediately by "
        f"forwarding this email to {SUPPORT_EMAIL}."
    )

    email = EmailMultiAlternatives(subject=subject, body=plain_message, to=[user.email])
    email.attach_alternative(html_message, "text/html")

    connection = get_connection(fail_silently=False)
    connection.send_messages([email])


def send_user_invite_emails(user_invites_with_tokens: Iterable[tuple[UserInvite, str]]):
    if not user_invites_with_tokens:
        return

    emails = []

    for user_invite, token in user_invites_with_tokens:
        organization_name = user_invite.organization.name
        recipient_email = user_invite.email

        subject = f"Account creation for Treeckle ({organization_name})"
        html_message = render_to_string(
            "user_invite_email_template.html",
            context={
                "organization": organization_name,
                "email": recipient_email,
                "host": HOST,
                # Put the secret in the URL fragment. Browsers do not send a
                # fragment in HTTP requests, keeping it out of access logs.
                "invite_url": f"{HOST}/accept-invite/{user_invite.id}#token={token}",
            },
        )
        plain_message = strip_tags(html_message)

        email = EmailMultiAlternatives(
            subject=subject, body=plain_message, to=[recipient_email]
        )
        email.attach_alternative(html_message, "text/html")

        emails.append(email)

    connection = get_connection(fail_silently=True)
    connection.send_messages(emails)


def format_time_slots(bookings: Iterable[Booking]) -> list[str]:
    time_slots = []
    for booking in bookings:
        start = booking.start_date_time + timedelta(hours=8)
        end = booking.end_date_time + timedelta(hours=8)

        time_slots.append(
            f"{start.strftime(DATE_TIME_FORMAT)} - {end.strftime(DATE_TIME_FORMAT)}"
        )
    return time_slots


def send_guarantor_request_email(bookings: Iterable[Booking]):
    if not bookings or not bookings[0].guarantor:
        return

    booking = bookings[0]
    guarantor = booking.guarantor
    booker = booking.booker
    venue = booking.venue

    html_message = render_to_string(
        "guarantor_request_email_template.html",
        context={
            "name": guarantor.name,
            "booker_name": booker.name,
            "booker_email": booker.email,
            "organization": venue.organization.name,
            "venue": venue.name,
            "created_at": (booking.created_at + timedelta(hours=8)).strftime(
                DATE_TIME_FORMAT
            ),
            "booking_title": booking.title,
            "time_slots": format_time_slots(bookings),
            "site_url": TREECKLE_URL,
        },
    )
    plain_message = strip_tags(html_message)

    subject = f"[{venue.name}] {booker.name} needs you to guarantee a booking"
    email = EmailMultiAlternatives(
        subject=subject, body=plain_message, to=[guarantor.email]
    )
    email.attach_alternative(html_message, "text/html")

    connection = get_connection(fail_silently=True)
    connection.send_messages([email])


def send_created_booking_emails(bookings: Iterable[Booking]):
    if not bookings:
        return

    booking = bookings[0]
    booker = booking.booker
    venue = booking.venue
    created_at = (booking.created_at + timedelta(hours=8)).strftime(DATE_TIME_FORMAT)
    booking_title = booking.title
    status = booking.get_status_display()

    time_slots = format_time_slots(bookings)

    html_message = render_to_string(
        "created_booking_email_template.html",
        context={
            "name": booker.name,
            "email": booker.email,
            "organization": venue.organization.name,
            "venue": venue.name,
            "created_at": created_at,
            "booking_title": booking_title,
            "time_slots": time_slots,
            "status": status,
        },
    )
    plain_message = strip_tags(html_message)

    subject = f"[{venue.name}] Your booking request has been created"
    ## admins are only told once the guarantor has guaranteed the booking;
    ## the guarantor gets their own email (send_guarantor_request_email)
    if booking.status == BookingStatus.AWAITING_GUARANTEE:
        cc_emails = []
    else:
        cc_emails = [
            subscription.email
            for subscription in get_booking_notification_subscriptions(
                venue_id=venue.id
            )
            if subscription.email != booker.email
        ]

    email = EmailMultiAlternatives(
        subject=subject, body=plain_message, to=[booker.email], cc=cc_emails
    )
    email.attach_alternative(html_message, "text/html")

    connection = get_connection(fail_silently=True)
    connection.send_messages([email])


def send_updated_booking_emails(
    bookings: Iterable[Booking],
    id_to_previous_booking_status_mapping: dict[int:BookingStatus],
):
    if not bookings:
        return

    emails = []

    for booking in bookings:
        booker = booking.booker
        venue = booking.venue
        created_at = (booking.created_at + timedelta(hours=8)).strftime(
            DATE_TIME_FORMAT
        )
        time_slot = f"{(booking.start_date_time + timedelta(hours=8)).strftime(DATE_TIME_FORMAT)} - {(booking.end_date_time + timedelta(hours=8)).strftime(DATE_TIME_FORMAT)}"
        booking_title = booking.title
        previous_status = id_to_previous_booking_status_mapping[booking.id]
        new_status = booking.status

        if previous_status == BookingStatus.AWAITING_GUARANTEE:
            outcome = (
                "guaranteed"
                if new_status == BookingStatus.PENDING
                else new_status.lower()
            )
        elif new_status in (BookingStatus.PENDING, BookingStatus.AWAITING_GUARANTEE):
            outcome = "revoked"
        else:
            outcome = new_status.lower()
        ## only guarantors can decline and only admins' decisions reject
        decided_by = {
            BookingStatus.DECLINED: " by your guarantor",
            BookingStatus.REJECTED: " by an admin",
        }.get(new_status, "")
        description = f"Your booking request has been {outcome}{decided_by}"

        html_message = render_to_string(
            "updated_booking_status_email_template.html",
            context={
                "description": description,
                "name": booker.name,
                "email": booker.email,
                "organization": venue.organization.name,
                "venue": venue.name,
                "created_at": created_at,
                "booking_title": booking_title,
                "time_slot": time_slot,
                "previous_status": BookingStatus(previous_status).label,
                "new_status": BookingStatus(new_status).label,
            },
        )
        plain_message = strip_tags(html_message)

        subject = f"[{venue.name}] {description}"

        guarantor_emails = [booking.guarantor.email] if booking.guarantor else []
        admin_emails = [
            subscription.email
            for subscription in get_booking_notification_subscriptions(
                venue_id=venue.id
            )
            if subscription.email != booker.email
        ]
        if (
            previous_status == BookingStatus.AWAITING_GUARANTEE
            and new_status != BookingStatus.PENDING
        ):
            ## never guaranteed, so admins never heard of it
            cc_emails = guarantor_emails
        elif new_status == BookingStatus.CANCELLED:
            cc_emails = admin_emails
        else:
            ## guaranteed, approved, rejected or revoked: the guarantor vouched
            ## for it, so keep them in the loop alongside the admins
            cc_emails = guarantor_emails + admin_emails

        email = EmailMultiAlternatives(
            subject=subject, body=plain_message, to=[booker.email], cc=cc_emails
        )
        email.attach_alternative(html_message, "text/html")

        emails.append(email)

    connection = get_connection(fail_silently=True)
    connection.send_messages(emails)
