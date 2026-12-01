import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  IconAlertCircle,
  IconCalendar,
  IconChevronDown,
  IconCpu,
  IconNotes,
  IconPlayerStop,
  IconPlus,
  IconSettings,
  IconSparkles,
  IconStethoscope,
  IconTrash,
  IconUser,
} from "@tabler/icons-react";
import {
  createVisit,
  deleteVisit,
  fetchCatalog,
  fetchSettings,
  fetchVisit,
  fetchVisits,
  streamGenerate,
  updateVisit,
} from "./api";
import { formatVisitDate } from "./markdown";
import Sidebar from "./components/Sidebar";
import TranscriptPanel from "./components/TranscriptPanel";
import NotePanel from "./components/NotePanel";
import SettingsModal from "./components/SettingsModal";
import NewVisitModal from "./components/NewVisitModal";

function getInitialVisitId() {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("visit");
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function setUrlVisitId(id) {
  const url = new URL(window.location.href);
  if (id) {
    url.searchParams.set("visit", String(id));
  } else {
    url.searchParams.delete("visit");
  }
  window.history.replaceState({}, "", url.toString());
}

export default function App() {
  const [visits, setVisits] = useState([]);
  const [visitsLoading, setVisitsLoading] = useState(true);
  const [search, setSearch] = useState("");

  const [selectedId, setSelectedId] = useState(() => getInitialVisitId());
  const [visit, setVisit] = useState(null);
  const [visitLoading, setVisitLoading] = useState(false);

  const [settings, setSettings] = useState(null);
  const [catalog, setCatalog] = useState(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newVisitOpen, setNewVisitOpen] = useState(false);
  const [transcriptCollapsed, setTranscriptCollapsed] = useState(false);
  const [templateKey, setTemplateKey] = useState("soap");

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingNote, setStreamingNote] = useState(null);
  const [activeSectionKey, setActiveSectionKey] = useState(null);
  const [errorBanner, setErrorBanner] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const abortRef = useRef(null);

  // Initial settings + catalog load
  useEffect(() => {
    let mounted = true;
    Promise.all([fetchSettings(), fetchCatalog()])
      .then(([s, c]) => {
        if (!mounted) return;
        setSettings(s);
        setCatalog(c);
        if (s?.template) setTemplateKey(s.template);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  // Load visits (debounced on search)
  const loadVisits = useCallback(async (q = "") => {
    try {
      const list = await fetchVisits(q);
      setVisits(list);
    } catch {
      // keep existing
    } finally {
      setVisitsLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadVisits(search);
    }, search ? 160 : 0);
    return () => clearTimeout(timer);
  }, [search, loadVisits]);

  // Load selected visit detail
  useEffect(() => {
    setUrlVisitId(selectedId);
    setConfirmDelete(false);
    setErrorBanner("");

    if (!selectedId) {
      setVisit(null);
      return;
    }

    let cancelled = false;
    setVisitLoading(true);
    fetchVisit(selectedId)
      .then((data) => {
        if (cancelled) return;
        setVisit(data);
        if (data?.note?.template) {
          setTemplateKey(data.note.template);
        } else if (settings?.template) {
          setTemplateKey(settings.template);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setVisit(null);
        setSelectedId(null);
        setErrorBanner(err.message || "Could not load visit.");
      })
      .finally(() => {
        if (!cancelled) setVisitLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        document.querySelector('input[aria-label="Search visits"]')?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const syncSummary = useCallback((updated) => {
    setVisits((prev) => {
      const exists = prev.some((v) => v.id === updated.id);
      const item = {
        id: updated.id,
        patient_name: updated.patient_name,
        provider_name: updated.provider_name,
        specialty: updated.specialty,
        occurred_at: updated.occurred_at,
        status: updated.status,
        model_used: updated.model_used,
        updated_at: updated.updated_at,
        has_note: Boolean(updated.note),
        preview: updated.note?.sections?.[0]?.markdown?.slice(0, 120) || "",
      };
      if (!exists) return [item, ...prev];
      return prev.map((v) => (v.id === updated.id ? { ...v, ...item } : v));
    });
  }, []);

  const handleCreateVisit = async (payload) => {
    const created = await createVisit(payload);
    syncSummary(created);
    setSelectedId(created.id);
    setVisit(created);
  };

  const handleSaveTranscript = async (nextTranscript) => {
    if (!visit) return;
    const updated = await updateVisit(visit.id, { transcript: nextTranscript });
    setVisit(updated);
    syncSummary(updated);
  };

  const handleStatusChange = async (nextStatus) => {
    if (!visit) return;
    try {
      const updated = await updateVisit(visit.id, { status: nextStatus });
      setVisit(updated);
      syncSummary(updated);
    } catch (err) {
      setErrorBanner(err.message || "Could not update status.");
    }
  };

  const handleSaveSection = async (sectionKey, markdown) => {
    if (!visit) return;
    const currentNote = visit.note || { template: templateKey, sections: [] };
    const nextSections = (currentNote.sections || []).map((s) =>
      s.key === sectionKey ? { ...s, markdown } : s
    );
    const nextNote = {
      template: currentNote.template || templateKey,
      sections: nextSections,
    };
    const updated = await updateVisit(visit.id, { note: nextNote });
    setVisit(updated);
    syncSummary(updated);
  };

  const handleDeleteVisit = async () => {
    if (!visit) return;
    try {
      await deleteVisit(visit.id);
      setVisits((prev) => prev.filter((v) => v.id !== visit.id));
      setSelectedId(null);
      setVisit(null);
      setConfirmDelete(false);
    } catch (err) {
      setErrorBanner(err.message || "Could not delete visit.");
    }
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setActiveSectionKey(null);
  };

  const runGeneration = async ({ sectionKey = null } = {}) => {
    if (!visit) return;
    if (!visit.transcript || !visit.transcript.trim()) {
      setErrorBanner("Add a transcript first (record audio or paste text) before generating a note.");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setErrorBanner("");
    setIsStreaming(true);
    setActiveSectionKey(sectionKey);

    if (sectionKey && visit.note?.sections) {
      // Regenerate a single section in place while keeping others visible
      setStreamingNote({
        template: visit.note.template || templateKey,
        sections: visit.note.sections.map((s) =>
          s.key === sectionKey ? { ...s, markdown: "" } : { ...s }
        ),
      });
    } else {
      // Fresh full note generation
      setStreamingNote({ template: templateKey, sections: [] });
    }

    let failed = false;

    try {
      await streamGenerate(visit.id, {
        template: templateKey,
        sectionKey,
        signal: controller.signal,
        onSectionStart: ({ key, title }) => {
          setActiveSectionKey(key);
          setStreamingNote((prev) => {
            const base = prev || { template: templateKey, sections: [] };
            const idx = base.sections.findIndex((s) => s.key === key);
            if (idx >= 0) {
              const next = base.sections.map((s, i) =>
                i === idx ? { ...s, title: title || s.title, markdown: "" } : s
              );
              return { ...base, sections: next };
            }
            return {
              ...base,
              sections: [...base.sections, { key, title, markdown: "" }],
            };
          });
        },
        onDelta: ({ key, text }) => {
          setActiveSectionKey(key);
          setStreamingNote((prev) => {
            const base = prev || { template: templateKey, sections: [] };
            const idx = base.sections.findIndex((s) => s.key === key);
            if (idx === -1) {
              return {
                ...base,
                sections: [...base.sections, { key, title: key, markdown: text }],
              };
            }
            const next = base.sections.map((s, i) =>
              i === idx ? { ...s, markdown: (s.markdown || "") + text } : s
            );
            return { ...base, sections: next };
          });
        },
        onDone: async () => {
          // Reload persisted visit so canonical note, status, and model_used match SQLite
          try {
            const fresh = await fetchVisit(visit.id);
            setVisit(fresh);
            syncSummary(fresh);
          } catch {
            // ignore
          }
        },
        onError: (message) => {
          failed = true;
          setErrorBanner(message || "Note generation failed.");
        },
      });
    } catch (err) {
      if (err.name !== "AbortError") {
        failed = true;
        setErrorBanner(err.message || "Streaming connection interrupted.");
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
      setActiveSectionKey(null);
      if (failed) {
        setStreamingNote(null);
      } else {
        setStreamingNote(null);
      }
    }
  };

  const displayedNote = isStreaming ? streamingNote : visit?.note;
  const templatesMap = catalog?.templates || {
    soap: { label: "SOAP note" },
    full: { label: "Full note" },
    procedure: { label: "Procedure note" },
  };

  const providerNeedsSetup =
    settings &&
    catalog?.providers?.[settings.provider]?.needs_key &&
    !settings.api_key_set;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-paper text-ink">
      {/* Left 300px sidebar */}
      <Sidebar
        visits={visits}
        loading={visitsLoading}
        selectedId={selectedId}
        search={search}
        onSearchChange={setSearch}
        onSelectVisit={(id) => {
          if (isStreaming) handleStopStream();
          setSelectedId(id);
        }}
        onNewVisit={() => setNewVisitOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        settings={settings}
        catalog={catalog}
      />

      {/* Right main pane */}
      <div className="flex min-w-0 flex-1 flex-col bg-paper">
        {/* Top utility bar */}
        <header className="flex h-13 shrink-0 items-center justify-between border-b border-line bg-paper px-6">
          <div className="flex items-center gap-2 text-[13px] text-slate-500 min-w-0">
            <span className="font-medium text-ink">Workspace</span>
            {visit && (
              <>
                <span className="text-slate-300">/</span>
                <span className="truncate font-medium text-slate-600">
                  {visit.patient_name}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {providerNeedsSetup && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#f4d7b6] bg-[#fef5ea] px-2.5 py-1 text-[11.5px] font-medium text-[#9a5514] hover:bg-[#fdecd7] cursor-pointer"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                <span>Add API key</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Open settings"
              title="Settings (provider, model, API key)"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1.5 text-[12.5px] font-medium text-ink transition hover:border-[#c7d9fc] hover:bg-[#f7faff] cursor-pointer"
            >
              <IconSettings size={16} stroke={1.8} className="text-slate-600" />
              <span className="hidden sm:inline">Settings</span>
            </button>
          </div>
        </header>

        {/* Main workspace content */}
        {!selectedId ? (
          /* Calm empty selection state */
          <main className="flex flex-1 flex-col items-center justify-center px-8 py-12">
            <div className="max-w-md text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-muted text-primary">
                <IconNotes size={24} stroke={1.7} />
              </div>
              <span className="os-eyebrow mt-5 block text-[#a9631c]">
                OpenScribe Workspace
              </span>
              <h1 className="mt-2 text-balance text-[25px] font-bold leading-snug tracking-[-0.025em] text-ink">
                {visits.length > 0
                  ? "Select a visit to review its note"
                  : "Start your first clinical visit"}
              </h1>
              <p className="mt-2.5 text-[14.5px] leading-relaxed text-slate-500">
                {visits.length > 0
                  ? "Pick a patient from the sidebar to inspect the transcript and Markdown note, or create a new encounter."
                  : "Record encounter audio, paste a transcript, and stream structured SOAP notes directly from your configured LLM."}
              </p>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setNewVisitOpen(true)}
                  className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-[14px] font-semibold text-white transition hover:bg-primary-hover cursor-pointer"
                >
                  <IconPlus size={16} stroke={2.2} />
                  <span>New visit</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-line bg-white px-4 py-2.5 text-[14px] font-medium text-ink transition hover:border-[#c7d9fc] cursor-pointer"
                >
                  <IconSettings size={16} stroke={1.8} />
                  <span>Configure LLM</span>
                </button>
              </div>
            </div>
          </main>
        ) : visitLoading ? (
          /* Loading skeleton for visit detail */
          <main className="flex flex-1 flex-col gap-5 p-6">
            <div className="animate-pulse border-b border-line pb-5">
              <div className="h-7 w-52 rounded-lg bg-slate-200/80" />
              <div className="mt-3 flex gap-3">
                <div className="h-4 w-28 rounded bg-slate-100" />
                <div className="h-4 w-32 rounded bg-slate-100" />
              </div>
            </div>
            <div className="grid flex-1 grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="animate-pulse rounded-xl border border-line bg-[#f6f5f1] p-4 lg:col-span-5">
                <div className="h-4 w-24 rounded bg-slate-200" />
                <div className="mt-4 space-y-2.5">
                  <div className="h-3 w-full rounded bg-slate-200/70" />
                  <div className="h-3 w-5/6 rounded bg-slate-200/70" />
                  <div className="h-3 w-4/6 rounded bg-slate-200/70" />
                </div>
              </div>
              <div className="space-y-3 lg:col-span-7">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="animate-pulse rounded-xl border border-line bg-white p-4"
                  >
                    <div className="h-4 w-28 rounded bg-slate-200" />
                    <div className="mt-3 h-3 w-full rounded bg-slate-100" />
                    <div className="mt-2 h-3 w-3/4 rounded bg-slate-100" />
                  </div>
                ))}
              </div>
            </div>
          </main>
        ) : visit ? (
          /* Selected visit workspace */
          <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Visit Header */}
            <div className="shrink-0 border-b border-line bg-paper px-6 py-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-3">
                    <h1 className="truncate text-[23px] font-bold leading-tight tracking-[-0.025em] text-ink">
                      {visit.patient_name}
                    </h1>

                    {/* Status selector */}
                    <div className="relative inline-flex items-center">
                      <select
                        aria-label="Visit status"
                        value={visit.status}
                        onChange={(e) => handleStatusChange(e.target.value)}
                        disabled={isStreaming}
                        className={`appearance-none rounded-full border py-1 pr-7 pl-3 text-[11.5px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-sky cursor-pointer ${
                          visit.status === "done"
                            ? "border-[#c4e4d3] bg-[#edf7f2] text-success"
                            : visit.status === "in_review"
                            ? "border-[#f4d7b6] bg-[#fef5ea] text-[#9a5514]"
                            : "border-line bg-muted text-slate-600"
                        }`}
                      >
                        <option value="draft">Draft</option>
                        <option value="in_review">In review</option>
                        <option value="done">Done</option>
                      </select>
                      <IconChevronDown
                        size={13}
                        stroke={2}
                        className="pointer-events-none absolute right-2 text-current opacity-70"
                      />
                    </div>
                  </div>

                  {/* Metadata row */}
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-slate-500">
                    {visit.provider_name && (
                      <span className="inline-flex items-center gap-1.5">
                        <IconUser size={14} stroke={1.8} className="text-slate-400" />
                        {visit.provider_name}
                      </span>
                    )}
                    {visit.specialty && (
                      <span className="inline-flex items-center gap-1.5">
                        <IconStethoscope size={14} stroke={1.8} className="text-slate-400" />
                        {visit.specialty}
                      </span>
                    )}
                    {visit.occurred_at && (
                      <span className="inline-flex items-center gap-1.5">
                        <IconCalendar size={14} stroke={1.8} className="text-slate-400" />
                        {formatVisitDate(visit.occurred_at)}
                      </span>
                    )}
                    {visit.model_used && (
                      <span
                        data-testid="model-badge"
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-muted/80 px-2 py-0.5 font-mono text-[11px] text-slate-600"
                      >
                        <IconCpu size={12} stroke={1.8} className="text-primary" />
                        {visit.model_used}
                      </span>
                    )}
                  </div>
                </div>

                {/* Top-right actions: Template picker + Generate CTA + Delete */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative inline-flex items-center">
                    <select
                      aria-label="Note template"
                      value={templateKey}
                      onChange={(e) => setTemplateKey(e.target.value)}
                      disabled={isStreaming}
                      className="appearance-none rounded-lg border border-line bg-white py-2 pr-8 pl-3 text-[13px] font-medium text-ink focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70 cursor-pointer"
                    >
                      {Object.entries(templatesMap).map(([key, meta]) => (
                        <option key={key} value={key}>
                          {meta.label}
                        </option>
                      ))}
                    </select>
                    <IconChevronDown
                      size={14}
                      stroke={1.9}
                      className="pointer-events-none absolute right-2.5 text-slate-400"
                    />
                  </div>

                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={handleStopStream}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-[13.5px] font-semibold text-red-700 transition hover:bg-red-100 cursor-pointer"
                    >
                      <IconPlayerStop size={15} stroke={2.1} />
                      <span>Stop</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => runGeneration()}
                      data-testid="generate-note-btn"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover focus:outline-none focus:ring-2 focus:ring-sky focus:ring-offset-1 cursor-pointer"
                    >
                      <IconSparkles size={15} stroke={2} />
                      <span>Generate note</span>
                    </button>
                  )}

                  {confirmDelete ? (
                    <div className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1">
                      <button
                        type="button"
                        onClick={handleDeleteVisit}
                        className="rounded px-1.5 py-0.5 text-[12px] font-semibold text-red-700 hover:bg-red-100 cursor-pointer"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="rounded px-1.5 py-0.5 text-[12px] text-slate-600 hover:bg-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      disabled={isStreaming}
                      title="Delete visit"
                      aria-label="Delete visit"
                      className="rounded-lg border border-line bg-white p-2 text-slate-400 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:opacity-40 cursor-pointer"
                    >
                      <IconTrash size={15} stroke={1.8} />
                    </button>
                  )}
                </div>
              </div>

              {/* Inline error banner */}
              {errorBanner && (
                <div
                  role="alert"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-700"
                >
                  <div className="flex items-start gap-2">
                    <IconAlertCircle size={16} stroke={2} className="mt-0.5 shrink-0" />
                    <span>{errorBanner}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {/key|provider|model|settings|base url/i.test(errorBanner) && (
                      <button
                        type="button"
                        onClick={() => setSettingsOpen(true)}
                        className="rounded-md border border-red-200 bg-white px-2.5 py-1 text-[12px] font-semibold text-red-700 hover:bg-red-100 cursor-pointer"
                      >
                        Open Settings
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setErrorBanner("")}
                      className="text-[12px] font-medium text-red-500 hover:text-red-800 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Two-column body: Transcript + Note */}
            <div className="flex min-h-0 flex-1 gap-5 overflow-hidden p-6">
              <div
                className={`flex min-h-0 flex-col transition-all ${
                  transcriptCollapsed ? "w-auto shrink-0" : "w-[38%] min-w-[280px] max-w-[440px]"
                }`}
              >
                <TranscriptPanel
                  visit={visit}
                  collapsed={transcriptCollapsed}
                  onToggleCollapse={() => setTranscriptCollapsed((c) => !c)}
                  onSaveTranscript={handleSaveTranscript}
                  disabled={isStreaming}
                />
              </div>

              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <NotePanel
                  visit={visit}
                  note={displayedNote}
                  catalog={catalog}
                  isStreaming={isStreaming}
                  activeSectionKey={activeSectionKey}
                  onSaveSection={handleSaveSection}
                  onGenerateFull={() => runGeneration()}
                  onRegenerateSection={(sectionKey) => runGeneration({ sectionKey })}
                />
              </div>
            </div>
          </main>
        ) : null}
      </div>

      {/* Modals */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        catalog={catalog}
        onSaved={(updated) => {
          setSettings(updated);
          if (updated?.template && !visit?.note) {
            setTemplateKey(updated.template);
          }
        }}
      />

      <NewVisitModal
        open={newVisitOpen}
        onClose={() => setNewVisitOpen(false)}
        onCreate={handleCreateVisit}
      />
    </div>
  );
}
