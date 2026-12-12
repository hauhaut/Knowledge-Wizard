# Troubleshooting

[Knowledge Wizard](../README.md) · [Workflows](workflows.md) · [Everyday use](using.md) · [Models](models.md) · [Privacy and storage](privacy.md) · [Troubleshooting](troubleshooting.md) · [Development](development.md)

## Connections and access

| Symptom | Try this |
| --- | --- |
| **Find models** returns nothing | Check the host and port in **Settings → Connections**. For a server on another computer, confirm it listens on an address your browser can reach. See [local servers](models.md#local-servers). |
| Firefox can't reach the server | In `about:addons`, open **Knowledge Wizard → Permissions** and enable **Access your data for all websites**. |
| Firefox says keys “cannot be reached here” | Open a normal window. Private windows can't access the extension's key database. |
| A sign-in tab stays open | Copy its address into the box under the sign-in option and choose **Finish sign-in**. Keep the address private. |
| A model is “blocked by your privacy setting” | Choose another model. OpenRouter has no route for this one under your current data collection or retention settings. |

## Incomplete answers and slow replies

| Symptom | Try this |
| --- | --- |
| The summary stops after a few pages | Look for **Read** under the summary. Choose **Summarize all of it** to [read the document in sections](using.md#reading-the-whole-source). |
| “This source is too long to read in parts” | The document needs more than 12 parts. Choose a model with a larger context window. If the panel names a separate extraction limit, raise that limit. |
| A context limit error persists after a retry | Set **Settings → Models → Model context capacity** to the server's actual window, or reduce **Settings → Advanced → Content character limit**. |
| A section “produced only hidden reasoning” | The model used up the available tokens before answering. The panel retries once and keeps the previous summary if that fails. Lower **Think** and try again. |
| The answer hit `max_tokens` despite extra thinking headroom | Lower the reasoning level or increase its [headroom](models.md#reasoning) in **Settings → Models**. |
| The answer takes a long time to start | After it finishes, open **Sources → Context & usage**. Compare preparation, first token and first answer to see [where the time went](models.md#where-the-time-went). If reasoning accounts for the delay, try **Think → Low**. |

## Pages and files

| Symptom | Try this |
| --- | --- |
| No readable text | Select the passage on the page, right-click and choose **Summarize selection**. For a canvas or scanned document, [send an image](using.md#images-charts-and-changing-pages). |
| The model missed a chart | Choose **Visible page + text** with a vision model. For a PDF, use **Sources → PDF pages**. |
| The model rejects an image | Run **Settings → Models → Check image reading**. If one image works, check how many images the server accepts per request. |
| A local PDF won't open | Enable file URL access in the browser's extension permissions. |
| Another PDF viewer blocks access | Open the direct PDF URL or attach the file. The panel can't read another extension's page or open local and private network files through a viewer URL. |

## Library, web searches and digests

| Symptom | Try this |
| --- | --- |
| The model never searches saved work | Check **Settings → Storage → Models can search my library**. For automatic searches in **Ask**, the server must accept [tool calls](models.md#tools-and-images). Try **Library** mode to search first. |
| DuckDuckGo asks for a human check | Under **Settings → Search**, select SearXNG or the Brave Search API and click **Test**. |
| Research skipped a result | Add the link yourself with **Add URL** if the page needs a signed-in tab. Check the [cookie rules](privacy.md#cookies-and-web-pages) first. |
| A digest didn't run | Keep the browser open. Click **Run now** under **Settings → Digests** and check for errors below the digest. |

## Audio and video

| Symptom | Try this |
| --- | --- |
| “Transcription is not set up” | Set an endpoint and model under **Settings → Audio**. Chrome opens a tab for microphone permission the first time you dictate. |
| YouTube captions are missing | Toggle CC briefly and retry. In Chrome you can also [transcribe tab audio](using.md#pdfs-video-and-recordings). |
