import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import "./styles.css";
import { isTauri } from "./lib/ipc";

if (!isTauri()) {
  document.documentElement.classList.add("is-browser");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
