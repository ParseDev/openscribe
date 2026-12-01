import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:3100";
const OUT_DIR =
  process.env.SHOTS_DIR ||
  path.join(os.homedir(), "work", "briefs", "openscribe", "shots");
const MOCK_PORT = 0;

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
    "## Subjective\n",
    "Right ear tugging and fussy nights since Tuesday. ",
    "Parent denies fever at home.\n",
    "\n## Objective\n",
    "- **Right TM:** erythematous, bulging, decreased mobility\n",
    "- **Left TM:** normal; no otorrhea\n",
    "\n## Assessment\n",
    "Right acute otitis media.\n",
    "\n## Plan\n",
    "- Start weight-based oral amoxicillin today\n",
    "- Acetaminophen or ibuprofen PRN ear pain\n",
    "- Return if fever develops or symptoms do not improve in 48–72 hours\n",
  ];

  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      req.resume();
      req.on("end", async () => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        for (const piece of pieces) {
          if (res.writableEnded) break;
          const chunk = { choices: [{ delta: { content: piece } }] };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          await new Promise((r) => setTimeout(r, 260));
        }
        if (!res.writableEnded) {
          res.write("data: [DONE]\n\n");
          res.end();
        }
      });
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(MOCK_PORT, "127.0.0.1", () => resolve(server));
  });
}

