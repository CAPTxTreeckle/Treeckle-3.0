from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("bookings", "0006_booking_guaranteed"),
    ]

    operations = [
        migrations.AddField(
            model_name="booking",
            name="guarantor_declined",
            field=models.BooleanField(default=False),
        ),
    ]
