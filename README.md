# Knowledge Wizard

**Ask one question across your open tabs, PDFs and spreadsheets.** Click a citation to see the original paragraph, spreadsheet cell or video timestamp.

Turn a chapter into flashcards or plot a year of sales in your browser's side panel. Connect a hosted model or [run one locally](#privacy).

**Download** · [Chrome ZIP](https://github.com/hauhaut/Knowledge-Wizard/releases/download/v1.6.2/knowledge-wizard-chrome.zip) · [Firefox ZIP](https://github.com/hauhaut/Knowledge-Wizard/releases/download/v1.6.2/knowledge-wizard-firefox.zip) · [Get started](#install) · [Examples](#examples) · [User guide](guide/using.md)

**One laptop, two battery tests.** The spec sheet says up to 14 hours. A reviewer got 9 hours and 40 minutes. Which figure would you plan your day around?

[![Explain visually turns the spec sheet and review into a diagram and a side-by-side comparison of the battery tests.](assets/showcase/visual-answer.gif)](assets/showcase/visual-answer.mp4)

The manufacturer played a video with Wi-Fi off. The reviewer browsed the web with Wi-Fi on and a brighter screen. [Watch the comparison](assets/showcase/compare-sources.mp4) to see how to check the reviewer's exact words.

*The [demos](assets/showcase/README.md) use sample documents and scripted answers in the real panel.*

## Install

Extract the [Chrome ZIP](https://github.com/hauhaut/Knowledge-Wizard/releases/download/v1.6.2/knowledge-wizard-chrome.zip) or [Firefox ZIP](https://github.com/hauhaut/Knowledge-Wizard/releases/download/v1.6.2/knowledge-wizard-firefox.zip). You'll need a running local model or a hosted provider account.

- **Chrome 120 or later** · Open `chrome://extensions`, turn on **Developer mode** and click **Load unpacked**. Select the extracted folder containing `manifest.json`. Keep that folder in place. For local PDFs, enable **Allow access to file URLs** in the extension's **Details**.
- **Firefox 140 or later** · Open `about:debugging` → **This Firefox** → **Load Temporary Add-on** and select the extracted `manifest.json`. In `about:addons`, open **Knowledge Wizard → Permissions** and enable **Access your data for all websites**. Reload the temporary add-on after each browser restart.

[Build from source](guide/development.md) · [Troubleshooting](guide/troubleshooting.md)

### Connect a model

Click the Knowledge Wizard toolbar icon.

- **Local** · If you're running Ollama, LM Studio, llama.cpp, vLLM or SGLang on this computer, look for **Use it** or **Choose a model**. For another machine, see [local servers](guide/models.md#local-servers).
- **Hosted** · Open **Settings → Connections → Add a hosted connection**, choose a provider, enter your API key and click **Add connection**. Pick a model under **Your connections**.

### Try it on this README

Return to this page. In a fresh workspace, select **Ask**, paste this question and press **Enter**.

> What can a hosted model search by default? Quote the sentence that tells me how to switch that off and cite it.

Click the citation and compare the answer with [Privacy](#privacy). For a direct quote, **✓** means the wording matches, **≈** marks a related passage and **✗** means the panel couldn't find it.

<details>
<summary><strong>See how citation checks and Local only work</strong></summary>

<p align="center">
  <a href="assets/showcase/compare-sources.mp4"><img width="43%" src="assets/showcase/loop-citations.gif" alt="Hovering over a citation to compare a quote with the reviewer's exact words"></a>
  <a href="guide/privacy.md#local-only"><img width="43%" src="assets/showcase/loop-local.gif" alt="Turning on Local only and seeing the panel refuse a hosted model"></a>
</p>

[Reading the citation marks](guide/workflows.md#read-the-marks) · [What Local only blocks](guide/privacy.md#local-only)

</details>

## Examples

**Compare two tabs.** Open a product page and a review. Go to **Sources → Open tabs**, select both and click **Add selected**. Ask “Which claims did the reviewer actually test?” Try **Explain visually** for a diagram like the one above.

**Study a chapter.** Add a textbook PDF under **Sources → Files** and click **Summarize**. If only part fits, choose **Summarize all of it**. In **Studio**, turn it into flashcards to practise in the panel or export to Anki.

<p align="center">
  <a href="assets/showcase/summarize-all.mp4"><img width="43%" src="assets/showcase/loop-parts.gif" alt="Reading an eight-page PDF in three parts"></a>
  <a href="assets/showcase/studio.mp4"><img width="43%" src="assets/showcase/loop-studio.gif" alt="Flipping a flashcard to check the answer"></a>
</p>

**Check a spreadsheet.** Ask “Plot shipments by quarter. When did the new model overtake the old one?” Click a cited cell to check the figure, or [compare a budget memo with the workbook](assets/showcase/hero.mp4).

<p align="center">
  <a href="assets/showcase/files-cells.mp4"><img width="43%" src="assets/showcase/loop-files.gif" alt="Previewing the value of cell F3 in a budget workbook"></a>
  <a href="assets/showcase/charts.mp4"><img width="43%" src="assets/showcase/loop-cards.gif" alt="Plotting quarterly shipments of two laptop models"></a>
</p>

**Catch up on a long article.** Press **Alt+S** for a summary. Check the **Read** line to see how much reached the model. For a specific question about a long document, try **Answer from all of it**.

**Track down a source.** Ask **Library** which saved reviews tested battery life with Wi-Fi on. Switch to **Research** to find newer tests and edit the searches before they run.

**Listen on the way home.** Make an [audio overview](guide/workflows.md#listen-to-an-overview) of a long report. Click a line in the transcript to replay that part.

<details>
<summary><strong>More demos</strong> · Library, web research, pros and cons, audio</summary>

<p align="center">
  <a href="assets/showcase/library.mp4"><img width="43%" src="assets/showcase/loop-library.gif" alt="Opening a battery test from the saved library"></a>
  <a href="assets/showcase/research.mp4"><img width="43%" src="assets/showcase/loop-research.gif" alt="Reviewing two web searches before sending them"></a>
</p>

Use `/proscons` to weigh up a purchase or **Audio overview** to hear two speakers discuss the sources.

<p align="center">
  <a href="assets/showcase/wide-pros-cons.png"><img width="49%" src="assets/showcase/wide-pros-cons.png" alt="A laptop's strengths and drawbacks side by side"></a>
  <a href="assets/showcase/wide-audio-overview.png"><img width="49%" src="assets/showcase/wide-audio-overview.png" alt="Audio overview with chapter controls and a cited transcript"></a>
</p>

</details>

[Zoom into a diagram](assets/showcase/zoom.mp4) · [Compare drafts](guide/using.md#compare-revisions) · [Ask about a video](guide/using.md#pdfs-video-and-recordings) · [More workflows](guide/workflows.md)

## Privacy

**Workspace → Local only** keeps model requests on your computer or network and blocks hosted fallbacks.

A hosted model receives your question and the source material sent with it. By default, hosted models can also search your saved library. To turn off automatic searches, open **Settings → Storage → Models can search my library** and select **Off**.

See [Privacy and storage](guide/privacy.md) for what search and audio services receive, where keys are stored and how to delete saved work.

## Bugs and development

When reporting a bug, include your browser version, model, server and steps to reproduce it. Please leave out API keys and private documents.

[Running the tests](guide/development.md#choose-a-test-suite)

## Licence

Knowledge Wizard is free to use, modify and share for [personal and other noncommercial purposes](LICENSE). For commercial use or resale, contact hauhaut901@gmail.com or **hauhau** on Discord.

[Bundled libraries and fonts](vendor/README.md) and the Lucide and Feather icons in `icons/ui/` retain their own licences. The [Wikipedia fixture](tests/fixtures/pages/wikipedia-markdown.html) is CC BY-SA 4.0. The Federal Reserve statements and JFK transcript used in the tests are in the US public domain.
