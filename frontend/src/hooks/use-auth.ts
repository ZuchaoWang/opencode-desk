import type { PublicUser } from "@desk/contract";
import { useCallback } from "react";
import { useAppDispatch, useAppSelector } from "../store";
import type { AuthStatus } from "../store/auth-slice";
import { signIn, signOut } from "../store/auth-slice";

export interface UseAuth {
  token: string | null;
  user: PublicUser | null;
  status: AuthStatus;
  isAuthenticated: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
}

export function useAuth(): UseAuth {
  const dispatch = useAppDispatch();
  const { token, user, status } = useAppSelector((state) => state.auth);

  const login = useCallback(
    async (username: string, password: string) => {
      await dispatch(signIn({ username, password })).unwrap();
    },
    [dispatch],
  );

  const logout = useCallback(() => {
    void dispatch(signOut());
  }, [dispatch]);

  return {
    token,
    user,
    status,
    isAuthenticated: status === "authenticated",
    login,
    logout,
  };
}
