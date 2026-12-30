import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { App } from "./App";
import "./styles/global.css";
import "./styles/app.css";
import "./styles/marca.css";
import "./modules/users/access-profiles.css";
import "./styles/ondas-web.css";
import "./modules/appearance/theme.boot";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
