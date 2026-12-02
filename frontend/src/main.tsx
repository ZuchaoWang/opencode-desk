import "@mantine/core/styles.css";
import "./styles/global.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { store } from "./store";
import { initAuth } from "./store/auth-slice";

// Validate a stored session before the first protected render. The auth slice
// moves to `anonymous` on 401 and to `authenticated` on success.
void store.dispatch(initAuth());

const container = document.getElementById("root");
if (container === null) throw new Error("the application root element is missing");
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The service worker caches the shell and hashed assets; it never caches API
// responses. Disabled in development so edits are always fresh.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("sw.js").catch(() => undefined);
  });
}
