import { snakeCase } from "change-case";
import { stringifyUrl } from "query-string";
import { useCallback, useMemo, useState } from "react";

import { DEFAULT_ARRAY } from "../../constants";
import {
  BookingNotificationSubscriptionData,
  BookingNotificationSubscriptionPostData,
  ShortNoticeWarningProps,
  VenueData,
  VenueFormProps,
  VenueGetQueryParams,
  VenuePostData,
  VenuePutData,
  VenueViewProps,
} from "../../types/venues";
import {
  ApiResponseError,
  errorHandlerWrapper,
  resolveApiError,
} from "../../utils/error-utils";
import { changeKeyCase } from "../../utils/transform-utils";
import { useAxiosWithTokenRefresh } from "./auth-api";

export const DEFAULT_SHORT_NOTICE_WARNING: ShortNoticeWarningProps = {
  shortNoticeEnabled: true,
  shortNoticeDays: 7,
  shortNoticeTitle: "Warning",
  shortNoticeMessage:
    "Some of your selected time slots are coming up soon, so your booking may not be approved in time.\n\nNext time, please book further in advance.",
};

export const DEFAULT_GUARANTOR_MESSAGE =
  "Someone in your organization who vouches for this booking. They must log in and guarantee it before admins can review it.";

function parseVenueFormProps(venueFormProps: VenueFormProps): VenuePostData {
  const {
    name,
    category,
    capacity,
    icName,
    icEmail,
    icContactNumber,
    icTelegramHandle,
    bookingFormFields,
    shortNoticeEnabled,
    shortNoticeDays,
    shortNoticeTitle,
    shortNoticeMessage,
    guarantorRequired,
    guarantorMessage,
  } = venueFormProps;
  const data: VenuePostData = {
    name,
    category,
    capacity: capacity || null,
    icName,
    icEmail,
    icContactNumber,
    icTelegramHandle,
    formFieldData: bookingFormFields ?? [],
    shortNoticeEnabled,
    shortNoticeDays,
    shortNoticeTitle,
    shortNoticeMessage,
    guarantorRequired,
    guarantorMessage,
  };

  return data;
}

function parseVenueData(venueData: VenueData): VenueViewProps {
  const {
    id,
    createdAt,
    updatedAt,
    name,
    category = "",
    capacity,
    icName = "",
    icEmail = "",
    icContactNumber = "",
    icTelegramHandle = "",
    formFieldData,
    organization = "",
    shortNoticeEnabled = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeEnabled,
    shortNoticeDays = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeDays,
    shortNoticeTitle = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeTitle,
    shortNoticeMessage = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeMessage,
    guarantorRequired = false,
    guarantorMessage = DEFAULT_GUARANTOR_MESSAGE,
  } = venueData;

  const venueViewProps: VenueViewProps = {
    id,
    createdAt,
    updatedAt,
    organization,
    venueFormProps: {
      name,
      category,
      capacity: capacity ?? "",
      icName,
      icEmail,
      icContactNumber,
      icTelegramHandle,
      bookingFormFields: formFieldData,
      shortNoticeEnabled,
      shortNoticeDays,
      shortNoticeTitle,
      shortNoticeMessage,
      guarantorRequired,
      guarantorMessage,
    },
  };

  return venueViewProps;
}

export function useGetVenueCategories() {
  const [{ data: venueCategories = DEFAULT_ARRAY, loading }, apiCall] =
    useAxiosWithTokenRefresh<string[]>(
      {
        url: "/venues/categories",
        method: "get",
      },
      { manual: true },
    );

  const getVenueCategories = useCallback(async () => {
    try {
      return await errorHandlerWrapper(
        async () => {
          const { data: categories = [] } = await apiCall();
          console.log("GET /venues/categories success:", categories);
          return categories;
        },
        { logMessageLabel: "GET /venues/categories error:" },
      )();
    } catch (error) {
      resolveApiError(error as ApiResponseError);

      return [];
    }
  }, [apiCall]);

  return { venueCategories, loading, getVenueCategories };
}

export function useGetVenues() {
  const [venues, setVenues] = useState<VenueViewProps[]>([]);
  const [{ loading }, apiCall] = useAxiosWithTokenRefresh<VenueData[]>(
    {
      method: "get",
    },
    { manual: true },
  );

  const getVenues = useCallback(
    async (queryParams?: VenueGetQueryParams) => {
      const url = stringifyUrl(
        {
          url: "/venues/",
          query: changeKeyCase(snakeCase, queryParams),
        },
        { skipNull: true, skipEmptyString: true },
      );

      try {
        return await errorHandlerWrapper(
          async () => {
            const { data: venues = [] } = await apiCall({ url });

            console.log(`GET ${url} success:`, venues);
            const parsedVenues = venues.map((venue) => parseVenueData(venue));
            setVenues(parsedVenues);
            return parsedVenues;
          },
          { logMessageLabel: `GET ${url} error:` },
        )();
      } catch (error) {
        resolveApiError(error as ApiResponseError);

        setVenues([]);
        return [];
      }
    },
    [apiCall],
  );

  return { venues, loading, getVenues };
}

export function useCreateVenue() {
  const [{ loading }, apiCall] = useAxiosWithTokenRefresh<
    VenueData,
    VenuePostData
  >(
    {
      url: "/venues/",
      method: "post",
    },
    { manual: true },
  );

  const createVenue = useMemo(
    () =>
      errorHandlerWrapper(
        async (venueFormProps: VenueFormProps) => {
          const data: VenuePostData = parseVenueFormProps(venueFormProps);
          const { data: venue } = await apiCall({
            data,
          });
          console.log("POST /venues/ success:", venue);

          return venue;
        },
        { logMessageLabel: "POST /venues/ error:" },
      ),
    [apiCall],
  );

  return { createVenue, loading };
}

