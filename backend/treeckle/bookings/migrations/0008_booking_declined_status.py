from django.db import migrations, models


def flag_to_status(apps, schema_editor):
    Booking = apps.get_model("bookings", "Booking")
    Booking.objects.filter(guarantor_declined=True).update(status="DECLINED")


def status_to_flag(apps, schema_editor):
    Booking = apps.get_model("bookings", "Booking")
    Booking.objects.filter(status="DECLINED").update(
        status="REJECTED", guarantor_declined=True
    )


class Migration(migrations.Migration):
    ## a guarantor's decline becomes its own status instead of REJECTED + a flag

    dependencies = [
        ("bookings", "0007_booking_guarantor_declined"),
    ]

    operations = [
        migrations.AlterField(
            model_name="booking",
            name="status",
            field=models.CharField(
                choices=[
                    ("AWAITING_GUARANTEE", "Awaiting Guarantee"),
                    ("PENDING", "Pending"),
                    ("APPROVED", "Approved"),
                    ("REJECTED", "Rejected"),
                    ("DECLINED", "Declined"),
                    ("CANCELLED", "Cancelled"),
                ],
                default="PENDING",
                max_length=18,
            ),
        ),
        migrations.RunPython(flag_to_status, status_to_flag),
        migrations.RemoveField(
            model_name="booking",
            name="guarantor_declined",
        ),
    ]
