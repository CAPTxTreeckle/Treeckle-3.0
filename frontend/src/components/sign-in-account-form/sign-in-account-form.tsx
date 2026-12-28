import { yupResolver } from "@hookform/resolvers/yup";
import { useContext } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { useHistory } from "react-router-dom";
import { toast } from "react-toastify";
import { Button, Form } from "semantic-ui-react";
import * as yup from "yup";

import { EMAIL, NAME, PASSWORD } from "../../constants";
import { SignInContext } from "../../contexts/sign-in-provider";
import {
  useAcceptInvitation,
  usePasswordLogin,
} from "../../custom-hooks/api/auth-api";
import { useAppDispatch } from "../../redux/hooks";
import { updateCurrentUserAction } from "../../redux/slices/current-user-slice";
import { DASHBOARD_PATH } from "../../routes/paths";
import { PasswordLoginPostData } from "../../types/auth";
import { ApiResponseError, resolveApiError } from "../../utils/error-utils";
import { deepTrim } from "../../utils/transform-utils";
import FormField from "../form-field";

const LOGIN_SCHEMA = yup.object().shape({
  [EMAIL]: yup
    .string()
    .trim()
    .email("An error has occurred")
    .required("An error has occurred"),
  [PASSWORD]: yup.string().trim().required("Please enter password"),
});
const INVITATION_SCHEMA = LOGIN_SCHEMA.shape({
  [NAME]: yup.string().trim().required("Please enter your name"),
  confirmPassword: yup
    .string()
    .trim()
    .oneOf([yup.ref(PASSWORD)], "Passwords do not match")
    .required("Please confirm your password"),
});

type SignInAccountFormProps = PasswordLoginPostData & {
  [NAME]: string;
  confirmPassword: string;
};

function SignInAccountForm() {
  const dispatch = useAppDispatch();
  const history = useHistory();
  const { loginDetails, setLoginDetails, invitation } =
    useContext(SignInContext);
  const { loading: loginLoading, passwordLogin } = usePasswordLogin();
  const { loading: acceptanceLoading, acceptInvitation } = useAcceptInvitation(
    invitation?.id ?? "",
  );
  const loading = loginLoading || acceptanceLoading;
  const { email = "", name = "" } = loginDetails ?? {};

  const methods = useForm<SignInAccountFormProps>({
    resolver: yupResolver(invitation ? INVITATION_SCHEMA : LOGIN_SCHEMA),
    defaultValues: { email, name, password: "", confirmPassword: "" },
  });

  const { handleSubmit } = methods;

  const onSubmit = async (formData: SignInAccountFormProps) => {
    if (loading) {
      return;
    }

    try {
      const authData = invitation
        ? await acceptInvitation({
            name: formData.name.trim(),
            password: formData.password,
            token: invitation.token,
          })
        : await passwordLogin(
            deepTrim({ email: formData.email, password: formData.password }),
          );

      toast.success(
        invitation
          ? "Account created successfully."
          : "Signed in successfully.",
      );

      dispatch(updateCurrentUserAction(authData));
      if (invitation) history.replace(DASHBOARD_PATH);
    } catch (error) {
      resolveApiError(error as ApiResponseError);
    }
  };

  return (
    <FormProvider {...methods}>
      <Button
        size="tiny"
        color="blue"
        basic
        content={email}
        circular
        onClick={invitation ? undefined : () => setLoginDetails(undefined)}
      />

      <Form
        className="full-width"
        onSubmit={() => {
          handleSubmit(onSubmit)().catch((error) => console.error(error));
        }}
      >
        {invitation && (
          <FormField name={NAME} label="Name" required autoFocus />
        )}

        <FormField
          name={PASSWORD}
          type="password"
          label="Password"
          required
          autoFocus={!invitation}
        />

        {invitation && (
          <FormField
            name="confirmPassword"
            type="password"
            label="Confirm Password"
            required
          />
        )}

        <Form.Button
          type="submit"
          content={invitation ? "Sign Up" : "Sign In"}
          color="blue"
          fluid
          disabled={loading}
          loading={loading}
        />
      </Form>
    </FormProvider>
  );
}

export default SignInAccountForm;
