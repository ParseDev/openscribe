import React, { useEffect, useRef, useState } from "react";
import {
  IconCheck,
  IconAlertCircle,
  IconBroadcast,
  IconChevronDown,
  IconLock,
  IconPlugConnected,
  IconShieldCheck,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { testSettings, updateSettings } from "../api";
import Modal from "./Modal";
import Combobox from "./Combobox";
import TemplatePicker from "./TemplatePicker";

const inputClass =
  "w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-[13px] text-ink placeholder:font-sans placeholder:text-slate-500 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70";
const selectClass =
  "w-full appearance-none rounded-lg border border-line bg-white py-2 pr-9 pl-3 text-[14px] text-ink focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70 cursor-pointer";

function Label({ htmlFor, children }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block text-[13px] font-semibold text-ink">
      {children}
    </label>
  );
}

function Select({ id, value, onChange, children }) {
  return (
    <div className="relative">
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={selectClass}>
        {children}
      </select>
      <IconChevronDown
        size={15}
        stroke={1.9}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate-400"
      />
    </div>
  );
}

// A value pinned by the server administrator (OPENSCRIBE_* environment).
function Managed({ id, value }) {
  return (
    <div
      id={id}
      className="flex items-center gap-2 rounded-lg border border-line bg-muted/70 px-3 py-2 text-[13px] text-slate-600"
    >
      <IconShieldCheck size={15} stroke={1.9} className="shrink-0 text-success" />
      {value ? <span className="font-mono text-[12.5px] text-ink">{value}</span> : null}
      <span>Set by your administrator</span>
    </div>
  );
}

// Type-ahead over the registry models; any other model ID can be typed in.
function ModelPicker({ id, models, value, onChange, placeholder }) {
  if (models.length === 0) {
    return (
      <input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={inputClass}
      />
    );
  }
  return (
    <Combobox
      id={id}
      value={value}
      options={models}
      allowCustom
      onChange={(next) => onChange(next)}
      placeholder={placeholder}
      emptyMessage="Type any model ID"
      inputClassName="font-mono text-[13px]! placeholder:font-sans"
    />
  );
}

function KeyField({ id, label, needsKey, keepsStoredKey, value, onChange, onClear, disabled, placeholder, note }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor={id} className="text-[13px] font-semibold text-ink">
          {label}
        </label>
        {needsKey && keepsStoredKey && (
          <button
            type="button"
            onClick={onClear}
            disabled={disabled}
            className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 hover:text-red-600 cursor-pointer"
          >
            <IconTrash size={13} stroke={1.9} />
            <span>Clear stored key</span>
          </button>
        )}
      </div>
      <input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        placeholder={placeholder}
        className={inputClass}
      />
      {note && (
        <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-snug text-slate-500">
          <IconLock size={13} stroke={1.9} className="mt-0.5 shrink-0 text-success" />
          <span>{note}</span>
        </p>
      )}
    </div>
  );
}

function SectionTitle({ children, hint }) {
  return (
    <div className="border-b border-line pb-2">
      <h3 className="text-[15px] font-bold tracking-[-0.01em] text-ink">{children}</h3>
      {hint && <p className="mt-0.5 text-[12.5px] text-slate-500">{hint}</p>}
    </div>
  );
}