async function waitForFonts(page) {
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  });
  await new Promise((r) => setTimeout(r, 250));
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const executablePath = findChrome();
  console.log("Using Chromium:", executablePath);

  const mockServer = await startMockLlmServer();
  const mockPort = mockServer.address().port;
  console.log(`Mock LLM SSE server listening on http://127.0.0.1:${mockPort}`);

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--font-render-hinting=none"],
  });

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const page = await browser.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        consoleErrors.push(`HTTP ${res.status()} on ${res.url()}`);
      }
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    // 1. Landing desktop (1440x900)
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle0" });
    await waitForFonts(page);
    const loadedFonts = await page.evaluate(() =>
      [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family)
    );
    console.log("Loaded fonts on /:", [...new Set(loadedFonts)]);
    await page.screenshot({
      path: path.join(OUT_DIR, "01-landing-desktop.png"),
      fullPage: true,
    });
    console.log("Captured 01-landing-desktop.png");

    // 2. Landing mobile (390x844)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle0" });
    await waitForFonts(page);
    const mobileOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    console.log("Mobile viewport check:", mobileOverflow);
    if (mobileOverflow.scrollWidth > mobileOverflow.innerWidth) {
      throw new Error(
        `Mobile horizontal overflow: scrollWidth=${mobileOverflow.scrollWidth} > innerWidth=${mobileOverflow.innerWidth}`
      );
    }
    await page.screenshot({
      path: path.join(OUT_DIR, "02-landing-mobile.png"),
      fullPage: true,
    });
    console.log("Captured 02-landing-mobile.png");

    // 3. App empty selection state (1440x900)
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
    await page.goto(`${BASE_URL}/app`, { waitUntil: "networkidle0" });
    await page.waitForSelector('button[data-visit-id]', { timeout: 10000 });
    await waitForFonts(page);
    await page.screenshot({
      path: path.join(OUT_DIR, "03-app-empty.png"),
      fullPage: false,
    });
    console.log("Captured 03-app-empty.png");

    // 4. App with seeded visit & rendered Markdown note (click first visit: Jordan Avery)
    await page.click('button[data-visit-id]');
    await page.waitForSelector('article[data-section-key="subjective"]', { timeout: 10000 });
    await waitForFonts(page);
    await page.screenshot({
      path: path.join(OUT_DIR, "04-app-visit-note.png"),
      fullPage: false,
    });
    console.log("Captured 04-app-visit-note.png");

    // Verify A4: inline Markdown edit + PATCH + reload persistence
    const originalPlan = await page.$eval(
      'article[data-section-key="plan"] .os-markdown',
      (el) => el.innerText
    );
    await page.click('article[data-section-key="plan"] button[title="Edit section Markdown"]');
    await page.waitForSelector('article[data-section-key="plan"] textarea');
    await page.evaluate(() => {
      const ta = document.querySelector('article[data-section-key="plan"] textarea');
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      ).set;
      nativeSetter.call(ta, ta.value + "\n- **Follow-up:** nurse check-in in 48 hours");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.click('article[data-section-key="plan"] button:has-text("Save")').catch(async () => {
      // Puppeteer doesn't support :has-text; click via evaluate
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('article[data-section-key="plan"] button')];
        btns.find((b) => b.textContent.trim() === "Save")?.click();
      });
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('article[data-section-key="plan"] .os-markdown')
          ?.innerText.includes("nurse check-in in 48 hours"),
      { timeout: 5000 }
    );
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForSelector('article[data-section-key="plan"] .os-markdown');
    const persisted = await page.$eval(
      'article[data-section-key="plan"] .os-markdown',
      (el) => el.innerText.includes("nurse check-in in 48 hours")
    );
    if (!persisted) {
      throw new Error("A4 check failed: edited section did not survive reload!");
    }
    console.log("Verified A4: section edit persisted via PATCH and survived reload.");

    // Restore original Plan markdown so seeded visit stays clean
    await page.click('article[data-section-key="plan"] button[title="Edit section Markdown"]');
    await page.waitForSelector('article[data-section-key="plan"] textarea');
    await page.evaluate(() => {
      const ta = document.querySelector('article[data-section-key="plan"] textarea');
      const cleaned = ta.value.replace(/\n- \*\*Follow-up:\*\* nurse check-in in 48 hours/g, "");
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      ).set;
      nativeSetter.call(ta, cleaned);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      const btns = [...document.querySelectorAll('article[data-section-key="plan"] button')];
      btns.find((b) => b.textContent.trim() === "Save")?.click();
    });
    await new Promise((r) => setTimeout(r, 350));

    // 5. Settings modal
    await page.click('button[aria-label="Open settings"]');
    await page.waitForSelector('#settings-modal-title', { timeout: 5000 });
    await waitForFonts(page);
    await page.screenshot({
      path: path.join(OUT_DIR, "05-settings.png"),
      fullPage: false,
    });
    console.log("Captured 05-settings.png");

    // Configure mock OpenAI-compatible provider via Settings modal UI for live streaming capture
    await page.select("#set-provider", "openai_compatible");
    await page.waitForSelector("#set-base-url");
    await page.evaluate((port) => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value"
        ).set;
        setter.call(el, val);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      };
      setVal("#set-model", "mock-scribe-1");
      setVal("#set-base-url", `http://127.0.0.1:${port}/v1`);
      setVal("#set-api-key", "mock-local-demo-key");
    }, mockPort);

    await page.evaluate(() => {
      const btns = [...document.querySelectorAll('div[role="dialog"] button')];
      btns.find((b) => b.textContent.trim() === "Save settings")?.click();
    });
    await page.waitForFunction(
      () => document.body.innerText.includes("Settings saved to local SQLite."),
      { timeout: 5000 }
    );
    await page.click('button[aria-label="Close settings"]');

    // 6. Mid-stream SSE capture on Priya N. (3rd seeded visit)
    const priyaClicked = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('button[data-visit-id]')];
      const target = btns.find((b) => b.innerText.includes("Priya")) || btns[btns.length - 1];
      if (!target) return false;
      target.click();
      return true;
    });
    if (!priyaClicked) throw new Error("Could not find draft visit to stream.");
    await page.waitForSelector('[data-testid="generate-note-btn"]', { timeout: 5000 });
    await page.click('[data-testid="generate-note-btn"]');

    // Wait until at least 2 sections have appeared and the blinking caret is visible mid-stream
    await page.waitForFunction(
      () =>
        document.querySelectorAll("article[data-section-key]").length >= 2 &&
        Boolean(document.querySelector(".os-caret")),
      { timeout: 8000 }
    );
    await new Promise((r) => setTimeout(r, 420));
    await page.screenshot({
      path: path.join(OUT_DIR, "06-streaming.png"),
      fullPage: false,
    });
    console.log("Captured 06-streaming.png (mid-stream with live caret!)");

    // Wait for stream to finish and confirm model_used badge is persisted
    await page.waitForSelector('[data-testid="model-badge"]', { timeout: 10000 });
    const modelBadge = await page.$eval('[data-testid="model-badge"]', (el) => el.innerText.trim());
    console.log("Verified A5/A6: stream finished and persisted model_used =", modelBadge);

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      console.error("Console errors:", consoleErrors);
      console.error("Page errors:", pageErrors);
      process.exitCode = 1;
    } else {
      console.log("Zero console errors and zero page errors.");
    }
  } finally {
    await browser.close();
    mockServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
