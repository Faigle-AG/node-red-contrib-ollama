# @faigle/node-red-contrib-ollama

A Node-RED node that sends a prompt to an Ollama model and writes the generated answer to a message or context property.

## Install

```sh
cd ~/.node-red
npm install @faigle/node-red-contrib-ollama
```

Requires Node-RED and a running Ollama with the model already pulled:

```sh
ollama serve
ollama pull llama3
```

If Node-RED runs in a container, `localhost` is the container itself; use the Ollama machine's host name instead.

## `ollama` node

Builds a prompt from **Instructions** and **Source**, posts it to Ollama's `/api/generate` endpoint (non-streaming) and writes the `response` field of the answer to **Target**. The message is forwarded with its other fields unchanged. Requests still running when the flow is stopped or redeployed are aborted and send nothing.

- **Input:** any message. Source is converted with `String()`: an object becomes `[object Object]` and is not JSON-serialized. With Instructions the prompt is `<Instructions>`, a blank line, then `<Source>`.
- **Output:** the message with Target set to the answer, normally a string. An empty answer succeeds; an answer without a `response` field writes `undefined`. Model output is not parsed or validated.

**Optional results / migration:** the **Output** fieldset retains `outputProperty/outputPropertyType`.
Blank, whitespace-only or absent targets disable writes, not the request, forwarding or errors.
Explicitly select `payload` to retain that layout; the new-node suggestion is not a runtime fallback.
Unsupported active target types and redundant `msg.` prefixes fail with `INVALID_CONFIGURATION` before requesting the model. Advanced
settings are grouped separately, with missing limits displayed using their runtime defaults.

| Option       | Default                  | Types                                            | Description                                                                                                                          |
| ------------ | ------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Name         |                          |                                                  | Node label.                                                                                                                          |
| Host         | `http://localhost:11434` | `str`, `msg`, `flow`, `global`, `jsonata`, `env` | Ollama base URL. A reverse-proxy path prefix is kept: `https://gw.example/ollama` posts to `https://gw.example/ollama/api/generate`. |
| Model        | `llama3`                 | as Host                                          | An installed model.                                                                                                                  |
| Instructions | empty                    | as Host                                          | Prompt prefix, not a separate system message (saved as `promptTemplate`).                                                            |
| Source       | `msg.payload`            | as Host                                          | Data appended to the prompt (saved as `inputProperty`).                                                                              |
| Target       | `msg.payload`            | `msg`, `flow`, `global`                          | Where the answer is written (saved as `outputProperty`). Enter `payload`, not `msg.payload`.                                         |

Host, Model, Instructions and Source are evaluated for every message. A type tag that the editor does not offer fails with `INVALID_CONFIGURATION` before anything is evaluated or requested.

### Advanced

These options are in the collapsed **Advanced** section, which opens by itself when a value differs from its default. Messages cannot change them.

| Option                 | Default     | Description                                                                                                                                     |
| ---------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Timeout (s)            | `300`       | Deadline for the whole request, including reading the answer. `0` disables it, blank uses the default, maximum `2147483`. Fails with `TIMEOUT`. |
| Max response (MiB)     | `16`        | Largest accepted answer, checked against `Content-Length` and while streaming. `0` disables it. Fails with `RESPONSE_TOO_LARGE`.                |
| Allowed hosts          | empty (any) | Comma- or space-separated `host` or `host:port` entries. Any other resolved Host fails with `HOST_NOT_ALLOWED`.                                 |
| Allow unencrypted HTTP | off         | Allows plain `http:` to a non-loopback Host and logs one warning. Without it such a Host fails with `INSECURE_URL`.                             |

### Errors

Failures go to Catch nodes as `msg.error`, with `msg.error.code` where listed; nothing is sent on the output. The node status shows `requesting...`, `success` or the error message.

| Code                            | Meaning                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `HOST_MISSING`, `MODEL_MISSING` | Host or Model is empty.                                                                                     |
| `INVALID_CONFIGURATION`         | A type tag is not offered, or Timeout, Max response or Allowed hosts is invalid.                            |
| `INVALID_HOST`                  | Host is not an `http:`/`https:` URL, or contains credentials, a query string or a fragment.                 |
| `HOST_NOT_ALLOWED`              | Host is not in Allowed hosts.                                                                               |
| `INSECURE_URL`                  | Plain `http:` to a non-loopback host while Allow unencrypted HTTP is off.                                   |
| `HTTP_ERROR`                    | A non-2xx answer, including a redirect, which is never followed. `msg.error.cause.status` holds the status. |
| `TIMEOUT`                       | The request exceeded Timeout.                                                                               |
| `RESPONSE_TOO_LARGE`            | The answer exceeded Max response.                                                                           |

Network, JSON-parse and typed-property errors are passed through without a code. An unsupported active Target type fails with `INVALID_CONFIGURATION`.

## Security

- **Message-chosen host:** with a `msg`, `flow`, `global` or `jsonata` Host, message data picks the server that receives the prompt. Prefer a literal or `env` Host, or set **Allowed hosts**.
- **HTTPS by default:** remote Hosts must use `https:`, and TLS certificates are verified. Plain `http:` is accepted only for loopback hosts (`localhost`, `*.localhost`, `127.x.x.x`, `[::1]`) or with **Allow unencrypted HTTP**; prompts and answers then travel unencrypted.
- **Credentials:** the node has no authentication settings. Hosts with embedded credentials are rejected, and credentials in URLs are redacted from error and status text. Protect a remote Ollama with network controls.
- **Untrusted output:** treat model output and Ollama error text as untrusted, and validate them before further use.

### Upgrade notes

Behavior changes from the 2026-11 security review:

- Answers larger than 16 MiB fail with `RESPONSE_TOO_LARGE`. Raise **Max response** or set it to `0`.
- Requests fail with `TIMEOUT` after 300 s, including the body read. Raise **Timeout** or set it to `0`.
- Hosts with a non-HTTP scheme, credentials, a query string or a fragment fail with `INVALID_HOST`.
- Redirects are no longer followed and fail with `HTTP_ERROR`. Configure the final URL as Host.
- Plain `http:` to a non-loopback Host fails with `INSECURE_URL`. Use `https:` or tick **Allow unencrypted HTTP**.
- Credentials in URLs are redacted from error and status text.
- **Allowed hosts** is new and opt-in; empty keeps the previous behavior.

## Examples

Import from **Menu → Import → Examples → @faigle/node-red-contrib-ollama** (setup in [examples/README.md](examples/README.md)):

- **01 Static prompt:** a literal Source and a message Target.
- **02 Message source and custom target:** keeps the prompt and writes the answer to another property.
- **03 JSONata prompt and flow target:** a JSONata Source, with the answer read back from flow context.

## License

MIT
