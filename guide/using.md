# Everyday use

[Knowledge Wizard](../README.md) · [Workflows](workflows.md) · [Everyday use](using.md) · [Models](models.md) · [Privacy and storage](privacy.md) · [Troubleshooting](troubleshooting.md) · [Development](development.md)

Press **Alt+S** to summarize the current page. If you've selected more than 200 characters, the panel uses the selection. For a shorter excerpt, right-click it and choose **Summarize selection**.

Choose **Short**, **Medium** or **Detailed** to cap the answer at 2,500, 5,000 or 10,000 tokens. The **Read** line under the summary tells you what reached the model. You'll find the same information in Markdown exports.

## Ask a question

Type your question and press **Enter**. Use **Shift+Enter** for a new line. Paste a screenshot, drag in a file or type `@` to include a tab, workspace source or library document just for this question.

The switch below the text box controls where the model looks.

| Mode | Where it looks |
| --- | --- |
| **Ask** | The sources you've selected. The model can also [search your library](workflows.md#ask-your-library) if you allow it. |
| **Library** | Saved passages first. This mode skips the open page. |
| **Research** | Web pages found through [searches you approve](workflows.md#research-with-approved-searches). |

For several documents, add them under **Sources**. Tick the ones you want to include in the next question. **Summarize** gives each document its own summary. By default, three run at once. Set **Settings → Advanced → Concurrent document summaries** to a value from 1 to 4 to change that.

**Stop** keeps the queue. Press **Summarize** again to finish the remaining documents, or retry a failed one on its own.

### Prompts and instructions

Click **Explain visually**, **Explain simply** or **Key takeaways** above the text box. Type `/` at the start of a question for the full list, including contract review, translation and flashcards. You can also run saved prompts from the page's right-click menu.

Under **Settings → Prompts**, edit a template, restrict it to certain sites, or import and export prompts. Templates accept `{{selection}}`, `{{page}}`, `{{sources}}`, `{{input}}`, `{{language}}` and `{{date}}`.

The first two attach the selection or page as a separate source. The question refers to the page by address. Its title and text stay in the source. Click **Full prompt** to see the template behind a question like `/visual · quarterly sales`.

For instructions that apply to every question in a workspace, use the field under its name in **Sources**. These follow your general instructions from **Settings → Output**. Workspace exports include them. If you import someone else's workspace, check its instructions before you ask anything.

### Read and edit an answer

The footer shows the connection, model and [citation checks](workflows.md#compare-two-sources-and-check-the-citations), plus token counts and cost when available. Hover over a link to see its destination.

- **Continue** resumes an answer that hit its limit or stalled.
- **Regenerate** and **Edit question** apply to the latest answer. You can delete any turn.
- **Read aloud** speaks the answer sentence by sentence. Open **Workspace** to export it or copy rich text.

The panel highlights code, renders math with KaTeX and draws Mermaid diagrams once their code blocks close. Very large diagrams and deeply nested formulas appear as source text with an explanation. The formula limit is 20,000 characters.

**Suggested follow-ups** cost one extra request for up to three questions. By default, only local models get that request. Change **Settings → Output → Suggest follow-up questions** to include hosted models or switch suggestions off. Asking a new question cancels any pending suggestions.

Under **Settings → Appearance**, adjust the theme, text size and line width for the panel, workspace and PDF reader.

## Long sources

Suppose you ask about the renewal date in a 40-page contract. The first 14 pages fit in one request, but the date is in an appendix. Knowledge Wizard searches the rest for passages related to your question and can include them in the same request.

Check the **Read** line before relying on the answer. For example, `Read: pages 1–14 of 40; page 14 in part; also 2 passages on the question` means the model saw excerpts from later pages. It may still have missed a clause.

| What you need | What to choose |
| --- | --- |
| A specific date or figure | Ask directly. Include the terms used in the document if you know them. |
| Every deadline, including exceptions | Choose **Answer from all of it** under the latest answer if the source was cut short. |
| A summary of every section | Choose **Summarize all of it** under a partial summary. |
| A quiz or timeline covering every section | Use [**Make from all of it** in Studio](workflows.md#studio-and-the-audio-overview). |

### How the panel picks excerpts

The panel splits text into passages of up to 4,000 characters, preferring page, heading and paragraph breaks. It ranks passages by the words in your question. Rare terms carry more weight. Numbers matter more when you ask for an amount.

The best matches can use up to half the space available for that source. The beginning fills the rest. If no passage stands out, the model gets the beginning alone. A model with tool support can also [request more text](models.md#let-the-model-read-more).

### Reading the whole source

Check the button for the request count before you start. With a hosted provider, each request can cost money or count against your plan.

For a multi-part summary or answer, the model takes notes on each part, then combines the notes in a final request. The panel checks citations against the source. **Continue** and **Regenerate** on a full answer reuse its notes.

- The panel reads up to 12 parts. It prefers page, slide, chapter, heading and paragraph breaks. When a table spans parts, it repeats the sheet heading and column labels.
- A failed request gets one retry, including the final request. **Stop** keeps the previous result. **Local only** applies to every part.
- The panel can go back to a saved PDF for pages beyond the original limits. If it only has part of a page or transcript, the source card tells you which limit to raise.

In a long conversation the oldest turns drop out first. The answer tells you how many. If the server rejects a request for length and reports its limit, the panel adjusts the request and retries once. See [context limits](models.md#model-settings-context-limits-and-response-timing).

## Documents, spreadsheets, slides and books

Use **Sources → Files** to keep a file in the workspace or attach it to a single question. The browser unpacks Office, OpenDocument and EPUB files locally. The limits are 100 MB per file and 8 million characters of extracted text. Check the source card for omissions.

| File | What the model gets |
| --- | --- |
| Word and OpenDocument text | Headings, lists, tables and footnotes. The text reads as if you accepted all changes. Tracked edits and comments appear separately. |
| Excel, OpenDocument sheets, CSV and TSV | Sheet names, statistics across all rows, data from charts, formulas, notes and merged cells. Small sheets include every row. Large sheets include the first 30 and last 5. |
| PowerPoint and OpenDocument slides | Slides in presentation order with speaker notes, tables and chart data. Hidden slides are marked. |
| EPUB | Chapters in table-of-contents order. DRM-protected books won't open. |
| Jupyter notebooks | Cells and outputs, with a count of omitted images. |

For a workbook, **35 of 200,000 rows sent** means the statistics cover all 200,000 rows but the model can inspect only 35 individual rows. The reader uses saved cell values without recalculating formulas. A duration formatted as `[h]:mm` keeps elapsed hours, so a day and a half reads as `36:00`. Semicolon-separated CSVs default to decimal commas unless the numbers use decimal points.

The reader skips external resources such as linked images, fonts and other workbooks. If you add a password-protected document, an older Office binary file or a ZIP archive, check the message on its card.

## PDFs, video and recordings

**PDFs.** The panel uses PDF.js to read text. For a scanned page or a chart, open **Sources → PDF pages** and select the pages to send as images to a vision model. **Open PDF page** takes you to the cited page in the built-in reader.

**Video.** The panel reads captions from YouTube, Vimeo and HTML5 subtitle tracks. YouTube chapters become headings. Watch pages, Shorts, embedded players, live players and `youtu.be` links are supported.

- Click a timestamp such as `[S1 12:34]` to play from there. For an attached recording, it opens the matching transcript passage.
- **At this moment** includes the transcript from 90 seconds before the playhead to 30 seconds after. Tick **With the frame** to include the image.
- **Capture key frames** attaches up to 12 frames to your next question.

**Transcription.** If captions are missing, Chrome can record tab audio while the video plays silently at normal or double speed. Closing the panel stops recording and restores playback settings. You can also attach a recording or add its direct URL.

Set the server and model under **Settings → Audio**. The server needs an OpenAI-compatible `/v1/audio/transcriptions` endpoint. Options include vLLM, speaches, Groq and OpenAI. For whisper.cpp, use `--inference-path /v1/audio/transcriptions`. The progress line shows where the audio goes.

Dictation uses the same server. Press the microphone button to start, then press it again to insert the transcript at the cursor.

## Web addresses and links

Paste one address per line under **Sources → Add URL**. To collect links from an open page, filter **Links on page**, drag a bookmark into the panel or right-click a selection and choose **Add links in selection to workspace**.

The browser first tries to download the article directly. It keeps headings, lists, tables and code in Markdown and strips navigation and footers. If a site requires a sign-in or builds the page with scripts, the extension can open a background tab and close it after reading. It can read text in open shadow roots.

Adding a link fetches its contents. The model receives them when you ask a question or summarize. [Research and digests](privacy.md#cookies-and-web-pages) use different cookie rules and skip pages that need a tab.

| Download | Limit |
| --- | --- |
| Page, text file or image | 32 MB |
| Office file, OpenDocument file or EPUB | 100 MB |
| PDF | 256 MB |
| Recording | 1 GB |

The panel uses site-specific readers for Reddit threads, Hacker News items, GitHub repositories, files, notebooks, issues and pull requests. For arXiv papers it tries HTML first, then PDF.

### Google Docs, Sheets, Slides and Drive

Add the address or open the file in a signed-in tab and choose **Summarize**. The panel requests an export. If the direct download fails, it can retry from a background tab using your session.

- **Docs** keeps each tab under its own heading in document order. For meeting notes, check that both Notes and Transcript appear. The card flags missing tabs or an incomplete tab list. A Word document opened without conversion comes from Drive.
- **Sheets** exports the workbook. Above 100 MB, the reader tries the open sheet.
- **Slides** can use visible slide text when the editor returns a web page instead of the deck. The card tells you when it used this fallback.

If Google denies the export, check that your account can download the file. Try a tab signed in to the right account, or download a DOCX, XLSX or PPTX copy and add it under **Files**. The menus in Docs and Sheets contain no document text.

Older library entries sometimes contain only editor menus. Adding one to a workspace, mentioning it with `@` or reopening its conversation triggers another read. The Google reader tests replay recorded responses and don't contact live Google servers.

## Images, charts and changing pages

Choose **Visible page + text** to send a PNG with the text of the current page. For Google editors the text comes from the export or visible slides. If only the screenshot is available, the source card says so.

Under **Sources → Capture page**, choose **Focus area** to crop small labels at their original resolution. You can name a crop and reuse it. Check the boundaries after a dashboard changes layout.

**Full page** scrolls through up to eight screens, taking one screenshot every 0.6 seconds. Fixed headers appear once. The browser returns to your original position and the card flags pages that exceed eight screens.

For live dashboards, enable **Refresh page image with each question**. Normally the model sees the latest snapshot. **Compare previous and current captures** sends both, including every screen of a full-page capture.

## Digests and redline

### Schedule a digest

Open **Settings → Digests**. Enter RSS or Atom feeds and pages, one URL per line, or add searches. Choose a schedule from hourly to weekly, give the model instructions and set how many digests to keep. Click **Run now** to test it.

Digests run while the browser is open. Each run saves a workspace in **History** and shows a notification. Daily and weekly schedules keep the same local time through daylight saving changes.

- On the first run, the newest results appear and older entries count as seen.
- Later runs take up to 20 new items across all sources, oldest first. Remaining items roll over as long as the feed still lists them.
- The same text and date at a different URL count as a duplicate. A new date counts as a new notice. A feed that returns a web page appears as unread for that run.

A digest keeps the model you selected when you created it. Subscription sign-in can't run digests. A **Local only** digest needs a local model and, for searches, a local SearXNG server. Reading a private network address makes the saved workspace local only.

### Compare revisions

Choose **Sources → Compare versions** to compare two texts or a page and its earlier saved copy. The panel highlights changed words and includes page numbers for PDFs. **Explain changes** sends just the edits with a little surrounding text.

When you revisit a saved page, a notice shows the previous save date and counts additions and deletions. Click **Compare** to inspect them. Automatic checks skip PDFs and videos because those require downloads.

## Keyboard

| Keys | Action |
| --- | --- |
| Alt+S | Summarize the current page |
| Enter / Shift+Enter | Send / start a new line |
| `/` at the start of a question | Browse prompts |
| `@` | Add a tab, source or library item to this question |
| ↑ ↓, Enter or Tab, Esc | Move, accept or close in either menu |
| Esc | Close a quote preview, discard a recording or cancel transcription |
| ← → Home End | Move between Conversation, Sources, Notes and Studio |
| Enter in **Find a passage** | Show the matching passage |
