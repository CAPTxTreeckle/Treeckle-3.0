import { useContext } from "react";
import { Header, Loader, Message, Modal } from "semantic-ui-react";

import { SignInContext } from "../../contexts/sign-in-provider";
import { LoginDetails } from "../../types/auth";
import SignInAccountForm from "../sign-in-account-form";
import SignInEmailForm from "../sign-in-email-form";
import SignInOptionsSection from "../sign-in-options-section";
import SignInOtherOptionsLink from "../sign-in-other-options-link";
import SignInPasswordResetLink from "../sign-in-password-reset-link";
import styles from "./sign-in-section.module.scss";

const getTitleAndSection = (
  isPasswordSignIn: boolean,
  loginDetails?: LoginDetails,
) => {
  if (!isPasswordSignIn) {
    return { title: "Sign In Options", section: <SignInOptionsSection /> };
  }

  if (!loginDetails) {
    return {
      title: "Sign In",
      section: <SignInEmailForm />,
    };
  }

  return {
    title: loginDetails.name ? `Hi ${loginDetails.name}` : "Sign In",
    section: <SignInAccountForm />,
  };
};

function SignInSection() {
  const {
    isPasswordSignIn,
    loginDetails,
    invitation,
    invitationLoading,
    invitationError,
  } = useContext(SignInContext);

  const { title, section } = invitation
    ? {
        title: "Create New Account",
        section: invitationError ? (
          <Message negative content={invitationError} />
        ) : invitationLoading || !loginDetails ? (
          <Loader active inline="centered" />
        ) : (
          <SignInAccountForm />
        ),
      }
    : getTitleAndSection(isPasswordSignIn, loginDetails);

  return (
    <>
      <Modal.Header as={Header} textAlign="center" className={styles.headerRow}>
        <div className={styles.headerInner}>
          <span className={styles.title}>{title}</span>
          <span className={styles.helperText}>
            {invitation ? (
              "Set your name and password to accept this invitation."
            ) : (
              <>
                Log in with your NUS email first.<br />
                To sign in with Google, link your Gmail under profile.
              </>
            )}
          </span>
        </div>
      </Modal.Header>
      <Modal.Content className={styles.signInSection}>
        {section}
        {isPasswordSignIn && !invitation && (
          <div className="center-text">
            <SignInOtherOptionsLink />
            <br />
            {loginDetails?.name && <SignInPasswordResetLink />}
          </div>
        )}
      </Modal.Content>
    </>
  );
}

export default SignInSection;
