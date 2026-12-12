// An OpenAI-style /v1/audio/speech server made of what Windows ships: the System.Speech (SAPI) voices, on the CPU. For the live checks only.
//   node tests/live/sapi-speech-server.cjs [port]      (default 8890)
// POST /v1/audio/speech { input, voice } with the name of an installed SAPI voice ("Microsoft David Desktop") answers with a WAV file, whatever
// response_format asks for; anything else on the way in is refused the way a real server would: 400 with the reason.
const { createServer } = require("node:http");
const { execFile } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const SCRIPT = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SelectVoice($env:KW_VOICE); $s.SetOutputToWaveFile($env:KW_OUT); $s.Speak($env:KW_TEXT); $s.Dispose()";

// Starts the server; resolves with { port, requests, close }. requests holds { input, voice } of every call, in the order they came in.
function listen(port = 8890) {
  const requests = [], folder = mkdtempSync(join(tmpdir(), "kw-sapi-"));
  let count = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (req.method === "OPTIONS") { res.setHeader("Access-Control-Allow-Headers", "*"); return res.writeHead(204).end(); }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { return res.writeHead(400).end("not JSON"); }
      if (req.url.split("?")[0] !== "/v1/audio/speech" || !body.input || !body.voice) return res.writeHead(400).end("POST /v1/audio/speech needs input and voice");
      requests.push({ input: body.input, voice: body.voice });
      const out = join(folder, ++count + ".wav");
      execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { env: { ...process.env, KW_VOICE: body.voice, KW_TEXT: body.input, KW_OUT: out } }, error => {
        if (error) return res.writeHead(400).end(String(error.message).slice(0, 300));
        res.writeHead(200, { "Content-Type": "audio/wav" }).end(readFileSync(out));
      });
    });
  });
  return new Promise(resolve => server.listen(port, "127.0.0.1", () => resolve({ port: server.address().port, requests, close: () => { server.close(); server.closeAllConnections(); rmSync(folder, { recursive: true, force: true }); } })));
}

module.exports = { listen };
if (require.main === module) listen(Number(process.argv[2]) || 8890).then(({ port }) => console.log(`SAPI speech server on http://127.0.0.1:${port}/v1`));
