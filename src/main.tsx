import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { isMacPlatform } from "./lib/shortcuts";
import App from "./App";
import { FinderPdfPreview } from "./components/FinderPdfPreview";
import "./styles.css";
import { isTauri } from "./lib/ipc";

if (!isTauri()) {
  document.documentElement.classList.add("is-browser");
} else if (isMacPlatform()) {
  document.documentElement.classList.add("is-mac-window");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    {isTauri() && isMacPlatform() && <FinderPdfPreview />}
  </StrictMode>,
);
