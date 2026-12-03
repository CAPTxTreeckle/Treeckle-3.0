import { useCallback, useEffect, useState } from "react";
import { useHistory } from "react-router-dom";
import { toast } from "react-toastify";
import { Button, Form, Grid, Segment } from "semantic-ui-react";

import { useCreateBookings } from "../../custom-hooks/api/bookings-api";
import { useSearchUsers } from "../../custom-hooks/api/users-api";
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
import { selectCurrentUserDisplayInfo } from "../../redux/slices/current-user-slice";
import { DASHBOARD_PATH } from "../../routes/paths";
import { FieldType } from "../../types/venues";
import { ApiResponseError, resolveApiError } from "../../utils/error-utils";
import { displayDateTimeRange } from "../../utils/transform-utils";
import BookingCreationErrorAlert from "../booking-creation-error-alert";
import { ConfirmationModalPropsGetter } from "../confirmation-modal";
import ConfirmationModalButton from "../confirmation-modal-button";
import HorizontalLayoutContainer from "../horizontal-layout-container";
import LinkifyTextViewer from "../linkify-text-viewer";
import PlaceholderWrapper from "../placeholder-wrapper";

function BookingCreationFinalizeView() {
  const selectedVenue = useAppSelector(selectSelectedVenue);
  const newBookingPeriods = useAppSelector(selectNewBookingPeriods);
  const bookingFormProps = useAppSelector(selectBookingFormProps);
  const createdBookings = useAppSelector(selectCreatedBookings);
  const { createBookings, loading } = useCreateBookings();
  const { email: ownEmail } =
    useAppSelector(selectCurrentUserDisplayInfo) ?? {};
  const [guarantorEmail, setGuarantorEmail] = useState("");
  const trimmedGuarantorEmail = guarantorEmail.trim();
  const isGuarantorEmailValid = /^\S+@\S+\.\S+$/.test(trimmedGuarantorEmail);
  let guarantorError: string | undefined;
  if (
    ownEmail &&
    trimmedGuarantorEmail.toLowerCase() === ownEmail.toLowerCase()
  ) {
    guarantorError = "You can't be your own guarantor";
  } else if (trimmedGuarantorEmail.includes("@") && !isGuarantorEmailValid) {
    // no error while typing a name to search; only once it looks like an email
    guarantorError = "Enter a valid email";
  }
  const { searchUsers } = useSearchUsers();
  const [guarantorSuggestions, setGuarantorSuggestions] = useState<
    { name: string; email: string }[]
  >([]);
  const history = useHistory();
  const dispatch = useAppDispatch();

  useScrollToTop();

  // debounce so we don't hit the API on every keystroke
  useEffect(() => {
    if (trimmedGuarantorEmail.length < 2) {
      setGuarantorSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      searchUsers(trimmedGuarantorEmail)
        .then((users) => !cancelled && setGuarantorSuggestions(users))
        .catch((error) => console.error(error));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmedGuarantorEmail, searchUsers]);

  const { venueFormProps } = selectedVenue ?? {};
  const { title, bookingFormResponses } = bookingFormProps ?? {};
  const isValid =
    selectedVenue && newBookingPeriods && newBookingPeriods.length > 0 && title;
  const canSubmit = isValid && isGuarantorEmailValid && !guarantorError;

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
              !trimmedGuarantorEmail ||
              loading
            ) {
              return;
            }

            try {
              const createdBookings = await createBookings({
                title,
                venueId: selectedVenue.id,
                dateTimeRanges: newBookingPeriods,
                formResponseData: bookingFormResponses ?? [],
                guarantorEmail: trimmedGuarantorEmail,
              });

              toast.success(
                `New booking${
                  createdBookings.length === 1 ? "" : "s"
                } created successfully.`,
              );

              dispatch(successBookingFormSubmissionAction(createdBookings));
              hideModal();
            } catch (error) {
              resolveApiError(error as ApiResponseError);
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
        trimmedGuarantorEmail,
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

          {!createdBookings && (
            <Form style={{ marginTop: "2em" }}>
              <Form.Input
                required
                type="text"
                inputMode="email"
                label="Guarantor email"
                placeholder="Type a name or email"
                list="guarantor-suggestions"
                autoComplete="off"
                value={guarantorEmail}
                onChange={(_, { value }) => setGuarantorEmail(value)}
                error={guarantorError}
              />
              <datalist id="guarantor-suggestions">
                {guarantorSuggestions.map(({ name, email }) => (
                  <option key={email} value={email} label={name} />
                ))}
              </datalist>
              <p style={{ color: "grey" }}>
                Someone in your organization who vouches for this booking. They
                must log in and guarantee it before admins can review it.
              </p>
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
