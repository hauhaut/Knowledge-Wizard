# Connect your model

[Knowledge Wizard](../README.md) · [Workflows](workflows.md) · [Everyday use](using.md) · [Models](models.md) · [Privacy and storage](privacy.md) · [Troubleshooting](troubleshooting.md) · [Development](development.md)

Knowledge Wizard connects to a server you run or a hosted provider. You'll need a model available on that server or a provider account with access to one.

## Local servers

On a fresh install the panel checks `localhost` each time you open it. Click **Use it** or **Choose a model** to save a connection.

For another computer or a custom port, open **Settings → Connections → Local servers**. Enter a host such as `server.local` or `localhost:8080`. Separate multiple hosts with commas. Enter a key if your server requires one, then choose **Find models** and select a model.

Without a port, the panel tries 8000, 30000, 1234, 11434, 8080 and 5000. **Check connection** confirms the selected model is still available.

### Connect over a network

If the browser and server run on the same machine, you can keep using `localhost`. The examples below are for access from another machine. The `0.0.0.0` commands listen on every IPv4 interface. Restrict access to the clients you trust.

| Server | Network setup | What the panel reads |
| --- | --- | --- |
| vLLM | `vllm serve <model> --host 0.0.0.0 --port 8000` | Context window and reasoning levels |
| SGLang | `python -m sglang.launch_server --model-path <model> --host 0.0.0.0 --port 30000` | Model list |
| LM Studio | Developer → Server → **Serve on Local Network** | Loaded models, context window, image support and reasoning options |
| Ollama | `OLLAMA_HOST=0.0.0.0 ollama serve` | Context window, image support and thinking options |
| llama.cpp | `llama-server -m model.gguf --host 0.0.0.0 --port 8080` | Context window, image support and reasoning levels |

LM Studio lists downloaded models too. Loaded models come first. If vLLM or SGLang exposes `/metrics`, you can see queue and cache usage below the text box while you wait.

### Tools and images

For the model to search your library on its own, the server must accept tool calls. On vLLM, enable `--enable-auto-tool-choice` and choose a `--tool-call-parser` for your model. On llama.cpp, enable `--jinja`. If the server refuses tools, the model can still answer without them.

Under **Settings → Models → Check image reading**, the panel sends a small image containing a random code. Reading that code confirms the model can handle one image. The server may still limit how many images you can attach.

## Hosted providers

Open **Settings → Connections → Add a hosted connection**. Choose a provider, enter your API key and click **Add connection**. Select a model under **Your connections**. Check the footer of an answer to see which connection handled it.

The picker uses the provider's list for your key or plan. The panel refreshes lists older than six hours when you open it. Use **Refresh models** to check sooner. If a saved model disappears, the panel offers a replacement.

### OpenRouter

Filter by **Free**, **Vision** or **Reasoning**. If a free model is busy, another free model may answer. The footer names the one that did.

Every request sets `provider.data_collection` to `"deny"`. **Zero data retention only** also sets `provider.zdr` to `true`, which narrows the available routes. The panel marks unavailable models **blocked by your privacy setting** and skips them during free-model rotation. The connection card also counts models hidden by your account settings.

![OpenRouter privacy settings and the Z.AI model list](../assets/showcase/connections-cards.png)

### API keys

- **Z.AI Coding Plan** uses your plan key and lists the newest models first. Click **Check quota** for usage. Choose **Z.AI API** for pay-as-you-go access.
- **Anthropic** uses an API key for Claude. Version 1.2 removed Claude subscription sign-in. Opening the panel removes old 1.1 connections of that type and their tokens.
- **OpenAI, Gemini, DeepSeek, Groq, Mistral, xAI, Together, Fireworks and Cerebras** have presets. Choose **Other OpenAI-compatible** to supply a custom base URL.

### ChatGPT sign-in

**Sign in with a subscription** is off by default. Read the notice before enabling it. This option uses OpenAI's command-line client sign-in flow without a dedicated Knowledge Wizard client registration. OpenAI may change or block access. Requests count against your plan's command-line usage limits.

The extension signs in separately and doesn't read credentials from other apps. The picker follows the model list, order, reasoning levels and defaults returned for your plan. It omits hidden models.

The original integration checks covered a model list and one response on a live plan. The browser sign-in test uses a local substitute for the sign-in page.

## Fallback models

