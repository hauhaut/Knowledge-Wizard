# Workflows

[Knowledge Wizard](../README.md) · [Workflows](workflows.md) · [Everyday use](using.md) · [Models](models.md) · [Privacy and storage](privacy.md) · [Troubleshooting](troubleshooting.md) · [Development](development.md)

The [clips](../assets/showcase/README.md) show the extension with sample documents and scripted answers. Click an animation to open the video.

## Compare two sources and check the citations

Open a laptop's spec sheet and a review in separate tabs. Choose **Sources → Open tabs**, tick both and click **Add selected**. Ask how the battery tests differ. You can ask immediately, without summarizing either page first.

[![Checking the battery claims in two tabs against the original review](../assets/showcase/compare-sources.gif)](../assets/showcase/compare-sources.mp4)

In the clip, the answer quotes the reviewer as saying charging takes “under an hour”. The reviewer wrote “52 minutes”. The meaning is close, but those aren't the reviewer's words. That's why the citation shows **≈**.

Hover over a citation or focus it with the keyboard to preview the passage. Click to see it in context. **Open on page** highlights the text in its original tab. **Open PDF page** uses the built-in reader. For a side-by-side view, choose **Workspace → Open in tab** or **Open in window**.

### Read the marks

| Mark | Direct quote | Other statement |
| --- | --- | --- |
| ✓ | The wording matches. | The sources contain enough of the same words and the stated figures. |
| ≈ | A related passage uses different wording. | A figure is missing from the cited text. |
| ✗ | The checker couldn't find the quote. | Too few words match, or the model never received the cited material. |

A dotted underline marks a number that appears in none of the sources. It may be a calculation. Check the inputs before using it.

For long passages the checker locates the first 300 characters and compares the remaining words with the text that follows. A match at the start can still get **≈**. A check mark alone can't tell you whether the conclusion follows.

### Follow a reference

`S1` means the first source. The rest of the reference narrows down where to look.

| Example | What opens |
| --- | --- |
| `[S1 Summary!F3]` | The row containing F3. Hover first to preview its value, such as `F3 = 19.2M`. |
| `[S1 Sheet!B4:D9]`, `[S1 Sheet!D:E]` | A range or whole columns. For omitted rows the checker can use sheet statistics. |
| `[S1 p1, p4]`, `[S1 pp. 3-5]` | The matching PDF page, or the first page listed if no passage matches. |
| `[S2 s2, s5]`, `[S3 ch2–ch3]` | A slide or book chapter. Slide checks include speaker notes. |
| `[S1 1:10]`, `[S1 3:30-5:15]` | The video at that time or the transcript for an attached recording. With one recording, `[1:10]` also works. |

The checker treats multiple cited sections as one text. A timestamp selects the transcript paragraph at that time, including a chapter heading if one starts there. A range includes all overlapping paragraphs. References beyond the end of a source stay plain text.

