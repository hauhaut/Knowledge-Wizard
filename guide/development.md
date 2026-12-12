# Development

[Knowledge Wizard](../README.md) · [Workflows](workflows.md) · [Everyday use](using.md) · [Models](models.md) · [Privacy and storage](privacy.md) · [Troubleshooting](troubleshooting.md) · [Development](development.md)

Use Node.js 24.5 or later, Chrome and Python 3. Run these commands from the repository root.

```sh
npm ci --ignore-scripts
npm test
node build-firefox.mjs
```

Chrome loads the folder containing `manifest.json` directly. After an edit, reload the extension in `chrome://extensions` and reopen the panel. For Firefox, rebuild and reload the temporary add-on from `firefox-build/manifest.json`. See [installation](../README.md#install).

The extension code lives in [src](../src/). The [vendor directory](../vendor/README.md) lists bundled libraries, fonts, licences and hashes. The npm packages are development dependencies.

## Choose a test suite

| Command | Coverage |
| --- | --- |
| `npm run test:unit` | Provider streams, sign-in, request limits, retrieval, document parsing, digests, Studio, security rules and vendor hashes |
| `npm run test:browser` | The actual panel with simulated extension APIs and scripted replies. Includes storage, rendering, citations, library search, voice, accessibility and both themes. |
| `npm test` | Unit and browser tests, up to four files at a time |
| `TEST_BUDGETS=1 npm test` | The same tests with release timing checks enabled |

Timing checks depend on machine load. They cover stalls during file reads and quote checks, plus drawing time under CPU throttling. The default run skips the two timing-only tests and keeps the functional checks in the others.

To investigate a browser failure, set `TEST_ARTIFACTS` to a screenshot directory. Use `TEST_BROWSER_CHANNEL=msedge` for Edge. To reproduce a timing issue, try `TEST_CPU_THROTTLE=6` or `TEST_SLOW_HISTORY=300`.

### Installed extension

Use Chromium to exercise capture and permission APIs with the extension installed.

```sh
npx playwright install chromium
npm run test:extension
```

### Firefox

Install Firefox and uv. The 12 smoke tests use separate profiles and local sample servers. If Selenium reports “binary is not a Firefox executable” with the Firefox snap, set `SE_BROWSER_PATH=/snap/firefox/current/usr/lib/firefox/firefox` in your environment first.

```sh
node build-firefox.mjs
for f in tests/extension/firefox-*smoke.py; do
  uv run --no-project --with selenium==4.48.0 python "$f" || break
done
```

Run `npx web-ext@10.10.0 lint --source-dir firefox-build` to lint the packaged files. Check warnings against the source, especially browser-specific APIs, markup handling and bundled libraries.

## Live model checks

The [live scripts](../tests/live/) run separately from `npm test`. Read the header of the script you plan to run. Some need a local server or a Z.AI Coding Plan key in `ZAI_API_KEY`. Hosted requests can count against your plan.

- [libtools.cjs](../tests/live/libtools.cjs) tests library retrieval by default. Choose `KW_SUITE=cut` for excerpts, `whole` for full-document questions or `studio` for study material.
- [quality.cjs](../tests/live/quality.cjs) covers visual answers and summaries. Set `KW_SUITE=documents KW_PARTS=1` for multi-part summaries.
- [citation-check.cjs](../tests/live/citation-check.cjs) replays saved answers from `quality.cjs` without calling a model. Set `KW_RUNS` to the saved JSONL files. Use `KW_SHIFT=3` to check citations against a different source.

### Earlier measurements

These are historical results from the project guides. The raw runs aren't in the repository. Treat them as examples of what the tests measure. Input sizes, model versions and request counts differ across runs.

#### Long documents

The following runs used glm-5.4 and synthetic reports.

| Task | Recorded result |
| --- | --- |
| Find a fact beyond the opening text of a 600,000-character report | Ten questions over three runs. With matching excerpts, 30 of 30 answers cited the target passage. With only the opening text, none did. Five questions about the start still worked. |
| List 40 incidents in a 400,000-character report | Across three runs, a single request listed 14 each time. **Answer from all of it** listed all 40 each time. |
| Summarize a 600,000-character report | Single-request summaries included 24 of 90 planted facts. The two completed multi-part runs included 60 of 60. The totals cover different numbers of completed runs. |

Listing the incidents took about 17,000 tokens and 15 to 29 seconds for one request. Reading in sections took five requests, about 89,000 tokens and 75 to 129 seconds. For summaries, the multi-part runs took about 11 minutes and 187,000 tokens each across 11 requests.

An earlier test enabled extra source reads without supplying matching excerpts. The model cited the target in 28 of 30 questions about later sections. All 45 questions, including the 15 about the opening, took two to five requests. With excerpts and the tool available, all 45 took one request each.

#### Studio

The test used glm-5.4 with a 131,072-token context window and a 400,000-character station log. The log contained 30 dated events spread across the beginning, middle and end.

| Output | Coverage in the recorded runs |
| --- | --- |
| Flashcards | A request containing the first 339,476 characters covered the 20 events in that portion. Four separate requests covering the full log produced cards for 28 events in each of three runs. |
| Quiz | With the full log in one request, four runs covered 30, 26, 27 and 22 events. The last run returned 28 questions. With the earlier four-part setup, quizzes covered 24 or 25 events. |
| Timeline | Three single-request runs included all 30 events with correct dates. One run had two pairs out of order. The four-part timelines included all 30 in date order. |
| Slide outline and mind map | One full-log outline covered all 30 events on ten slides. A map from the first 348,350 characters covered 17 events. A map from all sections covered 12 and included more topics. Each case ran once. |

The last section contained three events in about 16,000 characters. Its share of a 30-card deck was one card. This is the trade-off in allocating cards by section length. An extra model request to merge results also introduced ordering errors in a timeline. Studio now merges rows, cards, questions and events in code.

#### Library, citations and visuals

- On a library of 30 documents, glm-5.4 cited the expected passage for 14 of 15 questions. The median amount of library text added was 2,452 characters.
- Across 898 saved answers from GLM-5.3-Flash and glm-5.4, the citation checker marked 7% of statements **✗** against the original source and 94% against a different source. This measures text matching. It doesn't establish factual accuracy.
- On 14 short examples with an expected visual format, local GLM-5.3-Flash picked an accepted format in all 42 responses. A separate essay with no quantities to compare produced no visual in three answers and one list in three summaries.

## Rebuild the demo media

The [showcase scripts](../tests/showcase/) drive the panel with scripted replies and sample sources. Use an FFmpeg build with libx264 and GIF encoding. Set `SHOWCASE_OUT` to preview the files in a separate directory.

```sh
SHOWCASE_OUT=/tmp/kw-showcase FFMPEG=/path/to/ffmpeg node tests/showcase/make-media.cjs
```

Omit `SHOWCASE_OUT` to replace the files in [assets/showcase](../assets/showcase/README.md).
