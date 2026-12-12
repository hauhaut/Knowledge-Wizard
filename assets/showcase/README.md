# Showcase media

Captured from the Knowledge Wizard 1.1 side panel and expanded workspace in Chromium; the pros and cons picture is from 1.2, the compare clip from 1.3, the clips of a workbook, of charts, of a long PDF and of zoom, with the loops, from 1.4.1, and the hero from 1.4.2. The pictures show the extension's actual interface, loaded with simulated browser APIs. The Cedar 14 pages, the planning draft, the budget memo, the battery report, the saved library, the searches and every answer are made up, and the model is a script that returns them, so response times and wording say nothing about a real model. The workbook is the spreadsheet tests' "Department budget 2026", built by `tests/fixtures/office/make-sheets.cjs` and read by the panel's own reader. No personal browser data or private documents appear.

The clips add a caption bar and a pointer, drawn into the page because a recording has neither. Each is an MP4 and a GIF made from it; the README shows the GIF and links the MP4. The loops are GIFs alone, with the pointer and no caption.

| File | Shows |
| --- | --- |
| `hero.gif`, `.mp4` | The side panel at 1240×900, dark, in one take for the top of the README: a workbook and a memo as the workspace's two sources, the workbook's card with what was sent, a question across both, the answer streaming in as a card of the budget's parts with two statements under it, every citation checked, a cited cell previewed with its value, a quote the memo words otherwise previewed with the related passage, and the memo opened at that passage. |
| `visual-answer.gif`, `.mp4` | The side panel at 1240×900, dark: **Explain visually** on two sources, the answer streaming in as a Mermaid diagram and two cards, then the drawings at full width beside text at its line length. |
| `compare-sources.gif`, `.mp4` | The workspace in a tab at 1280×800: two tabs added as sources, a question across both, every citation checked (a quote that matches only a related passage among them), and the passage behind a citation. |
| `files-cells.gif`, `.mp4` | The workspace in a tab at 1280×800: a workbook of 200,000 rows added as a file, a question, an answer with a card of bars and statements that cite cells, every citation checked (one of a row the model was not sent among them), the source's card with what was sent, a cited cell previewed with its value, and the sheet opened at that cell's row. |
| `charts.gif`, `.mp4` | The side panel at 1240×900, dark: an answer streaming a line chart, a matrix and a tree, the chart's values read out under the pointer, a series hidden from the legend and shown again, the matrix sorted by a column, and a branch of the tree opened and asked about. |
| `summarize-all.gif`, `.mp4` | The side panel at 380×800: the summary of a PDF cut inside its fourth page of eight with the line that says so, **Summarize all of it** with its count of requests, the three parts counted as they are read, and the summary of all eight pages with the passage behind one of its citations. |
| `zoom.gif`, `.mp4` | The side panel at 860×624: a flowchart opened with **View larger**, zoomed where the pointer is with Ctrl and the wheel, dragged, and fitted again. The README shows it at half its size, so its caption and pointer are half as large again. |
| `library.gif`, `.mp4` | The side panel at 380×800: a question about saved material, the model searching the library and reading two passages, the log under the answer, and a reference opening its passage. |
| `research.gif`, `.mp4` | The side panel at 380×800, dark: Research mode's searches waiting for approval, the step log and a cited answer. |
| `studio.gif`, `.mp4` | The side panel at 1240×900, dark: a mind map in Studio, then flashcards practiced a card at a time. |
| `loop-cards.gif`, `loop-citations.gif`, `loop-files.gif`, `loop-parts.gif`, `loop-library.gif`, `loop-research.gif`, `loop-studio.gif`, `loop-local.gif` | 380×448 of a 380 px side panel, five to eight seconds each: a card of figures and a line chart drawn while the answer streams; citations getting their marks, and the passage behind one that matches partly; a workbook's card, and a cited cell previewed with its value; a PDF read in three parts, then the line that says all of it was read; the library log, and a reference opening its passage; searches waiting for **Search**, then the log of what was searched and read; a flashcard turned over and marked; **Local only** ticked in the Workspace menu, then a hosted model refused. Each ends on its first frame. |
| `wide-pros-cons.png` | The side panel at 1240×900, dark: the Pros and cons prompt's card. |
| `wide-audio-overview.png` | The side panel at 1240×900, dark: an audio overview's chapters and transcript. |
| `thumb-local.png` | 380×440 of a 380 px side panel, at two device pixels per pixel: the Workspace menu with the Local only switch, shown in the guide. The README's list of what the panel does shows the loops. |
| `connections-cards.png` | The workspace in a tab at 1280×800: Settings → Connections with the OpenRouter and Z.AI cards. |

## Regenerate

```sh
FFMPEG=/path/to/ffmpeg node tests/showcase/make-media.cjs
```

`tests/showcase/make-media.cjs` makes the pictures and loads `clips.cjs`, `clips-tour.cjs` and `loops.cjs` for the clips and the loops; all open the real panel through `panel.cjs` and the browser test setup in `tests/browser`, with the pages and answers in `demo.cjs`, and write here. Run `node --test-name-pattern=library tests/showcase/make-media.cjs` to make the pieces whose test names match (`--test-name-pattern="^loop: "` for the loops), or set `SHOWCASE_OUT` to write somewhere else first.

The clips need an ffmpeg with libx264 and the gif encoder; the one Playwright ships encodes VP8 only. imageio-ffmpeg ships one: `uv run --no-project --with imageio-ffmpeg python -c "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"` prints its path. Playwright records a page at one device pixel per pixel, so the clips are at the panel's own size. A GIF's palette is chosen by counting pixels, which leaves no room for the small green, red and amber marks of quote checks and card states, nor for the last colours of a thin bar of five parts, so the theme's tones and its fourth and fifth chart colours are written into it. Each GIF is made smaller until it is under about 3 MB.

The pointer is moved in small steps over about 0.4 s, as a hand moves it. The caption bar and the pointer are drawn in a popover of the page, shown again whenever the panel opens a menu, a citation's preview or a dialog, which would otherwise cover them. The list of a select opens in a window of its own that a recording does not hold, so where a clip chooses from one (the order of a matrix in `charts`), the click is drawn and the choice made.

A loop is recorded in a panel taller than itself and cut to 448 px from a place its script names, so that an answer can grow without scrolling under the cut. Its last 0.4 s dissolve into its first frame, held for 0.2 s more, so that it starts again without a jump. A loop stays under about 1.2 MB at its full 380 px, with fewer colours if it must.

A caption is set a tenth of a second after what was done before it. Chrome's screencast sends a frame and no other until that one is acknowledged, and what was painted meanwhile comes with the next change: a caption set right behind a scroll showed only once the pointer moved, and a clip that opened on it had none in its first frames.

The hero's two sources are read before the take starts, as a first question reads them: a file or a tab just added says “Queued” on its card, and what was read and sent once it is read. The memo's tab is the one in front, so the panel does not offer to summarize another page.

`summarize-all` and `loop-parts` leave out the panel's “Jump to latest” button, as the stills do: it is offered while the parts are read to a reader who is not at the pane's end, and would stand over the lines they show.

Regenerate after any change to the panel's looks, and look at the pictures and at frames of each clip and loop before replacing these.
