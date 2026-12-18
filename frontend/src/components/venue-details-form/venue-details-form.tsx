import { yupResolver } from "@hookform/resolvers/yup";
import { useEffect, useMemo, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { useModal } from "react-modal-hook";
import { ReactNode } from "react";
import {
  Button,
  ButtonProps,
  Form,
  Icon,
  Menu,
  Segment,
  SemanticICONS,
} from "semantic-ui-react";
import * as yup from "yup";

import {
  BOOKING_FORM_FIELDS,
  CAPACITY,
  CATEGORY,
  FORM_FIELD_DATA,
  IC_CONTACT_NUMBER,
  IC_EMAIL,
  IC_NAME,
  GUARANTOR_MESSAGE,
  GUARANTOR_REQUIRED,
  IC_TELEGRAM_HANDLE,
  LABEL,
  NAME,
  PHONE_NUM_REGEX,
  PLACEHOLDER,
  REQUIRED,
  SHORT_NOTICE_DAYS,
  SHORT_NOTICE_ENABLED,
  SHORT_NOTICE_MESSAGE,
  SHORT_NOTICE_TITLE,
  TELEGRAM_HANDLE_REGEX,
  TYPE,
} from "../../constants";
import {
  DEFAULT_GUARANTOR_MESSAGE,
  DEFAULT_SHORT_NOTICE_WARNING,
  useGetVenueCategories,
} from "../../custom-hooks/api/venues-api";
import { FieldType, VenueFormProps } from "../../types/venues";
import { deepTrim, sort } from "../../utils/transform-utils";
import BookingCreationShortNoticeWarning from "../booking-creation-short-notice-warning";
import DropdownSelectorFormField from "../dropdown-selector-form-field";
import FormField from "../form-field";
import HorizontalLayoutContainer from "../horizontal-layout-container";
import RadioFormField from "../radio-form-field";
import TextAreaFormField from "../text-area-form-field";
import VenueDetailsCustomFormFieldsSection from "../venue-details-custom-form-fields-section";
import styles from "./venue-details-form.module.scss";

// matches the max_length of Venue.short_notice_title in the backend
const SHORT_NOTICE_TITLE_MAX_LENGTH = 255;

const SCHEMA = yup.object().shape({
  [NAME]: yup.string().trim().required("Please enter a venue name"),
  [CATEGORY]: yup
    .string()
    .trim()
    .required("Please select an existing category or add a new one"),
  [CAPACITY]: yup
    .number()
    .positive("Capacity must be a positive number")
    .integer("Capacity must be an integer")
    .transform(
      (value, originalValue) =>
        (typeof originalValue === "string" && originalValue === ""
          ? null
          : value) as number | null,
    )
    .nullable(),
  [IC_NAME]: yup.string().trim().notRequired(),
  [IC_EMAIL]: yup
    .string()
    .trim()
    .email("Input must be a valid email")
    .notRequired(),
  [IC_CONTACT_NUMBER]: yup
    .string()
    .trim()
    .matches(PHONE_NUM_REGEX, "Input must be a valid phone number")
    .notRequired(),
  [IC_TELEGRAM_HANDLE]: yup
    .string()
    .trim()
    // admins may type "@handle"; it is stored without the "@"
    .transform((value?: string) => value?.replace(/^@/, ""))
    .matches(TELEGRAM_HANDLE_REGEX, {
      message: "Handle must be 5-32 letters, numbers or underscores",
      excludeEmptyString: true,
    })
    .notRequired(),
  [BOOKING_FORM_FIELDS]: yup
    .array(
      yup
        .object()
        .shape({
          [TYPE]: yup
            .mixed<FieldType>()
            .oneOf(Object.values(FieldType))
            .required("Please choose a field type"),
          [LABEL]: yup
            .string()
            .trim()
            .required("Please enter a label / question"),
          [PLACEHOLDER]: yup.string().trim().notRequired(),
          [REQUIRED]: yup.boolean().required("An error has occurred"),
        })
        .required(),
    )
    .notRequired(),
  [SHORT_NOTICE_ENABLED]: yup.boolean().required(),
  [GUARANTOR_REQUIRED]: yup.boolean().required(),
  [GUARANTOR_MESSAGE]: yup.string().trim().notRequired(),
  // the short notice fields are hidden when the warning is disabled, so they are only validated when enabled
  [SHORT_NOTICE_DAYS]: yup
    .number()
    .transform(
      (value, originalValue) =>
        (originalValue === "" ? undefined : value) as number | undefined,
    )
    .when(SHORT_NOTICE_ENABLED, {
      is: true,
      then: yup
        .number()
        .typeError("Please enter a number of days")
        .integer("Number of days must be a whole number")
        .min(1, "Number of days must be at least 1")
        .max(365, "Number of days must be at most 365")
        .required("Please enter a number of days"),
    }),
  [SHORT_NOTICE_TITLE]: yup
    .string()
    .trim()
    .when(SHORT_NOTICE_ENABLED, {
      is: true,
      then: yup
        .string()
        .max(
          SHORT_NOTICE_TITLE_MAX_LENGTH,
          `Title must be at most ${SHORT_NOTICE_TITLE_MAX_LENGTH} characters`,
        )
        .required("Please enter a title for the warning"),
    }),
  [SHORT_NOTICE_MESSAGE]: yup
    .string()
    .trim()
    .when(SHORT_NOTICE_ENABLED, {
      is: true,
      then: yup.string().required("Please enter a message for the warning"),
    }),
});

// when the warning is disabled, invalid hidden values fall back to the last saved ones
function withValidShortNoticeSettings(
  formData: VenueFormProps,
  savedValues: VenueFormProps,
): VenueFormProps {
  if (formData.shortNoticeEnabled) {
    return formData;
  }

  const { shortNoticeDays, shortNoticeTitle, shortNoticeMessage } = formData;
  const isValidDays =
    Number.isInteger(shortNoticeDays) &&
    shortNoticeDays >= 1 &&
    shortNoticeDays <= 365;
  const isValidTitle =
    !!shortNoticeTitle?.trim() &&
    shortNoticeTitle.trim().length <= SHORT_NOTICE_TITLE_MAX_LENGTH;

  return {
    ...formData,
    shortNoticeDays: isValidDays
      ? shortNoticeDays
      : savedValues.shortNoticeDays,
    shortNoticeTitle: isValidTitle
      ? shortNoticeTitle
      : savedValues.shortNoticeTitle,
    shortNoticeMessage: shortNoticeMessage || savedValues.shortNoticeMessage,
  };
}

type Props = {
  onSubmit?: (data: VenueFormProps) => Promise<unknown>;
  defaultValues?: VenueFormProps;
  submitButtonProps: ButtonProps;
};

const DEFAULT_VALUES: VenueFormProps = {
  [NAME]: "",
  [CATEGORY]: "",
  [CAPACITY]: "",
  [IC_NAME]: "",
  [IC_EMAIL]: "",
  [IC_CONTACT_NUMBER]: "",
  [IC_TELEGRAM_HANDLE]: "",
  [BOOKING_FORM_FIELDS]: [],
  [GUARANTOR_REQUIRED]: false,
  [GUARANTOR_MESSAGE]: DEFAULT_GUARANTOR_MESSAGE,
  ...DEFAULT_SHORT_NOTICE_WARNING,
};

type SectionKey = "details" | "shortNotice" | "guarantor" | "formFields";

type TabKey = "venue" | "rules";

// option B groups the four cards into two tabs
const TABS: { key: TabKey; title: string; icon: SemanticICONS }[] = [
  { key: "venue", title: "Venue and booking form", icon: "building outline" },
  { key: "rules", title: "Booking rules", icon: "clipboard check" },
];

const TAB_OF: Record<SectionKey, TabKey> = {
  details: "venue",
  formFields: "venue",
  shortNotice: "rules",
  guarantor: "rules",
};

// which section holds a form field, to open it when that field fails validation
function sectionOf(fieldName: string): SectionKey {
  if (fieldName.startsWith("shortNotice")) return "shortNotice";
  if (fieldName.startsWith("guarantor")) return "guarantor";
  if (fieldName.startsWith(FORM_FIELD_DATA)) return "formFields";
  return "details";
}

type SectionHeaderProps = {
  icon: SemanticICONS;
  title: string;
  description: string;
  // the section's on/off toggle, shown on the right
  children?: ReactNode;
};

function SectionHeader({
  icon,
  title,
  description,
  children,
}: SectionHeaderProps) {
  return (
    <div className={styles.sectionHeader}>
      <Icon name={icon} size="large" className={styles.icon} />
      <div className={styles.titleBlock}>
        <h3 className={styles.title}>{title}</h3>
        <p className={styles.description}>{description}</p>
      </div>
      {children && <div className={styles.toggle}>{children}</div>}
    </div>
  );
}

function VenueDetailsForm({
  defaultValues = DEFAULT_VALUES,
  onSubmit,
  submitButtonProps,
}: Props) {
  const methods = useForm<VenueFormProps>({
    resolver: yupResolver(SCHEMA),
    defaultValues,
  });
  const { handleSubmit, watch } = methods;
  const isShortNoticeEnabled = watch(SHORT_NOTICE_ENABLED);
  const isGuarantorRequired = watch(GUARANTOR_REQUIRED);
  const { venueCategories, loading, getVenueCategories } =
    useGetVenueCategories();
  const sortedVenueCategories = useMemo(
    () => sort(venueCategories),
    [venueCategories],
  );

  const [isSubmitting, setSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>("venue");
  // every card stays mounted so the whole form is validated; only the active tab's cards show
  const section = (key: SectionKey, node: ReactNode) => (
    <div key={key} hidden={TAB_OF[key] !== activeTab}>
      {node}
    </div>
  );

  useEffect(() => {
    getVenueCategories().catch((error) => console.error(error));
  }, [getVenueCategories]);

  const [showShortNoticePreview, hideShortNoticePreview] = useModal(
    ({ in: open, onExited }: { in: boolean; onExited: () => void }) => (
      <BookingCreationShortNoticeWarning
        open={open}
        onExited={onExited}
        onClose={hideShortNoticePreview}
        title={watch(SHORT_NOTICE_TITLE)}
        message={watch(SHORT_NOTICE_MESSAGE)}
      />
    ),
    [watch],
  );

  const _onSubmit = async (formData: VenueFormProps) => {
    setSubmitting(true);
    await onSubmit?.(
      deepTrim(withValidShortNoticeSettings(formData, defaultValues)),
    );

    setSubmitting(false);
  };

  // one card per section, grouped into the two tabs
  const sectionCards = (
    <>
      {section(
        "details",
        <Segment>
          <SectionHeader
            icon="building outline"
            title="Venue details"
            description="Name, category and who looks after the venue."
          />
          <Form.Group widths="equal">
            <FormField required label="Venue Name" name={NAME} autoFocus />

            <DropdownSelectorFormField
              name={CATEGORY}
              label="Category"
              placeholder="Select/add a category"
              required
              search
              allowAdditions
              defaultOptions={sortedVenueCategories}
              loading={loading}
            />

            <FormField
              label="Recommended Capacity"
              name={CAPACITY}
              type="number"
            />
          </Form.Group>

          <Form.Group widths="equal">
            <FormField label="Venue IC Name" name={IC_NAME} />

            <FormField label="Venue IC Email" name={IC_EMAIL} type="email" />

            <FormField
              label="Venue IC Contact Number"
              name={IC_CONTACT_NUMBER}
              type="tel"
            />

            <FormField
              label="Venue IC Telegram Handle"
              name={IC_TELEGRAM_HANDLE}
              placeholder="@username"
            />
          </Form.Group>
        </Segment>,
      )}
      {section(
        "shortNotice",
        <Segment>
          <SectionHeader
            icon="clock outline"
            title="Short notice warning"
            description="Users see this warning when they pick a time slot that is too close to today."
          >
            <RadioFormField
              name={SHORT_NOTICE_ENABLED}
              label="Show warning"
              type="toggle"
            />
          </SectionHeader>
          {isShortNoticeEnabled && (
            <>
              <Form.Group widths="equal">
                <FormField
                  required
                  label="Warn when booking is within (days)"
                  name={SHORT_NOTICE_DAYS}
                  type="number"
                />

                <FormField
                  required
                  label="Warning Title"
                  name={SHORT_NOTICE_TITLE}
                />
              </Form.Group>

              <TextAreaFormField
                required
                label="Warning Message"
                name={SHORT_NOTICE_MESSAGE}
              />

              <Button
                type="button"
                basic
                icon="eye"
                content="Preview as user"
                onClick={showShortNoticePreview}
              />
            </>
          )}
        </Segment>,
      )}
      {section(
        "guarantor",
        <Segment>
          <SectionHeader
            icon="handshake outline"
            title="Guarantor"
            description="Bookers must name someone in the organization who logs in to guarantee the booking before admins can review it."
          >
            <RadioFormField
              name={GUARANTOR_REQUIRED}
              label="Require guarantor"
              type="toggle"
            />
          </SectionHeader>
          {isGuarantorRequired && (
            <TextAreaFormField
              label="Message shown to bookers"
              name={GUARANTOR_MESSAGE}
              placeholder="E.g. Please ask your block head or CCA president to guarantee this booking."
            />
          )}
        </Segment>,
      )}
      {section(
        "formFields",
        <Segment>
          <SectionHeader
            icon="list alternate outline"
            title="Custom booking form fields"
            description="The questions bookers answer when they book this venue."
          />
          <VenueDetailsCustomFormFieldsSection />
        </Segment>,
      )}
    </>
  );

  return (
    <FormProvider {...methods}>
      <Form
        // the browser can't point at a required field hidden in another section, so let the form's own validation do it
        noValidate
        onSubmit={() => {
          handleSubmit(_onSubmit, (errors) => {
            const [firstError] = Object.keys(errors);
            if (firstError) setActiveTab(TAB_OF[sectionOf(firstError)]);
          })().catch((error) => console.error(error));
        }}
      >
        <div className={styles.navLayout}>
          <Menu vertical className={styles.nav}>
            {TABS.map(({ key, title, icon }) => (
              <Menu.Item
                key={key}
                active={key === activeTab}
                onClick={() => setActiveTab(key)}
              >
                <Icon name={icon} />
                {title}
              </Menu.Item>
            ))}
          </Menu>
          <div className={styles.navContent}>
            {sectionCards}
            {/* in the cards' column so its edges line up with theirs */}
            <Segment secondary>
              <HorizontalLayoutContainer justify="end">
                <Form.Button
                  {...submitButtonProps}
                  type="submit"
                  loading={isSubmitting}
                  disabled={isSubmitting}
                />
              </HorizontalLayoutContainer>
            </Segment>
          </div>
        </div>
      </Form>
    </FormProvider>
  );
}

export default VenueDetailsForm;
