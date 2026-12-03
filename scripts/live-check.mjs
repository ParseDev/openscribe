// Live transcription check against a real speech-to-text provider.
//
//   OPENSCRIBE_STT_PROVIDER=soniox OPENSCRIBE_STT_API_KEY=... bin/rails server -p 3100
//   LIVE_AUDIO=speech.wav LIVE_EXPECT="sore throat" node scripts/live-check.mjs
//
// Chromium plays LIVE_AUDIO (WAV) as the microphone. The script signs up,
// starts a new visit, waits for live words to appear while the visit is still
// recording, then stops and checks that the saved transcript holds the speech.
// Screenshots go to tmp/shots/live-*.png.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:3100";
const OUT_DIR = process.env.SHOTS_DIR || path.resolve("tmp/shots");
const AUDIO = process.env.LIVE_AUDIO;
const EXPECT = (process.env.LIVE_EXPECT || "").toLowerCase();
const EMAIL = process.env.LIVE_EMAIL;
const PASSWORD = process.env.LIVE_PASSWORD;

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = path.join(os.homedir(), ".cache", "puppeteer", "chrome");
  for (const version of fs.readdirSync(root)) {
    const candidate = path.join(root, version, "chrome-linux64", "chrome");
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Set CHROME_PATH");
}

assert(AUDIO && fs.existsSync(AUDIO), "Set LIVE_AUDIO to a WAV file");
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  args: [
    "--no-sandbox",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${path.resolve(AUDIO)}`,
    "--autoplay-policy=no-user-gesture-required",
  ],
});
const errors = [];
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
  });
  const sockets = [];
  const cdp = await page.createCDPSession();
  await cdp.send("Network.enable");
  cdp.on("Network.webSocketCreated", ({ url }) => sockets.push(url));
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });

  if (EMAIL) {
    await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle0" });
    await page.type("#email_address", EMAIL);
    await page.type("#password", PASSWORD);
  } else {
    await page.goto(`${BASE_URL}/signup`, { waitUntil: "networkidle0" });
    await page.type("#user_email_address", `live-${Date.now()}@example.com`);
    await page.type("#user_password", "live-check-password");
  }
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click('input[type="submit"], button[type="submit"]')]);
  await page.waitForSelector("aside button");

  const started = Date.now();
  await page.evaluate(() => {
    [...document.querySelectorAll("aside button")].find((b) => b.textContent.includes("New visit")).click();
  });
  await page.waitForSelector('[data-testid="live-transcript"]');
  assert.match(new URL(page.url()).pathname, /^\/visits\/[0-9a-f-]{36}$/);

  // Words must show up while the visit is still recording.
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="live-transcript"]');
    return el && !el.textContent.startsWith("Listening") && el.textContent.trim().split(/\s+/).length >= 3;
  }, { timeout: 30000 });
  const firstWordsMs = Date.now() - started;
  await new Promise((resolve) => setTimeout(resolve, 9000));
  const midText = await page.$eval('[data-testid="live-transcript"]', (el) => el.textContent);
  await page.screenshot({ path: path.join(OUT_DIR, "live-1-recording.png") });
  console.log(`First live words after ${firstWordsMs} ms. Mid-visit text: ${midText.slice(0, 160)}`);
  assert(sockets.some((url) => url.startsWith("wss://stt-rt.soniox.com/")), `No Soniox WebSocket: ${sockets}`);

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await page.screenshot({ path: path.join(OUT_DIR, "live-2-recording-mobile.png") });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });

  // Let the rest of the speech play, then stop and write the note.
  const playMs = Number(process.env.LIVE_PLAY_MS || 26000);
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, playMs - (Date.now() - started))));
  await page.click('[data-testid="finish-visit-btn"]');
  await page.waitForFunction(() => !document.querySelector('[data-testid="live-transcript"]'), { timeout: 30000 });

  const visitId = new URL(page.url()).pathname.split("/").pop();
  const saved = await page.evaluate(async (id) => (await (await fetch(`/api/visits/${id}`)).json()).transcript, visitId);
  console.log(`Saved transcript (${saved.length} chars): ${saved}`);
  if (EXPECT) assert(saved.toLowerCase().includes(EXPECT), `Transcript lacks "${EXPECT}"`);

  await page.waitForSelector('article[data-section-key] .os-markdown', { timeout: 60000 }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 4000));
  await page.screenshot({ path: path.join(OUT_DIR, "live-3-note.png") });
  const banner = await page.$eval("body", (body) => body.innerText.match(/out of credits|not transcribed|could not/i)?.[0] || "");
  assert.equal(banner, "", "No error banner after stopping");
  console.log("Errors:", errors.length ? errors : "none");
} finally {
  await browser.close();
}
