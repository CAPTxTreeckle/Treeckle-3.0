import { useCallback, useEffect, useState } from "react";
import { useHistory } from "react-router-dom";
import { toast } from "react-toastify";
import { Button, Form, Grid, Segment } from "semantic-ui-react";

import { useCreateBookings } from "../../custom-hooks/api/bookings-api";
import { useGetSingleVenue } from "../../custom-hooks/api/venues-api";
import useScrollToTop from "../../custom-hooks/use-scroll-to-top";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import {
  backFromBookingFinalizationAction,
  exitBookingFinalizationAction,
  resetBookingCreationAction,
  selectBookingFormProps,
  selectCreatedBookings,
  selectNewBookingPeriods,
  selectSelectedVenue,
  successBookingFormSubmissionAction,
} from "../../redux/slices/booking-creation-slice";
import { validateDraftRepeatLimits } from "../../utils/booking-draft-series";
import { DASHBOARD_PATH } from "../../routes/paths";
import { FieldType } from "../../types/venues";
import { ApiResponseError, resolveApiError } from "../../utils/error-utils";
import { displayDateTimeRange } from "../../utils/transform-utils";
import BookingCreationErrorAlert from "../booking-creation-error-alert";
import { ConfirmationModalPropsGetter } from "../confirmation-modal";
import ConfirmationModalButton from "../confirmation-modal-button";
import GuarantorPicker, { GuarantorOption } from "../guarantor-picker";
import HorizontalLayoutContainer from "../horizontal-layout-container";
import LinkifyTextViewer from "../linkify-text-viewer";
import PlaceholderWrapper from "../placeholder-wrapper";

