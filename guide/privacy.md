# Privacy

[Knowledge Wizard](../README.md) · [Workflows](workflows.md) · [Everyday use](using.md) · [Models](models.md) · [Privacy and storage](privacy.md) · [Troubleshooting](troubleshooting.md) · [Development](development.md)

Knowledge Wizard has no telemetry or account service. Your browser connects directly to the services you configure. If you use a hosted model, the provider receives your questions and the source material included with them.

Before opening a sensitive document, check **Workspace → Local only** and **Settings → Storage → Models can search my library**. They control different things.

## Local only

Turn on **Local only** to keep model requests for this workspace on your computer or network. The panel refuses hosted models, skips hosted fallbacks and blocks remote transcription, speech, search and embedding services.

The extension classifies a server by the address you enter.

| Address type | Treated as local |
| --- | --- |
| Hostnames | Single names such as `localhost`, plus names ending in `.local` or `.ts.net` |
| IPv4 | `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` and `100.64.0.0/10` |
| IPv6 | Loopback, unique local and link-local addresses |

This check covers the connection from the extension to the server. If you run a local proxy, check where it forwards requests. Opening a web address still contacts the site.

Saved copies of protected material keep their restriction in the library and other workspaces. Once you use that material to generate a result, the workspace stays local even if you remove the original. Notes, answers or audio scripts can still contain excerpts. Start a new workspace for unrelated questions.

## Library access

**All models** is the default, so a hosted model can search eligible saved material even when you haven't attached it to the current question. To restrict automatic searches, go to **Settings → Storage → Models can search my library** and select **Local models only** or **Off**.

If you explicitly choose **Library** mode, the panel can still find passages and attach them to your question with automatic searches switched off. Use **Local only** to keep those passages away from hosted models.

An answer lists the passages used. The default library budget is 160,000 characters per question. You can change it beside the access setting. **Research** has no library tools.

Word search runs in the browser. If you enable **Rank library results with embeddings**, the extension sends saved text to the embedding server you choose. That server must be local.

## Which services receive data

| When you use | What leaves the browser |
| --- | --- |
| Questions, summaries and Studio | The selected model receives your request and the sources or excerpts needed for it. Check [fallback settings](models.md#fallback-models) for other providers you allow. |
| Suggested follow-ups | An additional request goes to the same model. By default the panel requests suggestions only from local models. |
| Research | Approved queries go to the service under **Settings → Search**. The browser then requests the result pages it reads. |
| Digests | The browser checks the feeds, pages and searches you scheduled and sends new material to the digest's model. |
| Dictation and transcription | Recordings go to the transcription service under **Settings → Audio**. |
| Read aloud and audio overviews | The speech server receives the text. A remote browser voice also sends text to its provider. The status line names the active voice. |

## Cookies and web pages

**Add URL** can use your cookies to read a signed-in page. For services such as Google Docs, Drive, GitHub and Reddit, the extension can request an export or use the site's own interface. See [web addresses and links](using.md#web-addresses-and-links).

When the panel follows a PDF or recording from a tab, it checks the destination at each redirect and limits cookies to the original site. A PDF address embedded in a viewer URL must be a public web address. A page can't use that address to open a local file.

**Research and digests** fetch pages without your cookies. They skip pages that need an open tab, block redirects to local addresses and allow a minute per address. They don't transcribe recordings they encounter. The extension can't tell where a public hostname resolves. Keep private services behind a sign-in.

Page captures happen when you request them or enable capture refresh for each question. Digests are the only scheduled reader.

## Keys and sign-in

The extension keeps saved API keys and sign-in tokens in its own browser database. Pages and the scripts the extension runs on them can't open it. Saved credentials stay out of workspace files, Markdown, HTML and vault exports. Signing out deletes the subscription tokens.

Use a normal Firefox window for hosted connections. The extension can't access its key database in a private Firefox window.

## Saved work, storage and the vault

With **Save conversations locally** enabled, the browser keeps drafts, answers, extracted sources, attachments and captures in IndexedDB in your profile. **History** searches sources and answers. Reopening a workspace restores its selected model.

- **Library** filters saved items by kind, site and date. Add an item to a workspace or rebuild the index here.
- **Notes** lets you pin a passage or answer and write Markdown. Tick **Include notes in context** to send notes with questions.
- **Highlights** return when you revisit the address. Right-click a selection and choose **Highlight**, or use **Keep highlight** after **Open on page**.

### Share or import a workspace

**Export workspace** creates a `.kw.json` file. Treat it as a copy of the original material. It can contain the conversation, instructions, source text, screenshots, attached files and any reasoning you chose to save. It excludes connection settings and stored credentials. Review the content before sharing it.

When you import a workspace, the panel validates the file. Unread links and captures without images start unchecked. A PDF opens from the included copy. If the copy is missing, **PDF pages** tells you. The importer won't open a local file just because the workspace names it.

For a readable copy, choose Markdown, standalone HTML, rich text or **Print or save as PDF**. To keep Markdown notes in a folder such as an Obsidian vault, use **Settings → Vault**, then **Workspace → Save to vault**. Chrome writes one note per workspace with an `attachments` folder. Firefox downloads a Markdown file or a ZIP with attachments.

### Delete saved material

Turning off local history stops future saves. Existing conversations have no automatic expiry. Delete a workspace from **History**, or open **Settings → Storage** to review usage and remove old files, images, saved reasoning or workspaces in bulk.

The panel asks for confirmation and reports any workspaces it skipped because they changed. The extension requests `unlimitedStorage` for local history. Clearing extension storage or uninstalling the extension removes local history. Files you've exported remain wherever you saved them.

### Upgrading from 0.9.3

The extension keeps servers, model selection, profiles, settings and history where 0.9.3 can still read them after a rollback. The old API key stays there until you change or remove it. The library uses a separate database.
