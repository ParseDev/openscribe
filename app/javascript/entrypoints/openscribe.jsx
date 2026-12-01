import React from "react";
import { createRoot } from "react-dom/client";
import "../stylesheets/application.css";
import App from "../openscribe/App";

const el = document.getElementById("openscribe-app");
if (el) {
  createRoot(el).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
