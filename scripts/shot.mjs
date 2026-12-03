import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:3100";
const OUT_DIR = process.env.SHOTS_DIR || path.resolve("tmp/shots");
const MOCK_MODEL = "mock-scribe-1";
const MOCK_KEY = ["mock", "round2", "credential"].join("-");
const AUDIO_TEXT = "The fictional patient reports improving sleep.";

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  const roots = [
    path.join(os.homedir(), ".cache", "ms-playwright"),
    path.join(os.homedir(), ".cache", "puppeteer"),
    "/mnt/sdcard/pw-browsers",
  ];

  const candidates = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const walk = (dir, depth = 0) => {
      if (depth > 4) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.name === "chrome") {
          candidates.push(full);
        }
      }
    };
    walk(root);
  }

  if (candidates.length > 0) {
    return candidates.sort().reverse()[0];
  }

  for (const bin of ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (fs.existsSync(bin)) return bin;
  }

  throw new Error("Could not find a Chromium/Chrome binary for puppeteer-core.");
}

function startMockLlmServer() {
  const pieces = [
    "## Subj",
    "ective\nRight ear tugging",
    " and fussy nights since Tuesday. ",
    "Parent denies fever at home.\n",
    "\n## Objective\n- **Right TM:** erythematous",
    ", bulging, decreased mobility\n",
    "- **Left TM:** normal, no discharge\n",
    "\n## Assessment\nRight acute otitis media.\n",
    "\n## Plan\n- Reviewed follow-up precautions\n",
  ];

  const mock = { audioUploads: 0 };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);

    if (req.method !== "POST" || req.headers.authorization !== "Bearer " + MOCK_KEY) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === "/v1/audio/transcriptions") {
      const multipart = body.toString("latin1");
      if (!req.headers["content-type"]?.startsWith("multipart/form-data") ||
          !multipart.includes('name="file"; filename="visit.webm"') ||
          !multipart.includes("whisper-1") || body.length < 500) {
        res.writeHead(400).end();
        return;
      }
      mock.audioUploads += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: AUDIO_TEXT }));
      return;
    }
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }

    const { messages } = JSON.parse(body.toString());
    const system = messages[0].content;
    const output = system.includes("exactly the single word")
      ? ["OK"]
      : system.includes('Rewrite ONLY the "Plan"')
        ? ["## Plan\n- Follow-up", " discussed\n"]
        : pieces;

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    for (const piece of output) {
      if (res.destroyed) return;
      const chunk = { choices: [{ delta: { content: piece } }] };
      res.write("data: " + JSON.stringify(chunk) + "\n\n");
      await new Promise((resolve) => setTimeout(resolve, piece.endsWith("erythematous") ? 1100 : 240));
    }
    res.end("data: [DONE]\n\n");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, mock }));
  });
}