export function useDeleteVenue() {
  const [{ loading }, apiCall] = useAxiosWithTokenRefresh<VenueData>(
    {
      method: "delete",
    },
    { manual: true },
  );

  const deleteVenue = useMemo(
    () =>
      errorHandlerWrapper(
        async (venueId: number) => {
          const url = `/venues/${venueId}`;

          const { data: deletedVenue } = await apiCall({
            url,
          });

          console.log(`DELETE ${url} success:`, deletedVenue);

          return deletedVenue;
        },
        { logMessageLabel: `DELETE /venues/:venueId error:` },
      ),
    [apiCall],
  );

  return { deleteVenue, loading };
}

export function useGetSingleVenue() {
  const [venue, setVenue] = useState<VenueViewProps>();
  const [{ loading }, apiCall] = useAxiosWithTokenRefresh<VenueData>(
    {
      method: "get",
    },
    { manual: true },
  );

  const getSingleVenue = useCallback(
    async (venueId: number | string) => {
      const url = `/venues/${venueId}`;

      try {
        return await errorHandlerWrapper(
          async () => {
            const { data: venue } = await apiCall({
              url,
            });

            console.log(`GET ${url} success:`, venue);

            const parsedVenue = parseVenueData(venue);
            setVenue(parsedVenue);

            return parsedVenue;
          },
          { logMessageLabel: `GET ${url} error:` },
        )();
      } catch (error) {
        resolveApiError(error as ApiResponseError);

        setVenue(undefined);
        return undefined;
      }
    },
    [apiCall],
  );

  return { venue, loading, getSingleVenue };
}

export function useUpdateVenue() {
  const [{ loading }, apiCall] = useAxiosWithTokenRefresh<
    VenueData,
    VenuePutData
  >(
    {
      method: "put",
    },
    { manual: true },
  );

  const updateVenue = useMemo(
    () =>
      errorHandlerWrapper(
        async (venueId: number | string, venueFormProps: VenueFormProps) => {
          const url = `/venues/${venueId}`;

          const data: VenuePutData = parseVenueFormProps(venueFormProps);

          const { data: venue } = await apiCall({
            url,
            data,
          });

          console.log(`PUT ${url} success:`, venue);

          return venue;
        },
        { logMessageLabel: `PUT /venues/:venueId error:` },
      ),
    [apiCall],
  );

  return { updateVenue, loading };
}

export function useGetBookingNotificationSubscriptions() {
  const [
    { data: bookingNotificationSubscriptions = DEFAULT_ARRAY, loading },
    apiCall,
  ] = useAxiosWithTokenRefresh<BookingNotificationSubscriptionData[]>(
    {
      url: "/venues/subscriptions",
      method: "get",
    },
    { manual: true },
  );

  const getBookingNotificationSubscriptions = useCallback(async () => {
    try {
      return await errorHandlerWrapper(
        async () => {
          const { data: bookingNotificationSubscriptions = [] } =
            await apiCall();

          console.log(
            `GET /venues/subscriptions success:`,
            bookingNotificationSubscriptions,
          );

          return bookingNotificationSubscriptions;
        },
        { logMessageLabel: `GET /venues/subscriptions error:` },
      )();
    } catch (error) {
      resolveApiError(error as ApiResponseError);
      return [];
    }
  }, [apiCall]);

  return {
    bookingNotificationSubscriptions,
    loading,
    getBookingNotificationSubscriptions,
  };
}

export function useCreateBookingNotificationSubscription() {
  const [{ loading }, apiCall] = useAxiosWithTokenRefresh<
    BookingNotificationSubscriptionData,
    BookingNotificationSubscriptionPostData
  >(
    {
      method: "post",
    },
    { manual: true },
  );

  const createBookingNotificationSubscription = useMemo(
    () =>
      errorHandlerWrapper(
        async (
          venueId: number | string,
          data: BookingNotificationSubscriptionPostData,
        ) => {
          const url = `/venues/${venueId}/subscriptions`;

          const { data: bookingNotificationSubscriptions } = await apiCall({
            url,
            data,
          });
          console.log(`POST ${url} success:`, bookingNotificationSubscriptions);

          return bookingNotificationSubscriptions;
        },
        { logMessageLabel: "POST /venues/:venueId/subscriptions error:" },
      ),
    [apiCall],
  );

  return { createBookingNotificationSubscription, loading };
}

export function useDeleteBookingNotificationSubscription() {
  const [{ loading }, apiCall] =
    useAxiosWithTokenRefresh<BookingNotificationSubscriptionData>(
      {
        method: "delete",
      },
      { manual: true },
    );

  const deleteBookingNotificationSubscription = useMemo(
    () =>
      errorHandlerWrapper(
        async (subscriptionId: number | string) => {
          const url = `/venues/subscriptions/${subscriptionId}`;

          const { data: deletedBookingNotificationSubscription } =
            await apiCall({
              url,
            });

          console.log(
            `DELETE ${url} success:`,
            deletedBookingNotificationSubscription,
          );

          return deletedBookingNotificationSubscription;
        },
        {
          logMessageLabel: `DELETE /venues/subscription/:subscriptionId error:`,
        },
      ),
    [apiCall],
  );

  return { deleteBookingNotificationSubscription, loading };
}
