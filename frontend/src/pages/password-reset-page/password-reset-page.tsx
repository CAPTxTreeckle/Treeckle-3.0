import { yupResolver } from "@hookform/resolvers/yup";
import { AxiosError } from "axios";
import useAxios from "axios-hooks";
import { useEffect, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { useHistory } from "react-router-dom";
import {
  Button,
  Form,
  Header,
  Message,
  Modal,
  TransitionablePortal,
} from "semantic-ui-react";
import * as yup from "yup";

import FormField from "../../components/form-field";
import HomePage from "../home-page";
import { HOME_PATH } from "../../routes/paths";
import styles from "../../components/sign-in-section/sign-in-section.module.scss";

type ResetForm = { password: string; confirmPassword: string };

const RESET_SCHEMA = yup.object().shape({
  password: yup.string().required("Please enter a password"),
  confirmPassword: yup
    .string()
    .required("Please confirm your password")
    .oneOf([yup.ref("password")], "Passwords do not match"),
});

function PasswordResetPage() {
  const history = useHistory();
  const [link] = useState(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    return {
      userId: Number(params.get("userId")),
      token: params.get("token") ?? "",
      email: params.get("email") ?? "",
      name: params.get("name") ?? "",
    };
  });
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [{ loading }, confirmReset] = useAxios(
    { url: "/gateway/reset/confirm", method: "post" },
    { manual: true },
  );
  const methods = useForm<ResetForm>({
    resolver: yupResolver(RESET_SCHEMA),
    defaultValues: { password: "", confirmPassword: "" },
  });
  const { handleSubmit, reset, setError: setFieldError } = methods;

  useEffect(() => {
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const submit = async ({ password }: ResetForm) => {
    setError("");
    try {
      await confirmReset({
        data: { userId: link.userId, token: link.token, password },
      });
      setDone(true);
      reset();
    } catch (caught) {
      const response = (caught as AxiosError<{ password?: string[] }>).response;
      if (response?.data?.password?.length) {
        setFieldError("password", {
          message: response.data.password.join(" "),
        });
      } else {
        setError(
          response?.status === 401
            ? "This reset link is invalid or has expired. Request a new link from the sign-in page."
            : response?.status === 429
              ? "Too many password reset attempts. Please wait a while and try again."
              : response
                ? "The reset service could not process this request. Please try again."
                : "Could not contact the reset service. Please try again.",
        );
      }
    }
  };

  return (
    <>
      <HomePage />
      <TransitionablePortal open transition={{ animation: "fade down" }}>
        <Modal
          open
          onClose={() => history.replace(HOME_PATH)}
          size="mini"
          closeIcon
        >
          <Modal.Header
            as={Header}
            textAlign="center"
            className={styles.headerRow}
          >
            <div className={styles.headerInner}>
              <span className={styles.title}>
                {link.name ? `Hi ${link.name}` : "Reset Password"}
              </span>
              <span className={styles.helperText}>
                Set a new password for your Treeckle account.
              </span>
            </div>
          </Modal.Header>
          <Modal.Content className={styles.signInSection}>
            {done ? (
              <>
                <Message
                  positive
                  content="Password updated. You can now sign in."
                />
                <Button
                  color="blue"
                  fluid
                  onClick={() => history.replace(HOME_PATH)}
                >
                  Sign In
                </Button>
              </>
            ) : !link.userId || !link.token ? (
              <Message negative content="Invalid reset link." />
            ) : (
              <FormProvider {...methods}>
                <Button
                  size="tiny"
                  color="blue"
                  basic
                  content={link.email || "Treeckle account"}
                  circular
                />
                <Form
                  className="full-width"
                  onSubmit={() => void handleSubmit(submit)()}
                >
                  <FormField
                    name="password"
                    type="password"
                    label="Password"
                    required
                    autoFocus
                  />
                  <FormField
                    name="confirmPassword"
                    type="password"
                    label="Confirm password"
                    required
                  />
                  {error && <Message negative content={error} />}
                  <Form.Button
                    type="submit"
                    content="Reset Password"
                    color="blue"
                    fluid
                    disabled={loading}
                    loading={loading}
                  />
                </Form>
              </FormProvider>
            )}
          </Modal.Content>
        </Modal>
      </TransitionablePortal>
    </>
  );
}

export default PasswordResetPage;
