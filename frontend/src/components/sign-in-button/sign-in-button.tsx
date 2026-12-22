import clsx from "clsx";
import { useState } from "react";
import { useHistory } from "react-router-dom";
import { Button, Modal, TransitionablePortal } from "semantic-ui-react";

import SignInProvider from "../../contexts/sign-in-provider";
import { HOME_PATH } from "../../routes/paths";
import { InvitationLink } from "../../types/auth";
import SignInSection from "../sign-in-section";
import styles from "./sign-in-button.module.scss";

type Props = { invitation?: InvitationLink };

function SignInButton({ invitation }: Props) {
  const history = useHistory();
  const [isSignInOptionsOpened, setSignInOptionsOpened] = useState(
    Boolean(invitation),
  );

  const closeModal = () => {
    setSignInOptionsOpened(false);
    if (invitation) history.replace(HOME_PATH);
  };

  return (
    <div className={styles.signInButtonContainer}>
      <Button
        fluid
        className={clsx(styles.signInButton, styles.important)}
        content="Sign In"
        onClick={() => setSignInOptionsOpened(true)}
      />
      <TransitionablePortal
        open={isSignInOptionsOpened}
        transition={{ animation: "fade down" }}
      >
        <Modal
          open
          onClose={closeModal}
          size="mini"
          closeIcon
        >
          <SignInProvider invitation={invitation}>
            <SignInSection />
          </SignInProvider>
        </Modal>
      </TransitionablePortal>
    </div>
  );
}

export default SignInButton;
