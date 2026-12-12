"use strict";

// ---------- ChatGPT subscription (Codex) ----------
// Sign-in with the Codex CLI's public client and requests to the ChatGPT Codex backend, as the CLI does both. Off until the
// user allows it (oauth.js); a build without this file has no such route. Move to OpenAI's own "Sign in with ChatGPT" client id
// once Knowledge Wizard has one.
// JWT claims, read without checking the signature: the token endpoint handed the token over TLS
const jwtClaims = token => parseJson(atob(String(token).split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/") || "")) || {};
const codexAccount = token => jwtClaims(token)["https://api.openai.com/auth"]?.chatgpt_account_id;

OAUTH.codex = {
  name: "ChatGPT (Codex)", label: "ChatGPT", base: "https://chatgpt.com/backend-api/codex",
  // the Codex CLI's sign-in; the redirect is fixed to this loopback address
  authorize: "https://auth.openai.com/oauth/authorize", token: "https://auth.openai.com/oauth/token",
  client: "app_EMoamEEZ73f0CkXaXp7hrann", redirect: "http://localhost:1455/auth/callback",
  scope: "openid profile email offline_access api.connectors.read api.connectors.invoke",
  params: { id_token_add_organizations: "true", codex_cli_simplified_flow: "true", originator: "codex_cli_rs" },
  early: 60e3, // renew a minute before expiry
  // The account id is the JWT claim, from the id token else the access token, and the backend needs it. Expiry is the
  // access token's exp, else the id token's; a renewal without a new refresh token keeps the old one.
  pair: (j, old) => {
    const accountId = codexAccount(j.id_token) || codexAccount(j.access_token) || old?.accountId, exp = jwtClaims(j.access_token).exp || jwtClaims(j.id_token).exp;
    if (!j.access_token || !accountId) throw new Error("ChatGPT sign-in returned no account id, which the Codex backend needs. Sign in again.");
    return { access: j.access_token, refresh: j.refresh_token || old?.refresh, expires: exp ? exp * 1000 : null, accountId };
  },
  risk: "This uses the sign-in of OpenAI's Codex command-line app, because OpenAI has not issued one to Knowledge Wizard. OpenAI can change or block it at any time. Answers count against your ChatGPT plan's Codex limits, and your page content goes to OpenAI.",
};

// The plan's models come from the backend itself, as the Codex CLI reads them (openai/codex codex-rs/codex-api/src/endpoint/models.rs):
// GET /models, in the backend's order of preference. context_window is the window the plan serves, which max_context_window is not;
// the reasoning levels arrive lightest first with the level the backend applies by default, a model with visibility other than "list"
// stays out of the pickers, and upgrade names a retiring model's date and successor. No output cap is listed. The backend answers
// with the models whose minimal_client_version is at most the client_version sent, a Codex CLI version (2026-12-03: twelve models
// for 0.173.0, one for 0.100.0); Knowledge Wizard is no CLI build and asks for all the plan offers, with a version no CLI release
// has reached.
MODEL_LISTS.codex = async conn => {
  const r = await oauthFetch(conn, conn.base + "/models?client_version=99.0.0", { signal: AbortSignal.timeout(20000) }, pair => ({ "chatgpt-account-id": pair.accountId, originator: "knowledge-wizard" })).catch(() => null);
  const models = r?.ok ? parseJson(await r.text())?.models : null;
  return Array.isArray(models) ? models.sort((a, b) => a.priority - b.priority).map(m => {
    const efforts = (m.supported_reasoning_levels || []).map(level => level.effort).reverse();
    return { id: m.slug, name: m.display_name, about: m.description, ctx: m.context_window || null, vision: !!m.input_modalities?.includes("image"),
      reasoning: efforts.length ? { mandatory: !efforts.includes("none"), enabled: true, efforts, def: m.default_reasoning_level || null } : null,
      ...(m.visibility !== "list" && { unlisted: true }), ...(m.upgrade && { expires: m.upgrade.retirement_at, successor: m.upgrade.model }) };
  }) : null;
};
HEADROOM.ultra ??= HEADROOM.max; // the deepest effort here reserves at least what max does
IMAGE_LIMITS.codex = { maxImages: 1500 }; // OpenAI images and vision guide: up to 1,500 images per request

// Default sends the level the backend names as the model's default; Off, for a model that lists "none", is effort none. summary
// "auto" asks for reasoning summary deltas
THINKING_WIRE.codex = (level, entry) => ({ reasoning: { effort: level === "off" ? "none" : level || entry?.reasoning?.def, summary: "auto" } });

// The backend keeps a parameter whitelist: store:false with the encrypted reasoning included, the system prompt as
// instructions, no max_output_tokens (a 400), no temperature or top_p. Without an output cap, the answer budget is asked
// for in the instructions at about ¾ of a word per token (OpenAI's rule of thumb). Images go at the size the Anthropic route
// sends (ANTHROPIC_IMAGES: 1568 px on the long edge, 3.75 MB).
ADAPTERS.codex = (target, req, signal, opts, extra) => {
  const t = { connectionId: target.conn.id, model: target.model }, level = resolveLevel(t, opts); // Off on a model that cannot stop is its lightest level
  const headroom = reasoningHeadroom(t, opts), answer = req.max_tokens > headroom ? req.max_tokens - headroom : req.max_tokens;
  return openaiResponses(target, req, signal, opts, extra, {
    images: ANTHROPIC_IMAGES,
    shape: body => Object.assign(body, {
      include: ["reasoning.encrypted_content"], ...THINKING_WIRE.codex(level, catalogEntry(t)),
      instructions: [body.instructions, answer && `Keep the answer under about ${Math.round(answer * 0.75).toLocaleString("en")} words.`].filter(Boolean).join("\n\n"),
    }),
    // session_id keys the backend's prompt cache to the conversation
    post: (body, signal) => oauthFetch(target.conn, target.conn.base + "/responses", { method: "POST", signal, body: JSON.stringify(body, wellFormed) },
      pair => ({ "Content-Type": "application/json", "chatgpt-account-id": pair.accountId, originator: "knowledge-wizard", session_id: workspace.id || crypto.randomUUID() })),
  });
};
