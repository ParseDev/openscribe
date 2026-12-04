import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  IconAlertCircle,
  IconAlignLeft,
  IconArrowLeft,
  IconLoader2,
  IconMicrophone,
  IconNotes,
  IconPencil,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerStop,
  IconSettings,
  IconSparkles,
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
  streamGenerate,
  updateVisit,
} from "./api";
import Sidebar from "./components/Sidebar";
import TranscriptPanel, { formatTimer, LevelMeter } from "./components/TranscriptPanel";
import useRecorder from "./useRecorder";
import NotePanel from "./components/NotePanel";
import SettingsModal from "./components/SettingsModal";
import PatientPicker from "./components/PatientPicker";
import VisitRail from "./components/VisitRail";
import AccountMenu from "./components/AccountMenu";

const USER_EMAIL = currentUserEmail();

// The workspace lives at /visits; /visits/:uuid opens one visit.
const VISIT_PATH = /^\/visits\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

function visitIdFromPath(pathname = window.location.pathname) {
  const match = pathname.match(VISIT_PATH);
  return match ? match[1].toLowerCase() : null;
}

function setUrlVisitId(id) {
  const path = id ? `/visits/${id}` : "/visits";
  if (window.location.pathname !== path) window.history.pushState({}, "", path);
}

export default function App() {
  const [visits, setVisits] = useState([]);
  const [visitsLoading, setVisitsLoading] = useState(true);
  const [search, setSearch] = useState("");

  const [selectedId, setSelectedId] = useState(() => visitIdFromPath());
  const [visit, setVisit] = useState(null);
  const [visitLoading, setVisitLoading] = useState(false);

  const [settings, setSettings] = useState(null);
  const [catalog, setCatalog] = useState(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [creatingVisit, setCreatingVisit] = useState(false);
  // null = automatic: Note when the visit has one, otherwise Transcript.
  const [tab, setTab] = useState(null);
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
  const visitRef = useRef(visit);
  visitRef.current = visit;

  // Each transcribed segment returns the visit's full transcript.
  const recorder = useRecorder({
    onTranscript: (id, transcript) => {
      setVisit((current) => (current?.id === id ? { ...current, transcript } : current));
    },
  });
  const templatesMap = catalog?.templates || {
    soap: { label: "SOAP note" },
    full: { label: "Full note" },
    procedure: { label: "Procedure note" },
  };
  // A deleted custom template can still be named by an old note or setting.
  const knownTemplate = (key) => (key && (!catalog || templatesMap[key]) ? key : null);
  const templateKey =
    knownTemplate(templateOverride) ||
    knownTemplate(visit?.note?.template) ||
    knownTemplate(settings?.template) ||
    "soap";

  const refreshCatalog = useCallback(() => fetchCatalog().then(setCatalog).catch(() => {}), []);
  const handleTemplateDeleted = useCallback(
    (key, result) => {
      refreshCatalog();
      setTemplateOverride((current) => (current === key ? null : current));
      if (result?.default_reset) {
        setSettings((current) => (current ? { ...current, template: result.default || "soap" } : current));
      }
    },
    [refreshCatalog]
  );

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
    setTab(null);
    setVisit(null);
    setVisitLoading(Boolean(id));
    setSelectedId(id);
  };

  // Back/forward between /visits URLs.
  const selectVisitRef = useRef(selectVisit);
  selectVisitRef.current = selectVisit;
  useEffect(() => {
    const onPopState = () => selectVisitRef.current(visitIdFromPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const acceptVisitUpdate = (updated, changes = updated) => {
    setVisit((current) => current?.id === updated.id ? { ...current, ...changes } : current);
    syncSummary(updated);
  };

  // New visits open straight away and start recording; the patient can be
  // attached at any point. Clinician and specialty carry over from the most
  // recent visit.
  const handleNewVisit = async () => {
    if (creatingVisit) return;
    setCreatingVisit(true);
    // A visit still recording is wrapped up (its audio is kept) first.
    if (recorder.active) await recorder.finish();
    const latest = visits[0];
    const creating = createVisit({
      status: "draft",
      provider_name: latest?.provider_name || null,
      specialty: latest?.specialty || null,
    });
    // Ask for the microphone in the same click that created the visit.
    const recording = recorder.start(creating.then((v) => v.id).catch(() => null));
    try {
      const created = await creating;
      if (search) setSearch("");
      syncSummary(created);
      selectVisit(created.id);
      setTab("transcript");
      const started = await recording;
      if (!started.ok && started.error && selectedRef.current === created.id) setErrorBanner(started.error, started.link);
    } catch (err) {
      setErrorBanner(err.message || "Could not create visit.");
    } finally {
      setCreatingVisit(false);
    }
  };

  const handleStartRecording = async () => {
    if (!visit || recorder.active) return;
    const id = visit.id;
    setTab("transcript");
    const started = await recorder.start(id);
    if (!started.ok && started.error && selectedRef.current === id) setErrorBanner(started.error, started.link);
  };

  // One step: stop recording, wait for the last words, write the note.
  const handleFinishVisit = async () => {
    const { visitId: id, failed, error, link } = await recorder.finish();
    if (!id) return;
    let fresh;
    try {
      fresh = await fetchVisit(id);
    } catch {
      return;
    }
    if (selectedRef.current !== id) return;
    setVisit((current) => (current?.id === id ? { ...current, transcript: fresh.transcript } : current));
    if (failed > 0) {
      // Say why (for example out of credits) rather than only "retry".
      setErrorBanner(
        error
          ? `${error.replace(/\.?$/, ".")} The untranscribed audio is kept: use Retry under the transcript, then create the note.`
          : "Part of the recording is not transcribed yet. Use Retry under the transcript, then create the note.",
        link
      );
      return;
    }
    if (fresh.transcript?.trim()) runGeneration({ transcript: fresh.transcript });
    else setErrorBanner("No speech was picked up. Check the microphone, or paste the transcript.");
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

  const attachPatient = (patientId) => handleVisitFields({ patient_id: patientId });
  const detachPatient = () => handleVisitFields({ patient_id: null });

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

  const runGeneration = async ({ sectionKey = null, transcript: knownTranscript } = {}) => {
    const visit = visitRef.current;
    if (!visit || abortRef.current) return;
    let transcript = knownTranscript ?? visit.transcript;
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
    setTab("note");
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
  const recordingHere = recorder.active && visit && recorder.visitId === visit.id;
  const recordingElsewhere = recorder.active && recorder.visitId && recorder.visitId !== selectedId;
  const recordingVisit = recordingElsewhere ? visits.find((v) => v.id === recorder.visitId) : null;
  const hasTranscript = Boolean(visit?.transcript?.trim());
  const activeTab = tab || (!recordingHere && (visit?.note?.sections?.length || isStreaming) ? "note" : "transcript");
  const providerNeedsSetup =
    settings &&
    catalog?.providers?.[settings.provider]?.needs_key &&
    !settings.api_key_set;

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-paper text-ink">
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

        {recordingElsewhere && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-red-100 bg-red-50 px-4 py-2 text-[13px] text-red-800 md:px-6" role="status">
            <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
            <span className="min-w-0 flex-1 truncate">
              Recording {recordingVisit?.patient_name || "another visit"} · {formatTimer(recorder.elapsed)}
            </span>
            <button
              type="button"
              onClick={() => selectVisit(recorder.visitId)}
              className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-red-700 hover:bg-red-100 cursor-pointer"
            >
              Back to recording
            </button>
          </div>
        )}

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
                  ? "Open a visit from the list, or start a new one."
                  : "Talk with your patient; the note writes itself when you stop."}
              </p>
              <button
                type="button"
                onClick={handleNewVisit}
                disabled={creatingVisit}
                className="mt-6 inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-[14.5px] font-semibold text-white transition hover:bg-primary-hover focus:outline-none focus:ring-2 focus:ring-sky focus:ring-offset-1 disabled:opacity-70 cursor-pointer"
              >
                <IconMicrophone size={18} stroke={2} />
                <span>Start a visit</span>
              </button>
              <p className="mt-2.5 text-[12.5px] text-slate-500">Recording starts right away. Add the patient whenever you like.</p>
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
          <main className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-muted/60 px-3 py-2 md:px-5">
              <PatientPicker
                key={visit.id}
                visit={visit}
                disabled={isStreaming}
                onAttach={attachPatient}
                onCreate={handleCreatePatient}
                onDetach={detachPatient}
              />
              <div role="tablist" aria-label="Visit views" className="flex items-center gap-1">
                {[
                  ["transcript", "Transcript", IconAlignLeft],
                  ["note", "Note", IconPencil],
                ].map(([key, label, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === key}
                    onClick={() => setTab(key)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[14px] font-medium transition cursor-pointer ${
                      activeTab === key ? "bg-white text-ink shadow-sm" : "text-slate-500 hover:bg-white/70 hover:text-ink"
                    }`}
                  >
                    <Icon size={16} stroke={1.8} />
                    {label}
                  </button>
                ))}
              </div>

              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                {recordingHere ? (
                  <>
                    <span
                      className={`inline-flex h-10 items-center gap-2 rounded-xl px-3 text-[14px] font-semibold tabular-nums ${
                        recorder.status === "paused" ? "bg-white text-slate-600" : "bg-red-50 text-red-700"
                      }`}
                      data-testid="recording-timer"
                    >
                      {recorder.status === "paused" ? (
                        <IconPlayerPause size={15} stroke={2} />
                      ) : (
                        <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" />
                      )}
                      {formatTimer(recorder.elapsed)}
                      <LevelMeter level={recorder.level} active={recorder.status === "recording"} />
                    </span>
                    {recorder.status === "paused" ? (
                      <button
                        type="button"
                        onClick={recorder.resume}
                        className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 text-[14px] font-semibold text-ink transition hover:border-[#c7d9fc] cursor-pointer"
                      >
                        <IconPlayerPlay size={16} stroke={2} />
                        <span>Resume</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={recorder.pause}
                        disabled={recorder.status !== "recording"}
                        aria-label="Pause recording"
                        className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 text-[14px] font-semibold text-ink transition hover:border-[#c7d9fc] disabled:opacity-50 cursor-pointer"
                      >
                        <IconPlayerPause size={16} stroke={2} />
                        <span className="hidden sm:inline">Pause</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleFinishVisit}
                      disabled={recorder.status === "finishing" || recorder.status === "starting"}
                      key="finish-visit-btn"
                      data-testid="finish-visit-btn"
                      className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-[14px] font-semibold text-white transition hover:bg-primary-hover focus:outline-none focus:ring-2 focus:ring-sky focus:ring-offset-1 disabled:opacity-80 cursor-pointer"
                    >
                      {recorder.status === "finishing" ? (
                        <IconLoader2 size={16} stroke={2} className="animate-spin" />
                      ) : (
                        <IconSparkles size={16} stroke={2} />
                      )}
                      <span>{recorder.status === "finishing" ? "Finishing transcript" : "Stop & create note"}</span>
                    </button>
                  </>
                ) : isStreaming ? (
                  <button
                    type="button"
                    onClick={handleStopStream}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-1.5 text-[13.5px] font-semibold text-red-700 transition hover:bg-red-100 cursor-pointer"
                  >
                    <IconPlayerStop size={15} stroke={2.1} />
                    <span>Stop</span>
                  </button>
                ) : hasTranscript ? (
                  <>
                    <button
                      type="button"
                      onClick={handleStartRecording}
                      disabled={recorder.active}
                      title={recorder.active ? "Another visit is recording" : "Record more of this visit"}
                      key="record-btn"
                      data-testid="record-btn"
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 text-[14px] font-semibold text-ink transition hover:border-[#c7d9fc] hover:text-primary disabled:opacity-50 cursor-pointer"
                    >
                      <IconMicrophone size={16} stroke={2} />
                      <span>Record</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => runGeneration()}
                      key="generate-note-btn"
                      data-testid="generate-note-btn"
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-primary px-4 text-[14px] font-semibold text-white transition hover:bg-primary-hover focus:outline-none focus:ring-2 focus:ring-sky focus:ring-offset-1 cursor-pointer"
                    >
                      <IconSparkles size={16} stroke={2} />
                      <span>{visit.note?.sections?.length ? "Regenerate note" : "Create note"}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleStartRecording}
                    disabled={recorder.active}
                    title={recorder.active ? "Another visit is recording" : undefined}
                    key="record-btn"
                      data-testid="record-btn"
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-red-600 px-4 text-[14px] font-semibold text-white transition hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-red-300 focus:ring-offset-1 disabled:opacity-50 cursor-pointer"
                  >
                    <IconMicrophone size={17} stroke={2} />
                    <span>Start recording</span>
                  </button>
                )}
              </div>
            </div>

            {errorBanner && (
              <div
                role="alert"
                className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-700 md:mx-5"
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

            <div className="os-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 md:p-5 lg:flex-row lg:overflow-hidden">
              <div className="flex min-h-[420px] min-w-0 shrink-0 flex-col lg:min-h-0 lg:flex-1 lg:shrink lg:overflow-y-auto">
                {activeTab === "transcript" ? (
                  <TranscriptPanel
                    key={visit.id}
                    visit={visit}
                    onSaveTranscript={handleSaveTranscript}
                    disabled={isStreaming}
                    recorder={recorder}
                    live={Boolean(recordingHere)}
                    canRecord={!recorder.active}
                    onStartRecording={handleStartRecording}
                  />
                ) : (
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
                    onOpenTranscript={() => setTab("transcript")}
                    templatesMap={templatesMap}
                    selectedTemplate={templateKey}
                    onTemplateChange={setTemplateOverride}
                    onTemplateSaved={refreshCatalog}
                    onTemplateDeleted={handleTemplateDeleted}
                  />
                )}
              </div>

              <aside aria-label="Visit details" className="shrink-0 lg:w-[270px] lg:overflow-y-auto">
                <VisitRail
                  visit={visit}
                  disabled={isStreaming}
                  clinicianOptions={clinicianOptions}
                  templatesMap={templatesMap}
                  templateKey={templateKey}
                  onTemplateChange={setTemplateOverride}
                  onTemplateSaved={refreshCatalog}
                  onTemplateDeleted={handleTemplateDeleted}
                  onFields={handleVisitFields}
                  onAttachPatient={attachPatient}
                  onCreatePatient={handleCreatePatient}
                  onDetachPatient={detachPatient}
                  confirmDelete={confirmDelete}
                  onAskDelete={() => setConfirmDelete(true)}
                  onCancelDelete={() => setConfirmDelete(false)}
                  onDelete={handleDeleteVisit}
                />
              </aside>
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
        onTemplateSaved={refreshCatalog}
        onTemplateDeleted={handleTemplateDeleted}
      />
    </div>
  );
}
