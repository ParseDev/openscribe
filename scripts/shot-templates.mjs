// Walkthrough of live streaming (Soniox, Deepgram) and custom note templates,
// with screenshots and assertions. Everything runs against local mocks:
//
//   node scripts/mock-stt-ws.mjs                      # fake Soniox/Deepgram on :3297
//   python3 tmp/mock_llm.py                           # OpenAI-compatible SSE on :3299
//                                                     # (drafts template JSON and fills
//                                                     #  any "## Heading" it is asked for)
//   OPENSCRIBE_STT_WS_OVERRIDE=http://127.0.0.1:3297 \
//     DATABASE_URL=sqlite3:tmp/shot.sqlite3 bin/rails s -p 3140
//   CHROME_PATH=... node scripts/shot-templates.mjs
//
// Env: BASE_URL (http://127.0.0.1:3140), SHOTS_DIR (tmp/shots-tpl),
// MOCK_LLM_URL (http://127.0.0.1:3299/v1). All visit content is fictional.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:3140";
const OUT_DIR = process.env.SHOTS_DIR || path.resolve("tmp/shots-tpl");
const MOCK_LLM_URL = process.env.MOCK_LLM_URL || "http://127.0.0.1:3299/v1";
const MOCK_KEY = ["mock", "walkthrough", "credential"].join("-");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Known noise: Rails' default CSP report for the Vite dev client.
const IGNORED = [/script-src.*'none'/i];

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH,
    headless: true,
    args: [
      "--no-sandbox",
      "--font-render-hinting=none",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    page.on("console", (m) => {
      if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`);
    });

    let scale = 1;
    const viewport = (width, height, deviceScaleFactor = 1) => {
      scale = deviceScaleFactor;
      return page.setViewport({ width, height, deviceScaleFactor });
    };
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await sleep(150);
      await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
      console.log(`Captured ${name}.png (${scale}x)`);
    };
    const api = (method, url, body) =>
      page.evaluate(async (m, u, b) => {
        const token = document.querySelector('meta[name="csrf-token"]').content;
        const res = await fetch(u, {
          method: m,
          headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": token },
          body: b ? JSON.stringify(b) : undefined,
        });
        return { status: res.status, json: await res.json().catch(() => null) };
      }, method, url, body);
    const clickText = async (selector, text) => {
      await page.waitForFunction(
        (q, t) => Array.from(document.querySelectorAll(q)).some((el) => el.textContent.trim().includes(t)),
        {}, selector, text);
      await page.evaluate(
        (q, t) => Array.from(document.querySelectorAll(q)).find((el) => el.textContent.trim().includes(t)).click(),
        selector, text);
    };
    const type = async (selector, text) => {
      await page.click(selector, { clickCount: 3 });
      await page.keyboard.press("Backspace");
      await page.type(selector, text);
    };
    const visitId = () => page.evaluate(() => new URL(location.href).searchParams.get("visit"));
    const noteDone = () =>
      page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="generate-note-btn"]');
        return btn && btn.textContent.includes("Regenerate note");
      }, { timeout: 40000 });
    const sectionTitles = () =>
      page.$$eval("section[aria-label='Clinical note'] article h3, section[aria-label='Clinical note'] article h2",
        (nodes) => nodes.map((n) => n.textContent.trim()));

    await viewport(1440, 900);

    // Sign up and point the account at the mocks.
    await page.goto(`${BASE_URL}/signup`, { waitUntil: "networkidle0" });
    await page.type("#user_email_address", `tpl-${Date.now()}@example.com`);
    await page.type("#user_password", "walkthrough-password");
    await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click('input[type="submit"]')]);
    const set = await api("PATCH", "/api/settings", {
      settings: {
        provider: "openai_compatible", model: "mock-scribe-1", base_url: MOCK_LLM_URL, api_key: MOCK_KEY,
        stt_provider: "soniox", stt_model: "stt-rt-v6", stt_api_key: MOCK_KEY,
      },
    });
    assert.equal(set.status, 200);
    assert.equal(set.json.stt_streaming, true, "Soniox stt-rt-v6 streams");
    assert(!JSON.stringify(set.json).includes(MOCK_KEY), "keys never come back");

    // 01/02 Soniox live transcript: final words in ink, interim greyed.
    await page.goto(`${BASE_URL}/app`, { waitUntil: "networkidle0" });
    await clickText("aside button", "New visit");
    await page.waitForSelector('[data-testid="live-interim"]');
    await sleep(2500);
    await shot("01-soniox-live");
    await sleep(6000);
    await shot("02-soniox-later");
    const live = await page.$eval('[data-testid="live-transcript"]', (n) => n.innerText);
    assert.match(live, /Speaker 1: Good morning/);

    await page.click('[data-testid="finish-visit-btn"]');
    await noteDone();
    const id = await visitId();
    const saved = await api("GET", `/api/visits/${id}`);
    assert.match(saved.json.transcript, /^Speaker 1: Good morning\. What brings you in today\?/);
    assert.match(saved.json.transcript, /Speaker 2: I've had a sore throat/);
    assert.equal(saved.json.note.template, "soap");
    console.log("Soniox: final text saved with speaker labels; SOAP note generated");

    // 04 Template dropdown ends with "+ Create new template".
    const rail = 'aside[aria-label="Visit details"] input[aria-label="Note template"]';
    await page.click(rail);
    await page.waitForSelector("[role=listbox] [role=option]");
    const rows = await page.$$eval("[role=listbox] [role=option]", (n) => n.map((li) => li.textContent.trim()));
    assert(rows.at(-1).includes("Create new template"), "footer row is last");
    await shot("04-template-dropdown");

    // 05 Create with AI.
    await clickText("[role=listbox] [role=option]", "Create new template");
    await page.waitForSelector('[data-testid="template-modal"]');
    // Empty description is refused inline.
    await page.click('[data-testid="template-ai-draft"]');
    await page.waitForFunction(() => document.body.innerText.includes("Describe the note you want first."));
    await page.type('[data-testid="template-ai-description"]',
      "Short urgent care note: chief complaint, history, what they already took, exam, assessment, plan and when to come back.");
    await shot("05-create-with-ai");

    // 06 The draft lands in the editor, unsaved.
    const before = (await api("GET", "/api/note_templates")).json;
    await page.click('[data-testid="template-ai-draft"]');
    await page.waitForSelector('[data-testid="template-draft-notice"]');
    assert.equal(await page.$eval('[data-testid="template-name"]', (i) => i.value), "Urgent care visit");
    assert.equal((await page.$$('[data-testid="template-section"]')).length, 7);
    const after = (await api("GET", "/api/note_templates")).json;
    assert.deepEqual(after, before, "a draft is not saved");
    await shot("06-ai-draft-editor");

    // Reorder: move "Return precautions" above "Plan", then save.
    await page.click('button[aria-label="Move section 7 up"]');
    const order = await page.$$eval("[data-testid=template-section] input[data-section-title]", (n) => n.map((i) => i.value));
    assert.deepEqual(order.slice(-2), ["Return precautions", "Plan"]);
    await page.click('button[aria-label="Move section 6 down"]');

    // 08 Saved and selected; the note offers a rewrite.
    await page.click('[data-testid="template-save"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="template-modal"]'));
    await page.waitForFunction((sel) => document.querySelector(sel)?.value === "Urgent care visit", {}, rail);
    await page.waitForSelector('[data-testid="template-regenerate-offer"]');
    await shot("08-template-selected");

    // 09 Note written with the custom sections.
    await page.click('[data-testid="template-regenerate-btn"]');
    await noteDone();
    const custom = await api("GET", `/api/visits/${id}`);
    assert(custom.json.note.template.startsWith("custom:"));
    assert.deepEqual(custom.json.note.sections.map((s) => s.title),
      ["Chief complaint", "History", "Medications tried", "Exam", "Assessment", "Plan", "Return precautions"]);
    assert.equal(await page.$('[data-testid="template-regenerate-offer"]'), null);
    await page.evaluate(() => document.querySelector("section[aria-label='Clinical note']")?.scrollIntoView());
    await shot("09-note-from-custom-template");
    console.log("Custom template drafted with AI, saved, selected, and used for the note");

    // 07 Build manually, with validation.
    await page.click(rail);
    await clickText("[role=listbox] [role=option]", "Create new template");
    await page.waitForSelector('[data-testid="template-modal"]');
    await page.click('[data-testid="template-tab-manual"]');
    await page.click('[data-testid="template-save"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes("Give the template a name.") &&
      document.body.innerText.includes("Give this section a title."));
    await page.type('[data-testid="template-name"]', "Sports physical");
    await page.type('[data-testid="template-visit-prompt"]',
      "Keep it to one screen. Note clearance status plainly at the top of the plan.");
    const fillSection = async (n, title, prompt) => {
      await page.type(`input[aria-label="Section ${n} title"]`, title);
      await page.type(`textarea[aria-label="What should section ${n} contain?"]`, prompt);
    };
    await fillSection(1, "History", "Prior injuries, concussions, and exertional symptoms the athlete reports.");
    await page.click('[data-testid="template-add-section"]');
    await fillSection(2, "Exam", "Vitals, heart and lung findings, and the musculoskeletal screen as stated.");
    await page.click('[data-testid="template-add-section"]');
    await fillSection(3, "Clearance", "Cleared, cleared with follow-up, or not cleared, and why.");
    await shot("07-manual-editor");
    await page.click('[data-testid="template-save"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="template-modal"]'));
    await page.waitForFunction((sel) => document.querySelector(sel)?.value === "Sports physical", {}, rail);
    const list = (await api("GET", "/api/note_templates")).json;
    const sports = (list.templates || list).find((t) => (t.label || t.name) === "Sports physical");
    assert(sports, "manual template saved");
    console.log("Manual template validated inline, saved and selected");

    // Edit opens the saved template; Duplicate turns a built-in into a new
    // one; Delete asks first.
    const modalState = () =>
      page.$eval('[data-testid="template-modal"]', (m) => ({
        title: m.querySelector("h2")?.textContent,
        name: m.querySelector('[data-testid="template-name"]').value,
        sections: m.querySelectorAll('[data-testid="template-section"]').length,
      }));
    await page.click(rail);
    await page.click('button[aria-label="Edit Sports physical"]');
    await page.waitForSelector('[data-testid="template-name"]');
    assert.deepEqual(await modalState(), { title: "Edit template", name: "Sports physical", sections: 3 });
    await clickText('[data-testid="template-modal"] button', "Cancel");
    await page.waitForFunction(() => !document.querySelector('[data-testid="template-modal"]'));

    await page.click(rail);
    await page.click('button[aria-label="Duplicate SOAP note"]');
    await page.waitForSelector('[data-testid="template-name"]');
    assert.deepEqual(await modalState(), { title: "New note template", name: "SOAP note (copy)", sections: 4 });
    await page.click('[data-testid="template-save"]');
    await page.waitForFunction((sel) => document.querySelector(sel)?.value === "SOAP note (copy)", {}, rail);
    const copy = (await api("GET", "/api/note_templates")).json.templates.find((t) => t.label === "SOAP note (copy)");
    assert.deepEqual(copy.sections.map((s) => s.title), ["Subjective", "Objective", "Assessment", "Plan"]);
    console.log("Edit opens the saved template; a built-in duplicates into a new template");
    await page.click(rail);
    await page.click('button[aria-label="Delete SOAP note (copy)"]');
    await clickText('[data-testid="template-delete-confirm"] button', "Delete");
    await page.waitForFunction(() =>
      !Array.from(document.querySelectorAll("[role=option]")).some((li) => li.textContent.includes("(copy)")));

    await page.click('button[aria-label="Delete Sports physical"]');
    await page.waitForSelector('[data-testid="template-delete-confirm"]');
    await clickText('[data-testid="template-delete-confirm"] button', "Delete");
    await page.waitForFunction(() =>
      !Array.from(document.querySelectorAll("[role=option]")).some((li) => li.textContent.includes("Sports physical")));
    await page.keyboard.press("Escape");
    assert.notEqual(await page.$eval(rail, (i) => i.value), "Sports physical");
    console.log("Deleted a custom template from the dropdown after confirming");

    // Mobile 04 / 07 / 09 on the same visit.
    await viewport(390, 844, 2);
    await page.goto(`${BASE_URL}/app?visit=${id}`, { waitUntil: "networkidle0" });
    await page.waitForSelector('[data-testid="note-template-picker"] input');
    await shot("09-mobile-note-from-custom-template");
    await page.click('[data-testid="note-template-picker"] input');
    await page.waitForSelector("[role=listbox] [role=option]");
    await shot("04-mobile-template-dropdown");
    await clickText("[role=listbox] [role=option]", "Create new template");
    await page.waitForSelector('[data-testid="template-modal"]');
    await page.click('[data-testid="template-tab-manual"]');
    await page.type('[data-testid="template-name"]', "Wound check");
    await page.type('[data-testid="template-visit-prompt"]', "Brief. Measurements in cm.");
    await fillSection(1, "Wound", "Site, size, drainage and signs of infection as described.");
    await page.click('[data-testid="template-add-section"]');
    await fillSection(2, "Plan", "Dressing changes and when to return.");
    await shot("07-mobile-manual-editor");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector('[data-testid="template-modal"]'));

    // 03 Deepgram live transcript.
    await viewport(1440, 900);
    await page.goto(`${BASE_URL}/app`, { waitUntil: "networkidle0" });
    const dg = await api("PATCH", "/api/settings", {
      settings: { stt_provider: "deepgram", stt_model: "nova-3", stt_api_key: MOCK_KEY },
    });
    assert.equal(dg.json.stt_streaming, true, "Deepgram nova-3 streams");
    await page.reload({ waitUntil: "networkidle0" });
    await clickText("aside button", "New visit");
    await page.waitForSelector('[data-testid="live-interim"]');
    await sleep(5000);
    await shot("03-deepgram-live");
    await page.click('[data-testid="finish-visit-btn"]');
    await noteDone();
    const dgVisit = await api("GET", `/api/visits/${await visitId()}`);
    assert.match(dgVisit.json.transcript, /^Speaker 1: Good morning/);
    console.log("Deepgram: final text saved with speaker labels");

    // 10 Settings: live streaming label, and a template made in Settings
    // becomes the default; deleting the default falls back to SOAP.
    await page.click('button[aria-label="Open settings"]');
    await page.waitForSelector("#set-stt-model");
    const providerLabels = await page.$$eval("#set-stt-provider option", (o) => o.map((x) => x.textContent));
    assert(providerLabels.some((l) => l === "Soniox · Live streaming"));
    assert(providerLabels.some((l) => l === "Deepgram · Live streaming"));
    await page.select("#set-stt-provider", "soniox");
    assert.equal(await page.$eval("#set-stt-model", (i) => i.value), "stt-rt-v6", "streaming model by default");
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="stt-streaming-note"]')?.textContent.includes("Live streaming"));
    await page.$eval("#set-stt-model", (el) => el.scrollIntoView({ block: "center" }));
    await page.click("#set-stt-model");
    await page.waitForSelector("[role=listbox] [role=option]");
    const modelRows = await page.$$eval("[role=listbox] [role=option]", (o) => o.map((x) => x.textContent));
    assert(modelRows.some((r) => r.includes("stt-rt-v6") && r.includes("Live streaming")), "streaming model hinted");
    assert(modelRows.some((r) => r.includes("stt-async-v6") && !r.includes("Live streaming")), "batch model not hinted");
    await page.keyboard.press("Escape");
    await page.$eval("#set-stt-model", (el) => el.blur());
    await page.$eval('[data-testid="stt-streaming-note"]', (el) => el.scrollIntoView({ block: "center" }));
    await shot("10-settings-live-streaming");

    await page.click("#set-template");
    await clickText("[role=listbox] [role=option]", "Create new template");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="template-modal"]').length === 1);
    await page.click('[data-testid="template-tab-manual"]');
    await page.type('[data-testid="template-name"]', "Telehealth check-in");
    await page.type('input[aria-label="Section 1 title"]', "Update");
    await page.click('[data-testid="template-save"]');
    await page.waitForFunction(() => document.body.innerText.includes("is now your default template"));
    assert(await page.$("#set-template"), "Settings stays open after saving a template");
    let settings = (await api("GET", "/api/settings")).json;
    assert(settings.template.startsWith("custom:"), "new template is the default");
    await page.click("#set-template");
    await page.click('button[aria-label="Delete Telehealth check-in"]');
    await clickText('[data-testid="template-delete-confirm"] button', "Delete");
    await page.waitForFunction(() => document.querySelector("#set-template")?.value === "SOAP note");
    settings = (await api("GET", "/api/settings")).json;
    assert.equal(settings.template, "soap", "deleting the default falls back to SOAP");
    console.log("Settings: live streaming labels, streaming default model, default template create/delete");

    assert.deepEqual(errors, [], "no console errors or failed requests");
    console.log("All checks passed");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