async function fill(page, selector, value) {
  await page.$eval(selector, (input, text) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

async function expectNoOverflow(page) {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  assert.equal(widths.scroll, widths.viewport, "Page must fit the viewport");
}

async function paste(page, selector, text) {
  const clipboardSource = await page.evaluateHandle((value) => {
    const input = document.createElement("textarea");
    input.value = value;
    document.body.append(input);
    input.focus();
    input.select();
    return input;
  }, text);
  await page.keyboard.down("Control");
  await page.keyboard.press("c");
  await page.keyboard.up("Control");
  await clipboardSource.evaluate((input) => input.remove());
  await clipboardSource.dispose();

  await page.click(selector);
  await page.keyboard.down("Control");
  await page.keyboard.press("v");
  await page.keyboard.up("Control");
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const executablePath = findChrome();
  console.log("Using Chromium:", executablePath);
  const { server, mock } = await startMockLlmServer();
  let browser;
  const errors = [];

  try {
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--font-render-hinting=none",
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
      ],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("response", (response) => {
      if (response.status() >= 400) errors.push("HTTP " + response.status() + " for " + response.url());
    });
    page.on("pageerror", (error) => errors.push(String(error)));

    const viewport = async (width, height) => page.setViewport({ width, height, deviceScaleFactor: 2 });
    const screenshot = async (name, fullPage = false) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(OUT_DIR, name + ".png"), fullPage });
      console.log("Captured " + name + ".png");
    };
    const go = (route) => page.goto(BASE_URL + route, { waitUntil: "networkidle0" });
    const clickText = async (selector, text) => {
      await page.waitForFunction((query, label) =>
        Array.from(document.querySelectorAll(query)).some((element) => element.textContent.trim() === label),
        {}, selector, text);
      await page.evaluate((query, label) => {
        Array.from(document.querySelectorAll(query)).find((element) => element.textContent.trim() === label).click();
      }, selector, text);
    };

    await viewport(1440, 900);
    await go("/");
    assert.equal(await page.$eval(".hero-ctas a:first-child", (link) => new URL(link.href).pathname), "/signup");
    assert.equal(await page.$eval(".hero-ctas a:last-child", (link) => link.hash), "#self-host");
    assert.match(await page.$eval("#install-code", (code) => code.innerText), /bin\/setup.*\n.*bin\/dev/);
    await page.evaluate(() => document.fonts.ready);
    assert(await page.evaluate(() => Array.from(document.fonts).some((font) => font.family === "Schibsted Grotesk" && font.status === "loaded")));
    await screenshot("01-landing-desktop", true);

    await viewport(390, 844);
    await go("/");
    await expectNoOverflow(page);
    await screenshot("02-landing-mobile", true);

    await viewport(1440, 900);
    await go("/signup");
    await screenshot("02b-signup");
    await page.type("#user_email_address", "walkthrough-" + Date.now() + "@example.com");
    await page.type("#user_password", "walkthrough-password");
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle0" }),
      page.click('input[type="submit"]'),
    ]);
    assert.equal(new URL(page.url()).pathname, "/visits");
    const appResponse = await go("/visits");
    const csp = appResponse.headers()["content-security-policy"];
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /'unsafe-inline'/);
    assert(!(await appResponse.text()).includes(MOCK_KEY));
    await page.waitForSelector("button[data-visit-id]");
    const seeded = await page.$$eval("button[data-visit-id]", (buttons) => buttons.length);
    assert.equal(seeded, 2, "New accounts start with two sample visits");
    await screenshot("03-app-empty");

    const firstVisit = "button[data-visit-id]";
    await page.click(firstVisit);
    await page.waitForFunction(() => document.querySelector('[data-testid="patient-picker"]')?.textContent.trim() === "Jordan Avery");
    await page.waitForSelector('article[data-section-key="subjective"] .os-markdown');
    const firstVisitId = await page.$eval(firstVisit, (button) => button.dataset.visitId);
    assert.match(firstVisitId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(new URL(page.url()).pathname, "/visits/" + firstVisitId);
    await screenshot("04-app-visit-note");
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('[data-testid="patient-picker"]'));
    assert.equal(new URL(page.url()).pathname, "/visits");
    await page.goForward();
    await page.waitForSelector('article[data-section-key="subjective"] .os-markdown');
    console.log("Verified /visits/:uuid deep link with back/forward");

    const plan = 'article[data-section-key="plan"]';
    const planInput = plan + " textarea";
    const edit = plan + ' button[title="Edit section Markdown"]';
    await page.click(edit);
    await page.waitForSelector(planInput);
    const originalPlan = await page.$eval(planInput, (input) => input.value);
    const regressionMarkdown = [
      "### Review",
      "- **Follow-up:** nurse check-in in 48 hours",
      '<img src="data:,fixture" title="Discarded preview">',
    ].join("\n\n");
    await fill(page, planInput, originalPlan + "\n\n" + regressionMarkdown);
    await clickText(plan + " button", "Save");
    await page.waitForSelector(plan + " .os-markdown h3");
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForSelector(plan + " .os-markdown h3");
    assert(await page.$eval(plan + " .os-markdown", (note) =>
      note.querySelector("h3").textContent === "Review" &&
      Array.from(note.querySelectorAll("li strong")).some((bold) => bold.textContent === "Follow-up:") &&
      !note.querySelector("img")));
    await page.click(edit);
    await fill(page, planInput, originalPlan);
    await clickText(plan + " button", "Save");
    await page.waitForFunction((selector) => !document.querySelector(selector + " textarea"), {}, plan);
    console.log("Verified Markdown headings, lists, bold, image removal, PATCH and reload persistence");

    await page.click('button[aria-label="Open settings"]');
    await page.waitForSelector("dialog[open] #settings-modal-title");
    assert.equal(await page.$eval("#set-api-key", (input) => input.type), "password");
    await screenshot("05-settings");
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog[open]", { hidden: true });

    await viewport(390, 844);
    await go("/visits");
    await page.waitForSelector(firstVisit);
    await expectNoOverflow(page);
    await screenshot("07-app-visit-list-mobile");
    await page.click(firstVisit);
    await page.waitForSelector(plan);
    await expectNoOverflow(page);
    await screenshot("08-app-visit-note-mobile");
    await page.click('button[aria-label="Open settings"]');
    await page.waitForSelector("dialog[open] #settings-modal-title");
    await screenshot("09-settings-mobile");
    await page.keyboard.press("Escape");
    await clickText("header button", "Visits");
    await page.waitForSelector(firstVisit, { visible: true });

    await viewport(1440, 900);
    await page.click('button[aria-label="Open settings"]');
    await page.select("#set-provider", "anthropic");
    await page.click("#set-model");
    await page.waitForSelector("dialog [role=listbox] [role=option]");
    assert(await page.$$eval("dialog [role=listbox] [role=option]", (options) =>
      options.length > 0 && options.every((option) => option.textContent.startsWith("claude-"))));
    await page.keyboard.type("opus");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("dialog [role=listbox] [role=option]"))
      .every((option) => option.textContent.includes("opus")));
    await page.keyboard.press("Escape");
    console.log("Verified the model picker filters registry models as you type");
    await page.select("#set-provider", "openai_compatible");
    await page.waitForSelector("#set-base-url");
    await fill(page, "#set-model", MOCK_MODEL);
    await fill(page, "#set-base-url", "http://127.0.0.1:" + server.address().port + "/v1");
    await fill(page, "#set-api-key", MOCK_KEY);
    await clickText("dialog button", "Save settings");
    await page.waitForFunction(() => document.querySelector("dialog [role=status]")?.textContent.includes("Settings saved"));
    assert.equal(await page.$eval("#set-api-key", (input) => input.value), "");
    await clickText("dialog button", "Test connection");
    await page.waitForFunction(() => document.querySelector("dialog [role=status]")?.textContent.includes("Connection succeeded"));
    const publicSettings = await page.evaluate(async () => (await fetch("/api/settings")).text());
    assert(!publicSettings.includes(MOCK_KEY));
    assert.equal(JSON.parse(publicSettings).api_key_set, true);
    await page.click('button[aria-label="Close settings"]');

    // Speech to text goes to the same mock server.
    const sttSaved = await page.evaluate(async (baseUrl, key) => {
      const token = document.querySelector('meta[name="csrf-token"]').content;
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token, Accept: "application/json" },
        body: JSON.stringify({ settings: { stt_provider: "openai_compatible", stt_model: "whisper-1", stt_base_url: baseUrl, stt_api_key: key } }),
      });
      return res.status;
    }, "http://127.0.0.1:" + server.address().port + "/v1", MOCK_KEY);
    assert.equal(sttSaved, 200);

    const draftId = await page.$$eval(firstVisit, (buttons) =>
      buttons.find((button) => button.textContent.includes("Priya"))?.dataset.visitId);
    assert(draftId);
    await page.click('button[data-visit-id="' + draftId + '"]');
    const generate = '[data-testid="generate-note-btn"]';
    await page.waitForSelector(generate);
    if (await page.$('button[aria-label="Expand transcript"]')) {
      await page.click('button[aria-label="Expand transcript"]');
    }
    const noCsrf = await fetch(BASE_URL + "/api/visits/" + draftId + "/note", { method: "POST" });
    assert(noCsrf.status === 401 || noCsrf.status === 422, "Generation from outside the page is refused");
    await page.click(generate);

    const objective = 'article[data-section-key="objective"] .os-markdown';
    await page.waitForFunction((selector) => {
      const block = document.querySelector(selector);
      return block?.querySelector(".os-caret") && block.textContent.includes("erythematous") &&
        !block.textContent.includes("bulging");
    }, {}, objective);
    await screenshot("06-streaming");
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent.includes("bulging"), {}, objective);
    const model = '[data-testid="model-badge"]';
    await page.waitForSelector(model);
    await page.reload({ waitUntil: "networkidle0" });
    assert.equal(await page.$eval(model, (badge) => badge.textContent.trim()), MOCK_MODEL);
    console.log("Verified two pre-newline stream states, visible caret, and model_used after reload");

    const priorSubjective = await page.$eval('article[data-section-key="subjective"] .os-markdown', (node) => node.textContent);
    await page.click(plan + ' button[title="Regenerate this section"]');
    await page.waitForFunction((selector) =>
      document.querySelector(selector + " .os-markdown")?.textContent.includes("Follow-up discussed"), {}, plan);
    await page.waitForSelector(generate);
    assert.equal(await page.$eval('article[data-section-key="subjective"] .os-markdown', (node) => node.textContent), priorSubjective);
    console.log("Verified per-section regeneration keeps other sections intact");

    // An empty visit leads with one large record button.
    const emptyId = await page.evaluate(async () => {
      const token = document.querySelector('meta[name="csrf-token"]').content;
      const res = await fetch("/api/visits", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token, Accept: "application/json" },
        body: JSON.stringify({ visit: { status: "draft" } }),
      });
      return (await res.json()).id;
    });
    await go("/visits/" + emptyId);
    await page.waitForSelector('[data-testid="start-recording-hero"]');
    await screenshot("10-empty-visit");
    await viewport(390, 844);
    await go("/visits/" + emptyId);
    await page.waitForSelector('[data-testid="start-recording-hero"]');
    await expectNoOverflow(page);
    await screenshot("10b-empty-visit-mobile");
    await viewport(1440, 900);
    await go("/visits");

    // New visit starts recording at once; the patient picker stays closed.
    const transcript = 'textarea[aria-label="Visit transcript text"]';
    const timer = '[data-testid="recording-timer"]';
    const finish = '[data-testid="finish-visit-btn"]';
    await clickText("aside button", "New visit");
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent.includes("00:02"), {}, timer);
    assert.equal(await page.$('input[aria-label="Search patients"]'), null, "Patient picker does not open on its own");
    assert.equal(await page.$eval('[data-testid="patient-picker"]', (chip) => chip.textContent.trim()), "Add patient");
    await screenshot("11-new-visit-recording");

    // The details-rail picker opens fully inside the narrow, scrolling rail.
    const rail = 'aside[aria-label="Visit details"]';
    await page.click(`${rail} button[aria-label="Add patient"]`);
    await page.waitForSelector(`${rail} [role="dialog"][aria-label="Choose patient"]`, { visible: true });
    const fit = await page.$eval(rail, (aside) => {
      const box = aside.getBoundingClientRect();
      const pop = aside.querySelector('[role="dialog"]').getBoundingClientRect();
      return { left: pop.left >= box.left, right: pop.right <= box.right };
    });
    assert.deepEqual(fit, { left: true, right: true }, "Rail patient popover fits inside the rail");
    await screenshot("11b-rail-patient-picker");
    await page.keyboard.press("Escape");
    await page.waitForFunction((selector) => !document.querySelector(`${selector} [role="dialog"]`), {}, rail);

    // The patient can be attached while recording.
    const patientSearch = 'input[aria-label="Search patients"]';
    await page.click('[data-testid="patient-picker"]');
    await page.waitForSelector(patientSearch, { visible: true });
    await page.type(patientSearch, "Morgan Example");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("[role=option]"))
      .some((option) => option.textContent.includes("Create new patient “Morgan Example”")));
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('[data-testid="patient-picker"]')?.textContent.trim() === "Morgan Example");
    assert(await page.$(timer), "Still recording after attaching the patient");

    // One click stops, transcribes the tail and writes the note.
    await page.click(finish);
    await page.waitForSelector('article[data-section-key="subjective"] .os-markdown');
    await page.waitForSelector('[data-testid="generate-note-btn"]');
    assert.equal(mock.audioUploads, 1);
    await screenshot("12-stop-and-create-note");
    await clickText('[role="tab"]', "Transcript");
    assert.equal(await page.$eval(transcript, (input) => input.value), AUDIO_TEXT);
    console.log("Verified New visit records immediately and Stop & create note transcribes and writes the note");

    // A second new visit can attach the existing patient by type-ahead.
    await clickText("aside button", "New visit");
    await page.waitForSelector(timer);
    await page.click('[data-testid="patient-picker"]');
    await page.waitForSelector(patientSearch, { visible: true });
    await page.type(patientSearch, "morg");
    await page.waitForFunction(() => document.querySelector("[role=option]")?.textContent.trim() === "Morgan Example");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('[data-testid="patient-picker"]')?.textContent.trim() === "Morgan Example");
    const patients = await page.evaluate(async () => (await fetch("/api/patients")).json());
    assert.equal(patients.filter((p) => p.name === "Morgan Example").length, 1, "Existing patient reused");

    await page.click('input[aria-label="Specialty"]');
    await page.keyboard.type("cardio");
    await page.waitForFunction(() => document.querySelector("[role=option]")?.textContent === "Cardiology");
    await screenshot("13-specialty-typeahead");
    const saveSpecialty = page.waitForResponse((response) =>
      response.request().method() === "PATCH" && response.ok());
    await page.keyboard.press("Enter");
    await saveSpecialty;

    // Pause and resume, then mobile view of the recording toolbar.
    await page.click('button[aria-label="Pause recording"]');
    await clickText("main button", "Resume");
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent.includes("00:02"), {}, timer);
    await viewport(390, 844);
    await page.waitForSelector(finish, { visible: true });
    await expectNoOverflow(page);
    await screenshot("14-recording-mobile");
    await viewport(1440, 900);
    await page.click(finish);
    await page.waitForSelector('article[data-section-key="subjective"] .os-markdown');
    await page.waitForSelector('[data-testid="generate-note-btn"]');
    await page.reload({ waitUntil: "networkidle0" });
    assert.equal(await page.$eval('input[aria-label="Specialty"]', (input) => input.value), "Cardiology");
    console.log("Verified attach-by-type-ahead, specialty, pause/resume while recording");

    // Typed edits persist, and Record adds to an existing transcript.
    await clickText('[role="tab"]', "Transcript");
    const pasted = "Fictional visit. Discussed bedtime routines.";
    await page.waitForSelector(transcript, { visible: true });
    await fill(page, transcript, "");
    await paste(page, transcript, pasted);
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.value === text, {}, transcript, pasted);
    const saveTranscript = page.waitForResponse((response) =>
      response.request().method() === "PATCH" && response.ok());
    await page.$eval(transcript, (input) => input.blur());
    await saveTranscript;
    await page.reload({ waitUntil: "networkidle0" });
    await clickText('[role="tab"]', "Transcript");
    assert.equal(await page.$eval(transcript, (input) => input.value), pasted);

    const uploadsBefore = mock.audioUploads;
    await page.click('[data-testid="record-btn"]');
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent.includes("00:02"), {}, timer);
    await page.click(finish);
    await page.waitForSelector('[data-testid="generate-note-btn"]');
    await page.reload({ waitUntil: "networkidle0" });
    await clickText('[role="tab"]', "Transcript");
    assert.equal(mock.audioUploads, uploadsBefore + 1);
    assert.equal(await page.$eval(transcript, (input) => input.value), pasted + "\n\n" + AUDIO_TEXT);
    console.log("Verified pasted text and recorded audio both survived reload");

    assert.deepEqual(errors, [], "Browser console, HTTP, and page errors");
    console.log("Zero browser console, HTTP, or page errors");
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
