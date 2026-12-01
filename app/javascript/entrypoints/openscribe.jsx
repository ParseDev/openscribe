import React from "react";
import { createRoot } from "react-dom/client";
import "../stylesheets/application.css";

// Placeholder entrypoint — Round 1 replaces this with the real app.
// Contract for the UI (see ~/work/briefs/openscribe/COMMON.md):
//   GET /api/visits, /api/visits/:id, POST/PATCH/DELETE
//   POST /api/visits/:id/generate  -> SSE (section_start | delta | done | error)
//   GET/PUT /api/settings, POST /api/settings/test, GET /api/catalog
//   POST /api/transcriptions (multipart "audio")
function Placeholder() {
  return (
    <div className="p-12 text-ink">
      <h1 className="text-3xl font-bold tracking-[-0.02em]">OpenScribe</h1>
      <p className="mt-2 text-slate-600">App shell is wired. The visit UI is built in Round 1.</p>
    </div>
  );
}

const el = document.getElementById("openscribe-app");
if (el) createRoot(el).render(<Placeholder />);
