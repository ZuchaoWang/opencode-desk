import { configureStore } from "@reduxjs/toolkit";
import { useDispatch, useSelector } from "react-redux";
import { deskApi } from "../api/deskApi";
import { authReducer } from "./auth-slice";
import { connectionReducer } from "./connection-slice";
import { conversationReducer } from "./conversation-slice";
import { loadUiState, uiReducer } from "./ui-slice";

export const store = configureStore({
  reducer: {
    auth: authReducer,
    ui: uiReducer,
    connection: connectionReducer,
    conversation: conversationReducer,
    [deskApi.reducerPath]: deskApi.reducer,
  },
  // Language and panel sizes are restored before the first render so the
  // interface never flashes the default language.
  preloadedState: { ui: loadUiState() },
  middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(deskApi.middleware),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

export const useAppDispatch = useDispatch.withTypes<AppDispatch>();
export const useAppSelector = useSelector.withTypes<RootState>();