Under **Settings → Models → Fallback models**, add alternatives in the order you want them tried. The panel can switch on network failures and HTTP 408, 429 or 5xx responses. Other request errors stay with the selected model.

When a rate limit specifies a wait of up to two minutes, the panel shows a countdown and retries once. After a fallback the answer identifies the failed model and the reason for switching.

**Allow fallback to a different hosted connection** is off by default. Enabling it can send your question and sources to another provider. A [Local only workspace](privacy.md#local-only) skips hosted models.

## Model settings, context limits and response timing

The panel remembers settings for each combination of server and model. Open **Settings → Models** to change the context window, reasoning levels or stall timeout. **Advanced** covers concurrency, text limits, PDF pages and temperature.

### How much text fits

The panel uses the context window reported by the server. If the server gives no size, the default is 262,144 tokens. Enter a value under **Model context capacity** to override it, or clear the field to use the server value again. This changes how the panel prepares requests. The server's memory allocation stays the same.

| Limit | Default |
| --- | --- |
| Text per source for summaries | 1,000,000 characters |
| Text shared across sources for a question | 1,000,000 characters |
| PDF pages | 0, meaning all pages within the text limit |
| Estimated characters per token | 3 initially, then adjusted using the server's `prompt_tokens` counts |

The panel reserves room for the answer, reasoning, 2,000 spare tokens and 2,000 tokens per image. The system message and conversation also take space. Studio and audio scripts use their own output and reasoning budgets. Check the **Read** line and attachment rows for anything omitted.

### Let the model read more

Questions about [long sources](using.md#long-sources) already include relevant excerpts when the panel finds them. If you need the model to look beyond those excerpts, enable **Settings → Advanced → Let the model read more of a source that was cut to fit**. It's off by default.

In **Ask** and **Library**, a model with tool support can request a specific chapter, page range, slide, sheet or topic. Later PDF pages come from the saved copy. **Research** doesn't use this feature.

The panel reserves up to 24,000 characters for extra reads, capped at half the available space. This leaves less room for the initial text. Each read returns up to 5,000 characters, with a limit of 16,000 per source per question. Reads share the library budget and ten-call limit. The answer lists what the model read and checks citations against it.

### Reasoning

Use **Think** to choose a level for the selected model. If the first words take too long to appear, try **Low**. For servers that don't report their options, **Settings → Models** offers GLM, Qwen and gpt-oss presets.

For vLLM and llama.cpp, the panel compares the chat template output at each level to identify distinct choices. Ollama, LM Studio and OpenRouter supply model information directly. The LM Studio reasoning path uses `/v1/responses` and has mock-server test coverage.

Reasoning headroom adds tokens to the answer limit. Adjust it per level if the model runs out of tokens while thinking.

| Level | Extra tokens |
| --- | ---: |
| Off | 0 |
| Minimal or Low | 8,000 |
| Medium, High or unknown | 32,000 |
| Extra high or Max | 96,000 |

Click **Thinking** to inspect the reasoning during a reply. A `~` beside the count means it's an estimate. Under **Settings → Output**, you can show reasoning as it arrives or save it in history. Both options are off by default. Saving reasoning also includes it in workspace exports.

### Where the time went

Under **Sources → Context & usage**, check the last completed request.

| Measurement | Includes |
| --- | --- |
| Preparation | Extracting sources, capturing pages and preparing the request locally |
| First token | Time from sending the request to the first reasoning or answer text, including transfer, queueing and prompt processing |
| First answer | Time from sending the request to the first visible answer text |
| Total | Preparation and the entire response |

The stall timer starts when data arrives. After 120 seconds of silence by default, the panel keeps the partial answer. Click **Continue** to resume. Long waits before the first data arrives don't count toward that timeout.

The panel keeps unchanged source text near the start of follow-up requests so servers with [prefix caching](https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/) can reuse it.

### Protocols

Local and OpenAI-compatible connections use `GET /v1/models` and streaming `POST /v1/chat/completions`. Anthropic Messages and OpenAI Responses have separate adapters. The client handles `reasoning_content`, `reasoning` and `reasoning_details` and requests streamed usage when supported. Protocol tests replay recorded stream formats.

Server references include [vLLM](https://docs.vllm.ai/en/latest/serving/online_serving/), [SGLang](https://docs.sglang.io/docs/basic_usage/openai_api_completions), [Ollama](https://docs.ollama.com/api/openai-compatibility), [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) and [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md). For Ollama, set the server-side window with `num_ctx`.
