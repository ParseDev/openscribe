import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  IconAlertCircle,
  IconArrowLeft,
  IconCalendar,
  IconChevronDown,
  IconCpu,
  IconNotes,
  IconPlayerStop,
  IconSettings,
  IconSparkles,
  IconStethoscope,
  IconTrash,
  IconUser,
} from "@tabler/icons-react";
import {
  createPatient,
  createVisit,
  currentUserEmail,
  deleteVisit,
  errorLink,
  fetchCatalog,
  fetchSettings,
  fetchVisit,
  fetchVisits,
  isHosted,
  streamGenerate,
  updateVisit,
} from "./api";
import { formatVisitDate } from "./markdown";
import Sidebar from "./components/Sidebar";
import TranscriptPanel from "./components/TranscriptPanel";
import NotePanel from "./components/NotePanel";
import SettingsModal from "./components/SettingsModal";
import PatientPicker from "./components/PatientPicker";
import Combobox from "./components/Combobox";
import SPECIALTIES from "./specialties";
import AccountMenu from "./components/AccountMenu";
import HostedNotice from "./components/HostedNotice";

const USER_EMAIL = currentUserEmail();
// Header metadata fields: read as text until hovered or focused.
const compactField =
  "py-1! pl-8! text-[12.5px]! border-transparent! bg-transparent! text-slate-600! hover:border-line! hover:bg-white! focus:border-sky! focus:bg-white! focus:text-ink!";
