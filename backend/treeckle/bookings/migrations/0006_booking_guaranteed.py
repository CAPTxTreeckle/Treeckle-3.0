from django.db import migrations, models


def mark_existing_guarantees(apps, schema_editor):
    ## pending/approved bookings with a guarantor can only have got there by
    ## being guaranteed; rejected ones are unknown, so they need it again
    Booking = apps.get_model("bookings", "Booking")
    Booking.objects.filter(
        guarantor__isnull=False, status__in=["PENDING", "APPROVED"]
    ).update(guaranteed=True)


class Migration(migrations.Migration):

    dependencies = [
        ("bookings", "0005_booking_guarantor"),
    ]

    operations = [
        migrations.AddField(
            model_name="booking",
            name="guaranteed",
            field=models.BooleanField(default=False),
        ),
        migrations.RunPython(mark_existing_guarantees, migrations.RunPython.noop),
    ]