export default function SettingsModal({
  open,
  onClose,
  settings,
  catalog,
  onSaved,
  onTemplateSaved,
  onTemplateDeleted,
}) {
  const [provider, setProvider] = useState("openai");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [template, setTemplate] = useState("soap");

  const [sttProvider, setSttProvider] = useState("openai");
  const [sttModel, setSttModel] = useState("");
  const [sttBaseUrl, setSttBaseUrl] = useState("");
  const [sttApiKey, setSttApiKey] = useState("");

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'ok' | 'error', text }

  // Fill the form once per opening: later settings/catalog refreshes (a new
  // template, a saved key) must not wipe what is being edited.
  const initialized = useRef(false);
  useEffect(() => {
    if (!open) {
      initialized.current = false;
      return;
    }
    if (!settings || !catalog || initialized.current) return;
    initialized.current = true;
    const prov = settings.provider || "openai";
    setProvider(prov);
    setModel(settings.model || catalog?.providers?.[prov]?.default || "");
    setBaseUrl(settings.base_url || "");
    setApiKey("");
    setTemplate(catalog.templates?.[settings.template] ? settings.template : "soap");
    const sttProv = settings.stt_provider || "openai";
    setSttProvider(sttProv);
    setSttModel(settings.transcription_model || catalog?.stt_providers?.[sttProv]?.default || "");
    setSttBaseUrl(settings.stt_base_url || "");
    setSttApiKey("");
  }, [open, settings, catalog]);

  useEffect(() => {
    if (!open) {
      setApiKey("");
      setSttApiKey("");
      setFeedback(null);
    }
  }, [open]);

  if (!open) return null;

  const managed = new Set(settings?.managed || catalog?.managed || []);
  const providersMap = catalog?.providers || {};
  const sttProvidersMap = catalog?.stt_providers || {};
  const templatesMap = catalog?.templates || {};

  const currentProv = providersMap[provider] || {};
  const needsBaseUrl = Boolean(currentProv.needs_base_url);
  const acceptsBaseUrl = Boolean(currentProv.base_url);
  const needsKey = currentProv.needs_key !== false;
  const keepsStoredKey =
    settings?.api_key_set && provider === settings.provider &&
    (!acceptsBaseUrl || baseUrl.trim() === (settings.base_url || ""));

  const currentStt = sttProvidersMap[sttProvider] || {};
  const sttNeedsBaseUrl = Boolean(currentStt.needs_base_url);
  const sttKeepsStoredKey =
    settings?.stt_api_key_set && sttProvider === settings.stt_provider &&
    (!sttNeedsBaseUrl || sttBaseUrl.trim() === (settings.stt_base_url || ""));
  // "Use my OpenAI key": same OpenAI-format provider for chat and speech.
  const sttCanReuseChatKey =
    ["openai", "openai_compatible"].includes(sttProvider) && sttProvider === provider &&
    (sttProvider === "openai" || !sttBaseUrl.trim() || sttBaseUrl.trim() === baseUrl.trim()) &&
    (settings?.api_key_set || apiKey.trim());

  const handleProviderChange = (next) => {
    setProvider(next);
    setApiKey("");
    setBaseUrl("");
    setModel(providersMap[next]?.default || "");
    setFeedback(null);
  };

  const handleSttProviderChange = (next) => {
    setSttProvider(next);
    setSttApiKey("");
    setSttBaseUrl("");
    setSttModel(sttProvidersMap[next]?.streaming_default || sttProvidersMap[next]?.default || "");
    setFeedback(null);
  };

  const buildPayload = () => {
    const payload = { template };
    if (!managed.has("provider")) payload.provider = provider;
    if (!managed.has("model")) payload.model = model.trim();
    if (!managed.has("base_url") && acceptsBaseUrl) payload.base_url = baseUrl.trim();
    if (!managed.has("api_key") && apiKey.trim()) payload.api_key = apiKey.trim();
    if (!managed.has("stt_provider")) payload.stt_provider = sttProvider;
    if (!managed.has("stt_model")) payload.stt_model = sttModel.trim();
    if (!managed.has("stt_base_url") && sttNeedsBaseUrl) payload.stt_base_url = sttBaseUrl.trim();
    if (!managed.has("stt_api_key") && sttApiKey.trim()) payload.stt_api_key = sttApiKey.trim();
    return payload;
  };

  const run = async (work, fallback) => {
    setFeedback(null);
    try {
      await work();
    } catch (err) {
      setFeedback({ type: "error", text: err.message || fallback });
    }
  };

  const save = async () => {
    const updated = await updateSettings(buildPayload());
    setApiKey("");
    setSttApiKey("");
    onSaved?.(updated);
    return updated;
  };

  const handleSave = async (e) => {
    e?.preventDefault();
    setSaving(true);
    await run(async () => {
      await save();
      setFeedback({ type: "ok", text: "Settings saved." });
    }, "Could not save settings.");
    setSaving(false);
  };

  const clearKey = async (field) => {
    setSaving(true);
    await run(async () => {
      const updated = await updateSettings({ [field]: "clear" });
      onSaved?.(updated);
      setFeedback({ type: "ok", text: "Stored API key removed." });
    }, "Could not clear key.");
    setSaving(false);
  };

  const handleTest = async () => {
    setTesting(true);
    await run(async () => {
      const updated = await save();
      await testSettings();
      setFeedback({
        type: "ok",
        text: `Connection succeeded (${providersMap[updated.provider]?.label || updated.provider}${
          updated.model ? `, ${updated.model}` : ""
        }).`,
      });
    }, "Connection test failed.");
    setTesting(false);
  };

  // Saving a template from Settings makes it the default right away.
  const handleTemplateSaved = async (saved, { created }) => {
    onTemplateSaved?.(saved);
    if (!created) return;
    setTemplate(saved.key);
    await run(async () => {
      const updated = await updateSettings({ template: saved.key });
      onSaved?.(updated);
      setFeedback({ type: "ok", text: `“${saved.label}” is now your default template.` });
    }, "Could not set the default template.");
  };

  const handleTemplateDeleted = (key, result) => {
    onTemplateDeleted?.(key, result);
    if (template === key) setTemplate(result?.default || "soap");
  };

  const streamingModels = new Set(currentStt.streaming_models || []);
  const sttModelOptions = (currentStt.models || []).map((m) =>
    streamingModels.has(m) ? { value: m, label: m, hint: "Live streaming" } : m
  );
  const sttStreams = streamingModels.has(sttModel.trim());

  const providerOptions = Object.entries(providersMap);
  const sttOptions = Object.entries(sttProvidersMap);

  return (
    <Modal titleId="settings-modal-title" onClose={onClose}>
      <div className="flex max-h-full w-full max-w-xl flex-col rounded-2xl border border-line bg-paper shadow-xl">
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <h2 id="settings-modal-title" className="text-xl font-bold tracking-[-0.02em] text-ink">
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-muted hover:text-ink cursor-pointer"
          >
            <IconX size={18} stroke={1.9} />
          </button>
        </div>

        <form onSubmit={handleSave} className="os-scroll flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
          <SectionTitle hint="Drafts the note from the transcript.">Note model</SectionTitle>

          <div>
            <Label htmlFor="set-provider">Provider</Label>
            {managed.has("provider") ? (
              <Managed id="set-provider" value={currentProv.label || provider} />
            ) : (
              <Select id="set-provider" value={provider} onChange={handleProviderChange}>
                {providerOptions.map(([key, meta]) => (
                  <option key={key} value={key}>
                    {meta.label}
                  </option>
                ))}
              </Select>
            )}
          </div>

          <div>
            <Label htmlFor="set-model">Model</Label>
            {managed.has("model") ? (
              <Managed id="set-model" value={settings?.model || model} />
            ) : (
              <ModelPicker
                id="set-model"
                models={currentProv.models || []}
                value={model}
                onChange={setModel}
                placeholder={provider === "ollama" ? "e.g. llama3.1 or qwen2.5:14b" : "Model ID from your provider"}
              />
            )}
            {!managed.has("model") && (currentProv.models || []).length > 0 && (
              <p className="mt-1 text-[12px] text-slate-500">
                From the model registry. Type any other model ID to use it.
              </p>
            )}
          </div>

          {acceptsBaseUrl && (
            <div>
              <Label htmlFor="set-base-url">Base URL{needsBaseUrl ? "" : " (optional)"}</Label>
              {managed.has("base_url") ? (
                <Managed id="set-base-url" value={settings?.base_url} />
              ) : (
                <>
                  <input
                    id="set-base-url"
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={currentProv.base_url_placeholder || "https://"}
                    className={inputClass}
                  />
                  <p className="mt-1 text-[12px] text-slate-500">
                    {needsBaseUrl
                      ? "Any OpenAI-compatible root URL (Groq, Together, vLLM, LM Studio)."
                      : "Leave blank for a local Ollama at http://localhost:11434."}
                  </p>
                </>
              )}
            </div>
          )}

          {managed.has("api_key") ? (
            <div>
              <Label htmlFor="set-api-key">API Key</Label>
              <Managed id="set-api-key" />
            </div>
          ) : needsKey ? (
            <KeyField
              id="set-api-key"
              label="API Key"
              needsKey={needsKey}
              keepsStoredKey={keepsStoredKey}
              value={apiKey}
              onChange={setApiKey}
              onClear={() => clearKey("api_key")}
              disabled={saving}
              placeholder={keepsStoredKey ? "Key saved. Leave blank to keep it." : "Paste your provider API key"}
              note="Encrypted at rest. Sent only to the provider you choose."
            />
          ) : (
            <div className="rounded-lg border border-line bg-muted/70 px-3.5 py-2.5 text-[13px] text-slate-600">
              No API key required for a local Ollama server.
            </div>
          )}

          <div>
            <Label htmlFor="set-template">Default note template</Label>
            <TemplatePicker
              id="set-template"
              templatesMap={templatesMap}
              value={template}
              onChange={setTemplate}
              onSaved={handleTemplateSaved}
              onDeleted={handleTemplateDeleted}
            />
          </div>

          <div className="pt-2">
            <SectionTitle hint="Turns recorded audio into the transcript.">Speech to text</SectionTitle>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <Label htmlFor="set-stt-provider">Provider</Label>
              {managed.has("stt_provider") ? (
                <Managed id="set-stt-provider" value={currentStt.label || sttProvider} />
              ) : (
                <Select id="set-stt-provider" value={sttProvider} onChange={handleSttProviderChange}>
                  {sttOptions.map(([key, meta]) => (
                    <option key={key} value={key}>
                      {meta.streaming ? `${meta.label} · Live streaming` : meta.label}
                    </option>
                  ))}
                </Select>
              )}
            </div>
            <div>
              <Label htmlFor="set-stt-model">Model</Label>
              {managed.has("stt_model") ? (
                <Managed id="set-stt-model" value={settings?.stt_model || sttModel} />
              ) : (
                <ModelPicker
                  id="set-stt-model"
                  models={sttModelOptions}
                  value={sttModel}
                  onChange={setSttModel}
                  placeholder="e.g. whisper-large-v3-turbo"
                />
              )}
            </div>
          </div>
          {currentStt.streaming && (
            <p
              data-testid="stt-streaming-note"
              className={`-mt-2 flex items-start gap-1.5 text-[12px] ${sttStreams ? "text-success" : "text-slate-500"}`}
            >
              <IconBroadcast size={13} stroke={2} className="mt-0.5 shrink-0" />
              <span>
                {sttStreams
                  ? "Live streaming: words appear while you talk; the note is ready seconds after you stop."
                  : `This model transcribes in batches. Pick ${currentStt.streaming_default || "a live model"} for live streaming.`}
              </span>
            </p>
          )}
          {currentStt.diarization && (
            <p className="-mt-2 text-[12px] text-slate-500">
              Speaker labels: {currentStt.diarization}.
            </p>
          )}

          {sttNeedsBaseUrl && (
            <div>
              <Label htmlFor="set-stt-base-url">Base URL</Label>
              {managed.has("stt_base_url") ? (
                <Managed id="set-stt-base-url" value={settings?.stt_base_url} />
              ) : (
                <input
                  id="set-stt-base-url"
                  type="url"
                  value={sttBaseUrl}
                  onChange={(e) => setSttBaseUrl(e.target.value)}
                  placeholder={currentStt.base_url_placeholder || "https://"}
                  className={inputClass}
                />
              )}
            </div>
          )}

          {managed.has("stt_api_key") ? (
            <div>
              <Label htmlFor="set-stt-api-key">Speech-to-text API Key</Label>
              <Managed id="set-stt-api-key" />
            </div>
          ) : (
            <KeyField
              id="set-stt-api-key"
              label="Speech-to-text API Key"
              needsKey={currentStt.needs_key !== false}
              keepsStoredKey={sttKeepsStoredKey}
              value={sttApiKey}
              onChange={setSttApiKey}
              onClear={() => clearKey("stt_api_key")}
              disabled={saving}
              placeholder={
                sttKeepsStoredKey
                  ? "Key saved. Leave blank to keep it."
                  : sttCanReuseChatKey
                    ? "Leave blank to use your note model key"
                    : currentStt.needs_key === false
                      ? "Optional for local servers"
                      : "Paste your speech-to-text API key"
              }
              note={
                sttCanReuseChatKey && !sttKeepsStoredKey
                  ? "Blank uses the same key as your note model. Encrypted at rest."
                  : "Encrypted at rest. Audio is sent only to this provider."
              }
            />
          )}

          {feedback && (
            <div
              role={feedback.type === "error" ? "alert" : "status"}
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] ${
                feedback.type === "ok"
                  ? "border-[#c4e4d3] bg-[#edf7f2] text-success"
                  : "border-red-200 bg-red-50 text-red-700"
              }`}
            >
              {feedback.type === "ok" ? (
                <IconCheck size={16} stroke={2.1} className="mt-0.5 shrink-0" />
              ) : (
                <IconAlertCircle size={16} stroke={2} className="mt-0.5 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-line pt-4">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing || saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3.5 py-2 text-[13.5px] font-medium text-ink transition hover:border-[#c7d9fc] hover:bg-[#f7faff] disabled:opacity-60 cursor-pointer"
            >
              <IconPlugConnected size={16} stroke={1.9} />
              <span>{testing ? "Testing..." : "Test connection"}</span>
            </button>
            <button
              type="submit"
              disabled={saving || testing}
              className="rounded-lg bg-primary px-4 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover disabled:opacity-60 cursor-pointer"
            >
              {saving ? "Saving..." : "Save settings"}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
