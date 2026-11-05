# @faigle/node-red-contrib-ollama

Node-RED node for sending prompts to a local Ollama instance.

This package provides an **ollama** node that sends input data from a Node-RED message to an Ollama model and writes the generated response back to a configurable message property.

This package was generated from [node-red-contrib-template](https://github.com/Faigle-AG/node-red-contrib-_template_).

## Features

- Connects to a local or remote Ollama API endpoint
- Supports configurable Ollama models
- Reads input from a configurable `msg`, `flow`, `global`, string, JSONata, or environment property
- Optional typed **Instructions** (a prompt prefix, not a separate system role)
- Writes the model response to a configurable `msg`, `flow`, or `global` output property
- Uses Ollama's `/api/generate` endpoint with non-streaming responses
- Aborts tracked requests when the node closes
- Request deadline, response size limit and optional allowed-hosts list
- Shows Node-RED status while requesting, on success, and on error

## Requirements

- Node-RED
- A running Ollama instance
- The selected model must already be available in Ollama

Example Ollama setup:

```bash
ollama serve
ollama pull llama3
```

Default Ollama API URL:

```text
http://localhost:11434
```

## Node

### ollama

Sends a prompt to an Ollama model and returns the generated response.

The node has one input and one output.

## Properties

### Name

Optional node label shown in the Node-RED editor.

### Host

The Ollama API base URL.

Default:

```text
http://localhost:11434
```

Example:

```text
http://localhost:11434
```

The resolved Host must be an `http:` or `https:` URL without embedded credentials, query string or fragment; otherwise the node fails with `INVALID_HOST` before any request. A path prefix for a reverse proxy is kept (`https://gateway.example/ollama` posts to `https://gateway.example/ollama/api/generate`), and dot segments are resolved before `/api/generate` is appended. Redirects are never followed.

> **Warning:** Host is a typed value. With a `msg`, `flow`, `global` or `jsonata` Host, the message data chooses the server that receives the prompt. Prefer a literal or `env` Host, or restrict it with **Allowed hosts**.

### Allowed hosts

Optional comma- or space-separated list of `host` or `host:port` entries, for example `localhost:11434, ollama.internal`. When set, a resolved Host whose host name (and port, if the entry names one) matches no entry fails with `HOST_NOT_ALLOWED` before any request. Empty (the default) allows any host. The list is editor configuration; messages cannot change it.

### Model

The Ollama model name to use.

Default:

```text
llama3
```

Examples:

```text
llama3
mistral
gemma
codellama
```

The model must be installed in Ollama before the node can use it.

### Source

The input property containing the data to send to Ollama.

Default:

```text
msg.payload
```

Supported typed input sources:

- `msg`
- `flow`
- `global`
- `str`
- `jsonata`
- `env`

### Instructions

Optional typed instruction text prepended to the input data. This is an ordinary prompt prefix, not Ollama's separate `system` field or a Chat Completions system message.

The final prompt is built as:

```text
<Instructions>

<Source>
```

If no system prompt is configured, only the input data is sent.

### Target

The `msg`, `flow`, or `global` property where the response is written. Only these writable types are supported; the node still forwards the incoming message when the result is stored in context.

Default:

```text
msg.payload
```

### Timeout (s)

Deadline in seconds for the whole request, from sending it until the answer has been read completely. Default `300`; blank uses the default; `0` disables the deadline. A request that exceeds it is aborted and fails with `TIMEOUT`. Fractions such as `0.5` are allowed; the maximum is `2147483` (about 24.8 days).

### Max response (MiB)

Largest accepted response body in MiB (`maxResponseSize`). Default `16`; blank uses the default; `0` disables the limit. A larger declared `Content-Length` fails before the body is read, and the body is counted while it streams, so a missing or false length cannot bypass the limit. Exceeding it fails with `RESPONSE_TOO_LARGE`.

Messages cannot change Allowed hosts, Timeout or Max response.

## Typed Fields and Compatibility

All configured type tags are checked before evaluation or a request. Host, Model and Instructions resolve per message, just like Source.

| Field                           | Offered types                                    | New-node value / type            |
| ------------------------------- | ------------------------------------------------ | -------------------------------- |
| `host`                          | `msg`, `flow`, `global`, `str`, `jsonata`, `env` | `http://localhost:11434` / `str` |
| `model`                         | `msg`, `flow`, `global`, `str`, `jsonata`, `env` | `llama3` / `str`                 |
| `promptTemplate` (Instructions) | `msg`, `flow`, `global`, `str`, `jsonata`, `env` | empty / `str`                    |
| `inputProperty` (Source)        | `msg`, `flow`, `global`, `str`, `jsonata`, `env` | `payload` / `msg`                |
| `outputProperty` (Target)       | `msg`, `flow`, `global`                          | `payload` / `msg`                |

Saved field names are unchanged. Legacy host/model/promptTemplate values default to literal strings. Missing or falsy Source/Target type tags still fall back to `msg`; this does not fill in missing property names. An absent/falsy input expression resolves to an empty string, and a missing output name remains a setter error after a successful response. Configure both names explicitly rather than treating editor defaults as a runtime migration.

An unsupported input tag reports `INVALID_CONFIGURATION` with `Input data type '<type>' is not supported`. An unsupported output tag retains the uncoded `Unsupported target property type: <type>` message, now before input evaluation or a request. Imported or hand-edited flows using unadvertised types may now be rejected; other value, prompt and response handling is unchanged.

For `flow` or `global`, Node-RED supports `#:(store)::key` for a named context store where configured. Store availability and persistence depend on the Node-RED context configuration.

## Input

The incoming message triggers a request to Ollama. Use a nonempty string for a portable text-in/text-out flow.

The node preserves its legacy JavaScript coercion: without a template it uses `String(value)`, and with a template it interpolates the value into the prompt. A plain object normally becomes `[object Object]`, arrays become comma-separated text, and Buffers become text; objects are **not** automatically JSON-serialized or interpreted as chat history. Typed-property resolution maps null/undefined values to an empty string when resolution succeeds; missing parent paths can instead throw. Empty prompts are sent to Ollama, which decides whether to accept them.

Example input:

```js
msg.payload = 'Summarize Node-RED in one sentence.';
return msg;
```

With a configured system prompt:

```text
Answer clearly and concisely.
```

The node sends this final prompt to Ollama:

```text
Answer clearly and concisely.

Summarize Node-RED in one sentence.
```

## Output

The node writes the JSON response's `response` field to the configured output property. A normal Ollama response supplies a string; JSON-looking model text is not parsed automatically. Other message fields are preserved, and no provider metadata namespace is added.

Legacy response handling is intentionally unchanged: an empty response string succeeds, and a JSON object missing `response` writes `undefined` and still reports success. The response field's type is not validated. Validate the result in your flow if an alternate endpoint may return a different schema.

Default output:

```js
msg.payload =
    'Node-RED is a flow-based development tool for wiring together devices, APIs, and services.';
return msg;
```

Example with a custom output property:

```js
msg.ai = 'Generated response text';
return msg;
```

## Importable examples

See [examples](examples/README.md) for the three ready-to-import flows and their prerequisites. Automated example tests use a disposable local HTTP server, not a real Ollama model.

## Example Flow Usage

### Basic prompt

Configure the node with:

- **Host**: `http://localhost:11434`
- **Model**: `llama3`
- **Source**: `msg.payload`
- **Target**: `msg.payload`

Inject:

```js
msg.payload = 'Write a short product description for a smart thermostat.';
return msg;
```

The response will be written back to:

```js
msg.payload;
```

### Extract structured information

Configure **Instructions**:

```text
Extract the company name, contact person, and email address from the text. Return JSON only.
```

Inject:

```js
msg.payload = 'Please contact Anna Müller at anna@example.com from Example AG.';
return msg;
```

The model response is written to the configured output property. Follow it with a JSON node and application-specific validation if you need structured data; model instructions do not guarantee valid JSON.

### Portable text flow

```text
Inject (text in msg.payload) → Ollama → Debug (msg.answer)
Catch (scoped to Ollama) → error-handling flow
```

Configure **Source** as `msg.payload` and **Target** as `msg.answer`, and select your Ollama host and an installed model. Inject `Explain Node-RED in one sentence.` The original `msg.payload` remains available; a normal response is a string at `msg.answer`.

This text-in/text-out pattern also works with the OpenAI V1 Compatible and Azure Foundry nodes, but their request formats and metadata differ. Ollama uses `prompt`; OpenAI uses Chat Completions `messages`; Foundry uses Responses `input`. Do not pass one provider's history/tool response object to another without explicitly adapting it. These nodes do not automatically execute tools or maintain a conversation.

Existing saved Ollama fields remain `inputProperty/inputPropertyType` and `outputProperty/outputPropertyType`; there is no source/target migration.

## Runtime Behavior

The node sends a POST request to:

```text
/api/generate
```

Request body:

```json
{
    "model": "llama3",
    "prompt": "Prompt text",
    "stream": false
}
```

The node reads the `response` field from Ollama's JSON response and writes it to the configured output property.

Each input has its own request cancellation controller. Closing or redeploying the node aborts tracked requests. Cancellation cannot guarantee that the remote model stops generating, and it does not undo a context write already started. Concurrent inputs are independent; responses can arrive out of order.

**Timeout** bounds each request, including reading the answer (default 300 s). There is no automatic retry policy. With Timeout `0`, a slow request remains pending until it finishes, fails, or the node closes.

### Errors

Failures report through Node-RED Catch handling rather than a success output. Explicit error codes are:

- `HOST_MISSING` — host is missing.
- `MODEL_MISSING` — model is missing.
- `INVALID_CONFIGURATION` — an active value type is not offered, or Timeout, Max response or Allowed hosts is invalid.
- `INVALID_HOST` — the resolved Host is not an `http:`/`https:` URL, or contains credentials, a query string or a fragment.
- `HOST_NOT_ALLOWED` — the resolved Host is not in **Allowed hosts**.
- `HTTP_ERROR` — Ollama returned a non-2xx status, including a redirect (3xx), which is never followed; `msg.error.cause.status` contains the HTTP status and the message remains `API error: <statusText>`.
- `TIMEOUT` — the request did not finish within **Timeout**.
- `RESPONSE_TOO_LARGE` — the response body exceeded **Max response**.

Network, JSON-parsing and typed-property errors retain their original errors and may have no code. Credentials embedded in URLs are redacted from error and status text. Status text uses the error message, not the new code. Treat model output and provider error content as untrusted, and redact sensitive data before forwarding errors or logs. The node has no authentication settings; protect remote Ollama access with appropriate network/transport controls.

## Status Indicators

The node displays runtime status in the Node-RED editor:

- `requesting...` — request is being sent to Ollama
- `success` — response was received and written to the output property
- `error` — request failed or Ollama returned an error

## Visual testing

[Playwright visual tests](test/visual/README.md) cover every example and the worker/configuration editor settings. Use `npm run test:visual:install`, then `npm run test:visual:update` to create and review baselines; `npm run test:visual` compares them and `npm run test:visual:ui` opens the interactive runner. These tests use an isolated editor and never deploy the flows. Tests are available in the source checkout, not the published npm package.

## Troubleshooting

### Ollama is not reachable

Check that Ollama is running:

```bash
ollama serve
```

Verify the configured host:

```text
http://localhost:11434
```

If Node-RED runs in Docker, `localhost` refers to the container, not the host machine. Use the correct network hostname or host IP.

### Model not found

Pull the model before using it:

```bash
ollama pull llama3
```

### Empty or unexpected response

Check:

- the configured input property
- whether `msg.payload` or the selected input field contains text
- the system prompt
- the selected model name

### Long requests

Large prompts or slower models may take time to respond. The node shows `requesting...` while the Ollama request is active. If long generations fail with `TIMEOUT`, raise **Timeout** (or set it to `0`); if long answers fail with `RESPONSE_TOO_LARGE`, raise **Max response**.

## Security changes

Behavior changes from the 2026-11-04 security review (see `audit/ollama-SECURITY-AUDIT.md` in the development workspace):

- **Response size limit**: bodies above 16 MiB now fail with `RESPONSE_TOO_LARGE`. Migration: raise **Max response (MiB)**, or set `0` to disable the limit.
- **Request deadline**: requests now fail with `TIMEOUT` after 300 s, including the body read. Migration: raise **Timeout (s)**, or set `0` for no deadline.
- **Host validation**: Hosts with a scheme other than `http:`/`https:`, embedded credentials, a query string or a fragment now fail with `INVALID_HOST`. Migration: use a plain `http(s)://host:port[/prefix]` Host; authenticate a reverse proxy by network controls instead of URL credentials.
- **Redirects**: 3xx answers are no longer followed and fail with `HTTP_ERROR` (`msg.error.cause.status`). Migration: configure the final URL as Host.
- **Error text**: credentials in URLs are redacted from error and status text. Migration: none.
- **Allowed hosts** (new, opt-in): empty keeps the previous behavior. Migration: set it when Host comes from `msg`, `flow`, `global` or `jsonata`.