const HOSTED = isHosted();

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
  const [creatingVisit, setCreatingVisit] = useState(false);
  const [justCreatedId, setJustCreatedId] = useState(null);
  const [transcriptCollapsed, setTranscriptCollapsed] = useState(false);
  const [templateOverride, setTemplateOverride] = useState(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingNote, setStreamingNote] = useState(null);
  const [activeSectionKey, setActiveSectionKey] = useState(null);
  const [errorBanner, setErrorBannerText] = useState("");
  const [errorBannerLink, setErrorBannerLink] = useState(null);
  const setErrorBanner = useCallback((message, link = null) => {
    setErrorBannerText(message);
    setErrorBannerLink(message ? link : null);
  }, []);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const abortRef = useRef(null);
  const selectedRef = useRef(selectedId);
  const pendingTranscriptSave = useRef(null);
  const templateKey = templateOverride || visit?.note?.template || settings?.template || "soap";

  // Initial settings + catalog load
  useEffect(() => {
    let mounted = true;
    Promise.all([fetchSettings(), fetchCatalog()])
      .then(([s, c]) => {
        if (!mounted) return;
        setSettings(s);
        setCatalog(c);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchVisits(search, controller.signal)
        .then((list) => setVisits(list))
        .catch((error) => {
          if (error.name !== "AbortError") setErrorBanner("Could not load visits.");
        })
        .finally(() => {
          if (!controller.signal.aborted) setVisitsLoading(false);
        });
    }, search ? 160 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search]);

  // Load selected visit detail
  useEffect(() => {
    setUrlVisitId(selectedId);
    setConfirmDelete(false);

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
      })
      .catch((err) => {
        if (cancelled) return;
        setVisit(null);
        selectVisit(null);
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
        patient_id: updated.patient_id,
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

  const selectVisit = (id) => {
    if (id === selectedRef.current) return;
    handleStopStream();
    selectedRef.current = id;
    setErrorBanner("");
    setTemplateOverride(null);
    setVisit(null);
    setVisitLoading(Boolean(id));
    setSelectedId(id);
  };

  const acceptVisitUpdate = (updated, changes = updated) => {
    setVisit((current) => current?.id === updated.id ? { ...current, ...changes } : current);
    syncSummary(updated);
  };

  // New visits open straight away; the patient is attached afterwards.
  // Clinician and specialty carry over from the most recent visit.
  const handleNewVisit = async () => {
    if (creatingVisit) return;
    setCreatingVisit(true);
    try {
      const latest = visits[0];
      const created = await createVisit({
        status: "draft",
        provider_name: latest?.provider_name || null,
        specialty: latest?.specialty || null,
      });
      if (search) setSearch("");
      syncSummary(created);
      setJustCreatedId(created.id);
      selectVisit(created.id);
    } catch (err) {
      setErrorBanner(err.message || "Could not create visit.");
    } finally {
      setCreatingVisit(false);
    }
  };

  const handleVisitFields = async (changes) => {
    if (!visit) return;
    const id = visit.id;
    try {
      const updated = await updateVisit(id, changes);
      const fields = Object.fromEntries(
        [...Object.keys(changes), "patient_id", "patient_name"].map((key) => [key, updated[key]])
      );
      acceptVisitUpdate(updated, fields);
    } catch (err) {
      if (selectedRef.current === id) setErrorBanner(err.message || "Could not update visit.");
    }
  };

  const handleCreatePatient = async (name) => {
    try {
      const patient = await createPatient({ name });
      await handleVisitFields({ patient_id: patient.id });
    } catch (err) {
      setErrorBanner(err.message || "Could not create patient.");
    }
  };

  const clinicianOptions = [...new Set(visits.map((v) => v.provider_name).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );

  const handleSaveTranscript = async (nextTranscript) => {
    if (!visit) return;
    const save = { id: visit.id, promise: updateVisit(visit.id, { transcript: nextTranscript }) };
    pendingTranscriptSave.current = save;
    try {
      const updated = await save.promise;
      acceptVisitUpdate(updated, { transcript: updated.transcript });
    } finally {
      if (pendingTranscriptSave.current === save) pendingTranscriptSave.current = null;
    }
  };

  const handleStatusChange = async (nextStatus) => {
    if (!visit) return;
    try {
      const updated = await updateVisit(visit.id, { status: nextStatus });
      acceptVisitUpdate(updated, { status: updated.status });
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
    acceptVisitUpdate(updated, { note: updated.note });
  };

  const handleDeleteVisit = async () => {
    if (!visit) return;
    try {
      await deleteVisit(visit.id);
      setVisits((prev) => prev.filter((v) => v.id !== visit.id));
      if (selectedRef.current === visit.id) selectVisit(null);
    } catch (err) {
      setErrorBanner(err.message || "Could not delete visit.");
    }
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setActiveSectionKey(null);
    setStreamingNote(null);
  };

  const runGeneration = async ({ sectionKey = null } = {}) => {
    if (!visit || abortRef.current) return;
    let transcript = visit.transcript;
    try {
      const save = pendingTranscriptSave.current;
      if (save?.id === visit.id) transcript = (await save.promise).transcript;
    } catch {
      if (selectedRef.current === visit.id) setErrorBanner("Save the transcript before generating a note.");
      return;
    }
    if (selectedRef.current !== visit.id || abortRef.current) return;
    if (!transcript?.trim()) {
      setErrorBanner("Add a transcript first (record audio or paste text) before generating a note.");
      return;
    }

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

    try {
      await streamGenerate(visit.id, {
        template: templateKey,
        sectionKey,
        signal: controller.signal,
        onSectionStart: ({ key, title }) => {
          if (abortRef.current !== controller) return;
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
          if (abortRef.current !== controller) return;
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
      });
      const fresh = await fetchVisit(visit.id);
      if (abortRef.current === controller) {
        acceptVisitUpdate(fresh);
        setTemplateOverride(null);
      }
    } catch (err) {
      if (abortRef.current === controller && err.name !== "AbortError") {
        setErrorBanner(err.message || "Streaming connection interrupted.", errorLink(err.data));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setIsStreaming(false);
        setActiveSectionKey(null);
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
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-paper text-ink">
      {HOSTED && <HostedNotice />}
    <div className="flex min-h-0 w-full flex-1 overflow-hidden">
      <Sidebar
        visits={visits}
        loading={visitsLoading}
        selectedId={selectedId}
        search={search}
        onSearchChange={setSearch}
        onSelectVisit={selectVisit}
        hiddenOnMobile={Boolean(selectedId)}
        onNewVisit={handleNewVisit}
        creatingVisit={creatingVisit}
        onOpenSettings={() => setSettingsOpen(true)}
        settings={settings}
        catalog={catalog}
      />

      <div className={`${selectedId ? "flex" : "hidden md:flex"} min-w-0 flex-1 flex-col bg-paper`}>
        <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-line bg-paper px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-2 text-[13px] text-slate-500">
            <button
              type="button"
              onClick={() => selectVisit(null)}
              className="inline-flex min-h-10 items-center gap-1.5 font-semibold text-primary md:hidden"
            >
              <IconArrowLeft size={17} stroke={1.8} /> Visits
            </button>
            <span className="hidden font-medium text-ink md:inline">Workspace</span>
            {visit && (
              <>
                <span className="hidden text-slate-300 md:inline">/</span>
                <span className="hidden truncate font-medium text-slate-600 md:inline">
                  {visit.patient_name || "New visit"}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {providerNeedsSetup && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="hidden items-center gap-1.5 rounded-full border border-[#f4d7b6] bg-[#fef5ea] px-2.5 py-1 text-[11.5px] font-medium text-[#9a5514] hover:bg-[#fdecd7] md:inline-flex cursor-pointer"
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
              <span>Settings</span>
            </button>

            <AccountMenu email={USER_EMAIL} />
          </div>
        </header>

        {!selectedId ? (
          /* Calm empty selection state */
          <main className="flex flex-1 flex-col items-center justify-center px-8 py-12">
            <div className="max-w-md text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-muted text-primary">
                <IconNotes size={24} stroke={1.7} />
              </div>
              <h1 className="mt-4 text-balance text-[28px] font-bold leading-snug tracking-[-0.025em] text-ink">
                {visits.length > 0 || search
                  ? "Select a visit"
                  : "Start your first visit"}
              </h1>
              <p className="mt-2.5 text-[14.5px] leading-relaxed text-slate-500">
                {visits.length > 0 || search
                  ? "Choose a patient to open their transcript and note."
                  : "Record audio or paste a transcript to create a note."}
              </p>
              {errorBanner && <p className="mt-4 text-sm text-red-700" role="alert">{errorBanner}</p>}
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
          <main className="os-scroll flex min-h-0 flex-1 flex-col overflow-y-auto xl:overflow-hidden">

            <div className="shrink-0 border-b border-line bg-paper px-4 py-4 md:px-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 max-w-full">
                  <div className="flex flex-wrap items-center gap-3">
                    <PatientPicker
                      key={visit.id}
                      visit={visit}
                      autoOpen={justCreatedId === visit.id && !visit.patient_id}
                      disabled={isStreaming}
                      onAttach={(patientId) => handleVisitFields({ patient_id: patientId })}
                      onCreate={handleCreatePatient}
                      onDetach={() => handleVisitFields({ patient_id: null })}
                    />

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

                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-slate-500">
                    <div className="w-[190px]">
                      <Combobox
                        key={`clinician-${visit.id}`}
                        ariaLabel="Clinician"
                        placeholder="Add clinician"
                        value={visit.provider_name || ""}
                        options={clinicianOptions}
                        allowCustom
                        disabled={isStreaming}
                        emptyMessage="Type a clinician name"
                        icon={<IconUser size={14} stroke={1.8} />}
                        inputClassName={compactField}
                        onChange={(next) => {
                          if ((next || null) !== (visit.provider_name || null)) {
                            handleVisitFields({ provider_name: next || null });
                          }
                        }}
                      />
                    </div>
                    <div className="w-[230px]">
                      <Combobox
                        key={`specialty-${visit.id}`}
                        ariaLabel="Specialty"
                        placeholder="Add specialty"
                        value={visit.specialty || ""}
                        options={SPECIALTIES}
                        allowCustom
                        disabled={isStreaming}
                        icon={<IconStethoscope size={14} stroke={1.8} />}
                        inputClassName={compactField}
                        onChange={(next) => {
                          if ((next || null) !== (visit.specialty || null)) {
                            handleVisitFields({ specialty: next || null });
                          }
                        }}
                      />
                    </div>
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

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative inline-flex items-center">
                    <select
                      aria-label="Note template"
                      value={templateKey}
                      onChange={(e) => setTemplateOverride(e.target.value)}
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
                    {errorBannerLink && (
                      <a
                        href={errorBannerLink.href}
                        className="rounded-md border border-red-200 bg-white px-2.5 py-1 text-[12px] font-semibold text-red-700 hover:bg-red-100"
                      >
                        {errorBannerLink.label}
                      </a>
                    )}
                    {!errorBannerLink && /key|provider|model|settings|base url/i.test(errorBanner) && (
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

            <div className="flex flex-col items-stretch gap-5 p-4 md:p-6 xl:min-h-0 xl:flex-1 xl:flex-row xl:overflow-hidden">
              <div
                className={`flex min-h-0 flex-col ${
                  transcriptCollapsed ? "shrink-0 xl:w-auto" : "xl:w-[38%] xl:min-w-[280px] xl:max-w-[440px]"
                }`}
              >
                <TranscriptPanel
                  key={visit.id}
                  visit={visit}
                  collapsed={transcriptCollapsed}
                  onToggleCollapse={() => setTranscriptCollapsed((c) => !c)}
                  onSaveTranscript={handleSaveTranscript}
                  onTranscribed={(transcript) => setVisit((current) =>
                    current?.id === visit.id ? { ...current, transcript } : current)}
                  disabled={isStreaming}
                />
              </div>

              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <NotePanel
                  key={visit.id}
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
    </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        catalog={catalog}
        onSaved={setSettings}
      />
    </div>
  );
}