function BookingCreationFinalizeView() {
  const selectedVenue = useAppSelector(selectSelectedVenue);
  const newBookingPeriods = useAppSelector(selectNewBookingPeriods);
  const bookingFormProps = useAppSelector(selectBookingFormProps);
  const createdBookings = useAppSelector(selectCreatedBookings);
  const { createBookings, loading } = useCreateBookings();
  const [guarantor, setGuarantor] = useState<GuarantorOption | null>(null);
  const history = useHistory();
  const dispatch = useAppDispatch();

  // a saved draft keeps the venue's settings from when it was picked, so reload
  // them in case an admin has changed the guarantor setting since
  const { venue: currentVenue, getSingleVenue } = useGetSingleVenue();
  const selectedVenueId = selectedVenue?.id;
  useEffect(() => {
    if (selectedVenueId !== undefined) {
      getSingleVenue(selectedVenueId).catch((error) => console.error(error));
    }
  }, [getSingleVenue, selectedVenueId]);

  useScrollToTop();

  const venueFormProps =
    currentVenue?.venueFormProps ?? selectedVenue?.venueFormProps;
  const { title, bookingFormResponses } = bookingFormProps ?? {};
  const isValid =
    selectedVenue && newBookingPeriods && newBookingPeriods.length > 0 && title;
  // older saved drafts may lack the setting; match the backend default (off)
  const guarantorRequired = venueFormProps?.guarantorRequired ?? false;
  const canSubmit = isValid && (!guarantorRequired || guarantor);

  const getConfirmBookingsModalProps: ConfirmationModalPropsGetter =
    useCallback(
      ({ hideModal }) => ({
        title: `Submit Booking Request${
          newBookingPeriods?.length === 1 ? "" : "s"
        }`,
        content: `Are you sure you want to submit the booking request${
          newBookingPeriods?.length === 1 ? "" : "s"
        }?`,
        yesButtonProps: {
          disabled: loading,
          loading,
          onClick: async () => {
            if (
              selectedVenue?.id === undefined ||
              !newBookingPeriods ||
              !title ||
              (guarantorRequired && !guarantor) ||
              loading
            ) {
              return;
            }

            try {
              validateDraftRepeatLimits(newBookingPeriods);
              const createdBookings = await createBookings({
                title,
                venueId: selectedVenue.id,
                dateTimeRanges: newBookingPeriods.map(
                  ({ startDateTime, endDateTime }) => ({
                    startDateTime,
                    endDateTime,
                  }),
                ),
                formResponseData: bookingFormResponses ?? [],
                guarantorEmail: (guarantorRequired && guarantor?.email) || "",
              });

              toast.success(
                `New booking${
                  createdBookings.length === 1 ? "" : "s"
                } created successfully.`,
              );

              dispatch(successBookingFormSubmissionAction(createdBookings));
              hideModal();
            } catch (error) {
              resolveApiError(
                error instanceof ApiResponseError
                  ? error
                  : new ApiResponseError(
                      error instanceof Error
                        ? error.message
                        : "Unable to submit booking requests.",
                      "error",
                    ),
              );
            }
          },
        },
        icon: <i className="far fa-book icon" />,
      }),
      [
        selectedVenue?.id,
        newBookingPeriods,
        title,
        bookingFormResponses,
        guarantor,
        guarantorRequired,
        loading,
        dispatch,
        createBookings,
      ],
    );

  // cleanup on unmount
  useEffect(() => {
    return () => {
      dispatch(exitBookingFinalizationAction());
    };
  }, [dispatch]);

  return (
    <>
      <Segment padded="very">
        <PlaceholderWrapper
          placeholder
          showDefaultMessage={!isValid}
          defaultMessage={() => <BookingCreationErrorAlert />}
        >
          <LinkifyTextViewer>
            <Grid stackable>
              <Grid.Row>
                <Grid.Column width="4">
                  <strong>Venue:</strong>
                </Grid.Column>
                <Grid.Column width="12">{venueFormProps?.name}</Grid.Column>
              </Grid.Row>

              {newBookingPeriods && newBookingPeriods.length > 0 && (
                <>
                  <Grid.Row>
                    <Grid.Column width="4">
                      <strong>{`Booking period${
                        newBookingPeriods.length === 1 ? "" : "s"
                      }:`}</strong>
                    </Grid.Column>
                    <Grid.Column width="12">
                      {`1. ${displayDateTimeRange(
                        newBookingPeriods[0].startDateTime,
                        newBookingPeriods[0].endDateTime,
                      )}`}
                    </Grid.Column>
                  </Grid.Row>

                  {newBookingPeriods.flatMap(
                    ({ startDateTime, endDateTime }, index) => {
                      const label = `${index + 1}. ${displayDateTimeRange(
                        startDateTime,
                        endDateTime,
                      )}`;

                      return index > 0
                        ? [
                            <Grid.Row key={label}>
                              <Grid.Column width="4" />
                              <Grid.Column width="12">{label}</Grid.Column>
                            </Grid.Row>,
                          ]
                        : [];
                    },
                  )}
                </>
              )}

              <Grid.Row>
                <Grid.Column width="4">
                  <strong>Booking Title:</strong>
                </Grid.Column>
                <Grid.Column width="12">{title}</Grid.Column>
              </Grid.Row>

              {bookingFormResponses?.flatMap(
                ({ label, response, type }, index) => {
                  let displayedResponse: string;
                  if (type !== FieldType.Boolean) {
                    displayedResponse = response as string;
                  } else {
                    displayedResponse = response ? "Yes" : "No";
                  }

                  return displayedResponse
                    ? [
                        <Grid.Row key={`${index}-${label}`}>
                          <Grid.Column className="text-viewer" width="4">
                            <strong>{label}:</strong>
                          </Grid.Column>
                          <Grid.Column className="text-viewer" width="12">
                            {displayedResponse}
                          </Grid.Column>
                        </Grid.Row>,
                      ]
                    : [];
                },
              )}
            </Grid>
          </LinkifyTextViewer>

          {!createdBookings && guarantorRequired && (
            <Form style={{ marginTop: "2em" }}>
              <Form.Field required>
                <label>Guarantor</label>
                <GuarantorPicker value={guarantor} onChange={setGuarantor} />
              </Form.Field>
              {venueFormProps?.guarantorMessage && (
                <p style={{ color: "grey", whiteSpace: "pre-wrap" }}>
                  {venueFormProps.guarantorMessage}
                </p>
              )}
            </Form>
          )}
        </PlaceholderWrapper>
      </Segment>

      <Segment secondary>
        {createdBookings ? (
          <HorizontalLayoutContainer justify="end">
            <Button
              color="black"
              content="Make another booking"
              onClick={() => dispatch(resetBookingCreationAction())}
            />

            <Button
              color="blue"
              content="Done"
              onClick={() => history.push(DASHBOARD_PATH)}
            />
          </HorizontalLayoutContainer>
        ) : (
          <HorizontalLayoutContainer justify="space between">
            <Button
              color="black"
              content="Back"
              onClick={() => dispatch(backFromBookingFinalizationAction())}
              disabled={loading}
            />

            <ConfirmationModalButton
              color="blue"
              content="Submit"
              loading={loading}
              disabled={!canSubmit || loading}
              getConfirmationModalProps={getConfirmBookingsModalProps}
            />
          </HorizontalLayoutContainer>
        )}
      </Segment>
    </>
  );
}

export default BookingCreationFinalizeView;