Only material the model received counts. For example, an individual cell omitted from a large workbook gets **✗** even if it exists in the file. The same applies to pages outside the request. Passages the model [reads later](models.md#let-the-model-read-more) count too, as do sections read with **Answer from all of it** or **Summarize all of it**.

## Explain visually

Choose **Explain visually** to let the model pick a format. If you already know what you want, ask for it directly. The example below uses `/proscons`.

[![Pros and cons of the laptop and who it suits](../assets/showcase/wide-pros-cons.png)](../assets/showcase/wide-pros-cons.png)

Cards appear one block at a time as the answer comes in. The 47 block types include charts, timelines, flow diagrams, comparison tables, checklists and quizzes. Cards calculate shares, percentage changes and funnel conversions from the model's figures. The model labels changes as helpful or harmful, so falling error counts can appear in green.

| To inspect | Try this |
| --- | --- |
| A line or scatter chart | Point, tap or use the arrow keys to read a value. Toggle series in the legend. **Values** shows all the numbers. |
| A tree | Expand a branch and select **Ask about**. Edit the question before sending it. |
| A matrix or checklist | Sort by column or tick off completed steps. |
| A quiz | Answer one question at a time. Each explanation includes its citation. |
| A Mermaid diagram | Open it, then pinch, double-click, use Ctrl+wheel or press + or −. Drag to pan. **Fit** or 0 restores the full diagram. |

Cards use plain text and a bundled set of Lucide icons. An unfamiliar icon name gets the closest available match. Citations work the same way as they do in prose.

In a wide workspace, charts, cards, tables, code and display formulas can use up to 1,200 pixels at the default font size. Paragraphs keep their own line width. Choose **Settings → Appearance → Line width → Full width** to use all available space.

### Export an answer

- Download diagrams as SVG or PNG. Sort and copy tables, download CSV or chart numeric columns. CSV cells that look like spreadsheet formulas start with an apostrophe.
- Markdown copies and vault notes turn cards into tables and lists. HTML and print show all series and expanded branches, with quiz answers folded away. They discard temporary choices like sorting and ticked boxes.
- Exports omit stripped HTML, replace images with their descriptions and addresses, and write non-web links as text. The exporter closes unfinished code blocks. If Markdown readers would interpret the content differently, it uses the panel's rendered HTML for that content.

## Ask your library

[![Searching saved documents and opening a cited passage](../assets/showcase/library.gif)](../assets/showcase/library.mp4)

Try asking “Which review tested the battery with Wi-Fi on?” The library indexes sources, summaries, answers, notes and highlights in passages of up to 1,500 characters.

**Ask** lets the model decide when to search. It needs [tool support](models.md#local-servers). **Library** searches first on every question and can supply the best passages even to a model without tools.

Check the log below the answer for searches, passages read and character counts. Click a reference to inspect the passage.

Under **Settings → Storage**, you can limit automatic searches to local models or turn them off. The default library text limit is 160,000 characters per question. See [library access](privacy.md#library-access) for what happens when you choose **Library** yourself.

## Research with approved searches

[![Reviewing two proposed searches before running them](../assets/showcase/research.gif)](../assets/showcase/research.mp4)

1. Select DuckDuckGo, the Brave Search API or your own SearXNG server under **Settings → Search**.
2. Switch to **Research** below the text box and ask your question. The model sees the question and suggests up to four searches.
3. Edit or remove suggestions. Only when you click **Search** do the queries go to the search service.
4. Review the sources. The panel reads up to eight result pages initially. You can approve or skip a second round. The overall limit is 12 pages, with at most two per site.

Research reads pages without your cookies, skips redirects to local addresses and ignores links within results. The answer cites the pages it read. You can check quotations just as you would with a tab you added yourself.

## Studio and the audio overview

Open **Studio** with the sources you want to study. Results stay in the workspace. Use **Save to notes** for a separate copy.

[![Expanding a mind map and practising flashcards in Studio](../assets/showcase/studio.gif)](../assets/showcase/studio.mp4)

| Choose | What you can do |
| --- | --- |
| Flashcards | Practise one card at a time or export to Anki or CSV. |
| Quiz | Check your score and read explanations with citations. |
| Mind map | Expand the outline, ask about a branch or open the diagram. |
| Timeline | Review events by date. |
| Slide outline | Download the outline as Markdown. |
| Table | Name the columns and download the result as CSV or JSON. |

### When only part of a source fits

Look under the title for a line like `[S1] Read: pages 1–40 of 412; page 40 in part`. Studio used the beginning of that document. Choose **Make from all of it** to process every section. Check the number of requests and billing information on the button first.

Studio divides the work by text length. If you ask for 30 flashcards, a section containing a third of the text gets ten cards. A short appendix might get only one, even if it contains several important dates. For a detailed review of that appendix, use it as a separate source.

Studio combines the cards, quiz questions, rows or events, removes duplicates and sorts timelines by date. Mind maps and slide outlines need an extra request to combine the sections.

**Stop** keeps the previous result. A failed section or final request gets one retry. A successful run replaces the original result and updates the **Read** line. **Local only** applies throughout.

The coverage note travels with saved notes, Markdown slide outlines, workspace exports and Anki files. Anki ignores it as a comment. CSV downloads contain just the cards or rows.

### Listen to an overview

[![A two-voice overview with chapters and a clickable transcript](../assets/showcase/wide-audio-overview.png)](../assets/showcase/wide-audio-overview.png)

**Audio overview** creates a conversation between two speakers with citations. Short, Medium and Detailed give you 8, 16 and 28 turns respectively. Click any turn in the transcript to start there.

Use browser voices or a speech server such as Kokoro or speaches. You can save the script with the workspace and download the transcript. Downloading the audio requires a speech server.

## Keep sensitive material on your network

![Local only in the Workspace menu](../assets/showcase/thumb-local.png)

Turn on **Workspace → Local only** before asking about private material. The panel blocks hosted models, skips hosted fallbacks and checks speech, transcription, search and embedding services too.

Once a workspace uses protected material to produce an answer or saved result, removing the source won't clear that restriction. Start a new workspace for unrelated work. See [Privacy](privacy.md#local-only) for the address rules and what happens to saved copies.
