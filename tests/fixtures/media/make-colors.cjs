// Writes colors.webm next to this file: 8 s of 160x90 video at 10 fps, one solid color per 2 s (red 0-2, green 2-4, blue 4-6, yellow 6-8),
// with a keyframe every half second. Run: node tests/fixtures/media/make-colors.cjs
// The frames are drawn in Chromium and encoded to VP8 by the ffmpeg build that Playwright ships.
const { spawn } = require("node:child_process");
const { readdirSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { chromium } = require("playwright");

const COLORS = [[204, 0, 0], [0, 136, 0], [0, 0, 204], [204, 204, 0]];
const cache = join(process.env.LOCALAPPDATA || process.env.HOME + "/.cache", "ms-playwright");
const ffmpeg = readdirSync(cache).filter(d => d.startsWith("ffmpeg-")).map(d => join(cache, d, process.platform === "win32" ? "ffmpeg-win64.exe" : "ffmpeg-linux")).find(existsSync);

(async () => {
  const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage();
  const frames = await page.evaluate(colors => {
    const canvas = document.createElement("canvas"); canvas.width = 160; canvas.height = 90;
    const ctx = canvas.getContext("2d");
    return Array.from({ length: 80 }, (_, i) => {
      ctx.fillStyle = `rgb(${colors[Math.floor(i / 20)].join(",")})`; ctx.fillRect(0, 0, 160, 90);
      return canvas.toDataURL("image/jpeg", 0.95).split(",")[1];
    });
  }, COLORS);
  await browser.close();
  const out = join(__dirname, "colors.webm");
  const encoder = spawn(ffmpeg, ["-y", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", "10", "-i", "pipe:0", "-c:v", "libvpx", "-b:v", "300k", "-g", "5", "-pix_fmt", "yuv420p", "-f", "webm", out], { stdio: ["pipe", "ignore", "inherit"] });
  for (const frame of frames) encoder.stdin.write(Buffer.from(frame, "base64"));
  encoder.stdin.end();
  await new Promise((resolve, reject) => encoder.on("close", code => code ? reject(new Error("ffmpeg exited " + code)) : resolve()));
})();
