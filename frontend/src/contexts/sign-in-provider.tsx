import {
  createContext,
  Dispatch,
  ReactNode,
  SetStateAction,
  useEffect,
  useMemo,
  useState,
} from "react";

import { useInvitationDetails } from "../custom-hooks/api/auth-api";
import { InvitationLink, LoginDetails } from "../types/auth";

type SignInContextType = {
  isPasswordSignIn: boolean;
  setPasswordSignIn: Dispatch<SetStateAction<boolean>>;
  inputEmail: string;
  setInputEmail: Dispatch<SetStateAction<string>>;
  loginDetails?: LoginDetails;
  setLoginDetails: Dispatch<SetStateAction<LoginDetails | undefined>>;
  invitation?: InvitationLink;
  invitationLoading: boolean;
  invitationError?: string;
};

export const SignInContext = createContext<SignInContextType>({
  isPasswordSignIn: false,
  setPasswordSignIn: () => {
    throw new Error("setPasswordSignIn not defined.");
  },
  inputEmail: "",
  invitationLoading: false,
  setInputEmail: () => {
    throw new Error("setInputEmail not defined.");
  },
  setLoginDetails: () => {
    throw new Error("setLoginDetails not defined.");
  },
});

type Props = {
  children: ReactNode;
  invitation?: InvitationLink;
};

function SignInProvider({ children, invitation }: Props) {
  const [isPasswordSignIn, setPasswordSignIn] = useState(Boolean(invitation));
  const [inputEmail, setInputEmail] = useState("");
  const [loginDetails, setLoginDetails] = useState<LoginDetails>();
  const [invitationError, setInvitationError] = useState<string>();
  const invitationId = invitation?.id;
  const invitationToken = invitation?.token;
  const { loading: invitationLoading, getInvitationDetails } =
    useInvitationDetails(invitationId ?? "");

  useEffect(() => {
    if (!invitationId) return;
    let active = true;
    getInvitationDetails(invitationToken ?? "")
      .then(({ email }) => {
        if (!active) return;
        setLoginDetails({ email });
        setInputEmail(email);
      })
      .catch(() => {
        if (active) setInvitationError("Invitation link is invalid or expired.");
      });
    return () => {
      active = false;
    };
  }, [invitationId, invitationToken, getInvitationDetails]);

  const contextValue = useMemo(
    () => ({
      isPasswordSignIn,
      setPasswordSignIn,
      inputEmail,
      setInputEmail,
      loginDetails,
      setLoginDetails,
      invitation,
      invitationLoading,
      invitationError,
    }),
    [
      isPasswordSignIn,
      inputEmail,
      loginDetails,
      invitation,
      invitationLoading,
      invitationError,
    ],
  );

  return (
    <SignInContext.Provider value={contextValue}>
      {children}
    </SignInContext.Provider>
  );
}

export default SignInProvider;
