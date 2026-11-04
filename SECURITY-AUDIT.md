# Security Audit – @faigle/node-red-contrib-ollama

Date: 2026-11-04 · Scope: `ollama` node (`src/ollama.js`, `src/ollama.html`) · Threat model: msg/runtime data untrusted, flow author trusted.

## Summary

| ID         | Severity | Category                          | Title                                                                                     | Status                     |
| ---------- | -------- | --------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------- |
| SEC-OLL-01 | Medium   | Resource exhaustion               | Response body is buffered without a size limit                                            | Open (pending test)        |
| SEC-OLL-02 | Low      | SSRF                              | Host is not validated; a msg-sourced Host selects the whole URL, including path and query | Open (pending test)        |
| SEC-OLL-03 | Low      | SSRF                              | Redirects are followed, so the configured host can forward the prompt to any origin       | Open (pending test)        |
| SEC-OLL-04 | Low      | Authorization                     | Credentials embedded in the Host URL are echoed into status text and `msg.error`          | Open (pending test)        |
| SEC-OLL-05 | Low      | Resource exhaustion               | No overall request deadline; only the transport's idle timeouts apply                     | Open (documented, no test) |
| SEC-OLL-06 | Info     | SSRF / Authorization              | msg cannot change endpoint, headers, type selection or request body                       | Guard                      |
| SEC-OLL-07 | Info     | TLS handling                      | TLS certificate verification is on and cannot be disabled                                 | Guard                      |
| SEC-OLL-08 | Info     | Prototype pollution               | Hostile keys in the response JSON pollute nothing                                         | Guard                      |
| SEC-OLL-09 | Info     | Authorization / Command injection | No admin or node HTTP endpoints, no process or file-system modules                        | Guard                      |

No High findings. The node holds no secrets of its own (no credentials, no API key, no `Authorization` header).

## Findings

### SEC-OLL-01 – Response body is buffered without a size limit

- **Severity / Category**: Medium / Resource exhaustion
- **Location**: `src/ollama.js:127` (`await response.json()`), request at `src/ollama.js:108-119`
- **Precondition**: The server answering on the configured Host returns a very large body. That is a remote response, which the threat model treats as untrusted: a compromised or shared Ollama, anything in the path of a plain `http:` Host, a reverse proxy, or, when the flow author sources Host from msg (SEC-OLL-02), a server chosen by the message.
- **Impact**: `response.json()` reads the whole body into memory, decodes it into one string and parses it. A single message can exhaust the Node-RED heap and take down every flow in the process. Nothing bounds the duration either (SEC-OLL-05), so a slow, endless body keeps growing until the process dies or the node is redeployed.
- **Evidence**: test `SEC-OLL-01 [open] a response body larger than 64 MiB is rejected instead of buffered without limit` in `test/security_spec.js`. Run un-skipped, the node accepts an 80 MiB answer and forwards it in `msg.payload`.
- **Recommendation**: Read the body as a stream and abort the request once it passes a cap (for example 16 MiB by default, optionally configurable). Check `Content-Length` before reading. Report a coded error such as `RESPONSE_TOO_LARGE`.

### SEC-OLL-02 – Host is not validated; a msg-sourced Host selects the whole URL

- **Severity / Category**: Low / SSRF
- **Location**: `src/ollama.js:91` (Host resolved per message), `src/ollama.js:100-101` (only checks for a non-empty string), `src/ollama.js:108` (`${host}/api/generate`); editor offers `msg`, `flow`, `global`, `jsonata`, `env` for Host at `src/ollama.html:52-58`
- **Precondition**: The flow author sets the Host type to `msg`, or to a `jsonata` expression that reads msg fields. The default type is `str`, and msg cannot select the type (SEC-OLL-06).
- **Impact**: The message then chooses scheme, host, port and path of a `POST` with a JSON body. A `?` or `#` at the end of the value neutralizes the fixed `/api/generate` suffix (`http://internal:8080/admin?x=` becomes `/admin?x=/api/generate`). The `response` field of a foreign JSON answer is copied into the output, and for non-JSON answers the `SyntaxError` text quotes the first characters of the body in the status and `msg.error`. Nothing validates the URL: `data:` URLs are accepted, and userinfo is only rejected by `fetch` itself (see SEC-OLL-04). No credentials are sent, which keeps this Low. The help and README list the msg type for Host without warning that it lets messages pick the server.
- **Evidence**: test `SEC-OLL-02 [open] a resolved host with a query string or fragment is rejected before any request` in `test/security_spec.js`. Run un-skipped, the request reaches `/internal/admin?x=/api/generate` on a second local server.
- **Recommendation**: Validate the resolved Host the way the OpenAI V1 compatible connection does: `http:`/`https:` only, no userinfo, no query or fragment, with path-prefix reverse proxies still allowed. Document in the help and README that a msg/jsonata Host lets the message choose the server. Optionally add an allowlist of hosts.

### SEC-OLL-03 – Redirects are followed, so the configured host can forward the prompt

- **Severity / Category**: Low / SSRF
- **Location**: `src/ollama.js:108-119` (`fetch` without a `redirect` option, so the default `follow` applies)
- **Precondition**: The server on the configured Host answers with a 3xx: a malicious or compromised server, anything in the path of a plain `http:` Host, or an open redirect on a reverse proxy in front of Ollama.
- **Impact**: With 307/308 the `POST` and its prompt are re-sent to the new origin, and the answer from that origin becomes the node output. With 301/302/303 the node issues a `GET` to any URL, including internal addresses, so the response acts as a blind SSRF pivot from the Node-RED host. The node sends no credentials, so no key can leak, but prompts often carry business data.
- **Evidence**: test `SEC-OLL-03 [open] a redirect to another origin is not followed and the prompt stays on the configured host` in `test/security_spec.js`. Run un-skipped, the redirect target receives the prompt and its answer is forwarded.
- **Recommendation**: Pass `redirect: 'error'` (as `openai-chat-compatible` does) or `redirect: 'manual'`, and report 3xx as `HTTP_ERROR`.

### SEC-OLL-04 – Credentials embedded in the Host URL are echoed into status text and `msg.error`

- **Severity / Category**: Low / Authorization (secret leakage)
- **Location**: `src/ollama.js:108` (`fetch` throws), `src/ollama.js:155` (`node.status.failed(err.message)`), `src/ollama.js:157-161` (`done(err)`)
- **Precondition**: The flow author puts `user:password@` into the Host, an obvious attempt at authenticating to a reverse proxy because the node has no authentication settings.
- **Impact**: `fetch` refuses URLs with userinfo, and its `TypeError` message contains the full URL, password included. That message becomes the node status text and `msg.error.message` for Catch nodes, and from there it can reach logs, notifications or other systems. The README advises protecting remote Ollama at the network level but does not mention this.
- **Evidence**: test `SEC-OLL-04 [open] credentials embedded in the host URL are not echoed in errors or status` in `test/security_spec.js`. Run un-skipped, `err.message` is `Request cannot be constructed from a URL that includes credentials: http://audit-user:<password>@127.0.0.1:<port>/api/generate`.
- **Recommendation**: Reject userinfo in the resolved Host before `fetch`, with a generic coded error such as `INVALID_HOST`. If proxy authentication is wanted, add a `credentials` field (for example a bearer token or basic auth) instead of supporting secrets in the URL.

### SEC-OLL-05 – No overall request deadline

- **Severity / Category**: Low / Resource exhaustion
- **Location**: `src/ollama.js:108-119` (the only `signal` is the close controller)
- **Precondition**: The configured server stalls or trickles its response.
- **Impact**: Only the transport's defaults bound a request. Node's built-in `fetch` (undici) uses 300 s idle timeouts for headers and between body chunks. A server that sends a byte every few minutes holds the request, its message and its buffered body forever. Pending requests are aborted on close or redeploy (`src/ollama.js:43-47`, existing test `aborts an in-flight request on close and sends nothing` in `test/ollama_spec.js:220`). The README documents the missing timeout (`README.md:279`), so this is rated Low.
- **Evidence**: code review. No test, because a desired-behavior test needs a timeout setting that does not exist yet and the implicit 300 s timeouts are too long for a unit test.
- **Recommendation**: Add a configurable timeout (generous default, since `stream: false` generation can take minutes) combined with the close signal through `AbortSignal.any([controller.signal, AbortSignal.timeout(ms)])`, covering the body read.

### SEC-OLL-06 – msg cannot change endpoint, headers, type selection or request body

- **Severity / Category**: Info / SSRF, Authorization
- **Location**: `src/ollama.js:24-33` (types come from the editor config only), `src/ollama.js:62-81` (type whitelist checked before evaluation), `src/ollama.js:108-118` (fixed headers and body)
- **Result**: With the default literal Host, `msg.host`, `msg.url`, `msg.baseUrl`, `msg.headers`, `msg.options`, `msg.stream`, `msg.model`, `msg.hostType` and `msg.modelType` are ignored. The body is always `{ model, prompt, stream: false }`, built with `JSON.stringify`, so JSON-looking prompt text stays a string. The node has no dynamic mode in which msg could supply a type such as `env`, `global` or `jsonata`.
- **Evidence**: test `SEC-OLL-06 [guard] msg fields cannot change the endpoint, headers, type selection or request body`.

### SEC-OLL-07 – TLS certificate verification is on and cannot be disabled

- **Severity / Category**: Info / TLS handling
- **Location**: `src/ollama.js:108` (no `dispatcher`, agent or `rejectUnauthorized`)
- **Result**: An `https:` Host with a self-signed certificate fails with `DEPTH_ZERO_SELF_SIGNED_CERT` before any HTTP request is sent. No option, config field or msg field touches TLS. The default Host `http://localhost:11434` is plaintext on loopback. A remote `http:` Host exposes prompts and answers on the network, but no credentials, because the node sends none.
- **Evidence**: test `SEC-OLL-07 [guard] TLS verification is on: a self-signed HTTPS host fails before any request is sent`.

### SEC-OLL-08 – Hostile keys in the response JSON pollute nothing

- **Severity / Category**: Info / Prototype pollution
- **Location**: `src/ollama.js:127-138`
- **Result**: `JSON.parse` creates `__proto__` as an own property, and the node writes only `data.response` to the configured target through `setTypedProperty`. Other keys in the answer (for example `payload`) do not reach `msg`.
- **Evidence**: test `SEC-OLL-08 [guard] response JSON with __proto__ or constructor keys pollutes nothing and only "response" is written`.

### SEC-OLL-09 – No admin or node HTTP endpoints, no process or file-system modules

- **Severity / Category**: Info / Authorization, Command injection, Path traversal
- **Location**: `src/ollama.js:12` (only `require` in the module), `src/ollama.html` (no AJAX calls)
- **Result**: The module registers only the `ollama` type, adds no `RED.httpAdmin` or `RED.httpNode` routes, and loads only `@faigle/node-red-runtime-utils`. The editor makes no HTTP calls, so there is no "test connection" proxy.
- **Evidence**: test `SEC-OLL-09 [guard] registers no HTTP endpoints and loads no process, file-system or network-server modules`.

## Category review

### SSRF

Checked: where the URL comes from (`src/ollama.js:24-25`, `:91`, `:108`), type whitelisting (`:62-72`), path construction, redirect handling, proxy settings, headers.

- The Host is editor configuration with a `str` default. msg can only influence it when the author picks `msg` or a msg-reading `jsonata` expression (SEC-OLL-02, Low). `env`, `flow` and `global` Hosts are author-controlled.
- No URL validation at all: scheme, userinfo, query and fragment are passed straight to `fetch` (SEC-OLL-02, SEC-OLL-04).
- Redirects are followed by default (SEC-OLL-03).
- No credentials or custom headers exist, so no credential forwarding is possible. Only `Content-Type: application/json` is sent.
- No proxy handling in the node. Node's built-in `fetch` uses `HTTP_PROXY`/`HTTPS_PROXY` only when the process enables it (`NODE_USE_ENV_PROXY` or a global dispatcher), which is operator configuration.
- Guards: SEC-OLL-06. Open: SEC-OLL-02, SEC-OLL-03.

### Path traversal

Not applicable. The node reads and writes no files; the only `require` is `@faigle/node-red-runtime-utils` (`src/ollama.js:12`). The output target is an editor-configured `msg`/`flow`/`global` property written through `setTypedProperty`, which in Node-RED 5.0.1 blocks `__proto__` and `constructor.prototype` paths. Guard: SEC-OLL-09.

### Command injection

Not applicable. No `child_process`, `vm`, `eval` or shell use. The prompt is built by string concatenation (`src/ollama.js:104-106`) and serialized with `JSON.stringify` (`:113-117`), so prompt content cannot change the request structure. Prompt injection against the model is out of the node's control. The README already advises treating model output as untrusted. Guards: SEC-OLL-06, SEC-OLL-09.

### Resource exhaustion

Checked: response handling, timeouts, abort on close, msg-controlled limits, retries, timers and listeners.

- Response body unbounded (SEC-OLL-01, Medium).
- No overall deadline; undici's 300 s idle timeouts only (SEC-OLL-05, Low, documented).
- Abort on close works: each input gets its own `AbortController`, tracked in `pending` and aborted on close (`src/ollama.js:40-47`, `:56-57`, `:162-164`). Existing guard: `test/ollama_spec.js:220` and `:241`.
- msg cannot set any limit: `num_ctx`, `num_predict`, `keep_alive`, `options` and `stream` are never read from msg (SEC-OLL-06). No retries, no timers per message. The success status timer is replaced on every status change by the runtime-utils helper.
- Concurrency is unbounded (one request per incoming message), which is normal for Node-RED nodes.

### TLS handling

No TLS options, no `NODE_TLS_REJECT_UNAUTHORIZED` handling, no custom agent. Verification uses Node's defaults and cannot be toggled by config or msg. Plain `http:` is allowed and is the default for loopback, and it carries no credentials. Guard: SEC-OLL-07.

### Authorization

- No `RED.httpAdmin`/`RED.httpNode` endpoints, no editor AJAX calls (SEC-OLL-09).
- No credentials: the node has no `credentials` definition and nothing secret in `defaults` (`src/ollama.html:5-44`). The only secret-leak path is userinfo typed into the Host by the author (SEC-OLL-04).
- Error and status texts contain the remote status text (`src/ollama.js:121-125`) or the error message. The remote status text is server-controlled but limited by the HTTP header size limit.
- msg cannot switch configuration or identity; there is no config node.
- Examples (`examples/*.json`) contain only `http://localhost:11434` and no secrets.

### Dependency usage

Only Node's built-in `fetch` (undici) and `@faigle/node-red-runtime-utils` (typed properties and status). The risky default used is `redirect: 'follow'` (SEC-OLL-03). No safety option is disabled.

## Test mocking review

The existing suite never contacts a real Ollama: the runtime has no default Host (`src/ollama.js:24`; a missing Host fails with `HOST_MISSING`), and `http://localhost:11434` occurs only as an editor default fixture (`test/typed-inputs_spec.js:25`), never as a request target.

| External dependency                       | How tests replace it                                                                                                                          | file:line                                                   | Network guard result |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------- |
| Ollama `/api/generate` (functional tests) | Loopback `http.createServer` on `127.0.0.1:0`                                                                                                 | `test/ollama_spec.js:46-69`                                 | No attempts          |
| Refused connection                        | Server bound to an ephemeral port and closed before use                                                                                       | `test/ollama_spec.js:160-163`                               | No attempts          |
| Ollama for published examples             | Loopback `http.createServer`; Host of the single `ollama` node replaced with the mock URL (each example has exactly one)                      | `test/examples_spec.js:15-23`, `:34`                        | No attempts          |
| Ollama for typed-input tests              | `fetch` fence compiled into `src/ollama.js` via `vm.compileFunction`; Host `http://ollama.test` is never resolved; stray calls asserted empty | `test/typed-inputs_spec.js:83-113`, `:156`, `:208`          | No attempts          |
| Editor (`RED`, jQuery)                    | `node:vm` with stubbed `RED`/jQuery                                                                                                           | `test/editor_spec.js:23`, `test/typed-inputs_spec.js:34-74` | No network           |
| `npm`/`npx` in the pre-commit hook        | Fake executables in a temp fixture directory                                                                                                  | `test/pre-commit_spec.js:14-50`                             | No network           |
| Security tests (new)                      | Loopback HTTP mocks (Ollama and a second "attacker" origin) and a loopback HTTPS mock with a throwaway self-signed certificate                | `test/security_spec.js:44-68`                               | No attempts          |

Network guard: the orchestrator's guarded baseline runs of the existing suite (both the original guard and the stricter one that also denies loopback service ports such as 11434) logged no attempts (no `net.jsonl` written), 81 passing. `test/security_spec.js` under the guard: 4 passing, 4 pending, empty log; the 4 open tests run un-skipped under the guard also logged nothing.

Latent risk: `test/examples_spec.js:34` replaces the Host of only the first `ollama` node. An example with a second `ollama` node would keep `http://localhost:11434`, which on a developer machine is a real Ollama.

Playwright visual tests (`test/visual/`) are not part of `npm test`; they serve the editor from a loopback static server (`test/visual/server.js:69`) and send no node requests.

## Dependencies

`npm audit` was run on 2026-11-04 against the committed `package-lock.json`: 66 advisories in
total. The lockfile was **not** changed. A concurrent session is editing `package.json` and dev
dependencies in this package, so dependency fixes are deferred until that work lands.

**Shipped runtime tree** (`dependencies`): None. The runtime dependencies (`@faigle/node-red-runtime-utils`) have no open advisories.

**Dev / host tree**: 66 advisories (2 critical, 19 high, 41 moderate, 4 low), all reached through the `node-red@5.0.1` devDependency locked in this package. npm counts them even with `--omit=dev`, because `@faigle/node-red-runtime-utils` declares `node-red` as a peer, so npm also flags the helper itself. The most severe:

- `jsonata` 2.0.6: several critical "arbitrary code execution via crafted JSONata
  expressions" advisories, plus `$toMillis` resource exhaustion (fixed in 2.2.1).
- `proxy-addr` 2.0.7: critical IP spoofing (fixed in 2.0.8).
- High: `node-red` / `@node-red/*`, `undici`, `multer`, `body-parser`, `follow-redirects`, `axios`, `brace-expansion`, `tar`, `js-yaml`, `fast-uri`.

These packages are not shipped (the `files` whitelist contains no `node_modules`, and Node-RED is
the host), but the advisories still matter in two places:

- In the test environment.
- On every Node-RED host this package runs on. The nodes' `jsonata` typed inputs are evaluated by
  the host's `@node-red/util`. Under this audit's threat model only the flow author writes
  expressions, but msg data flows into them. Run on Node-RED ≥ 5.0.8 (or ≥ 4.1.16 on the 4.x
  line), and consider raising the documented minimum accordingly.

**Fix (deferred, run once the concurrent dev-dependency work is done)**:

```sh
npm update node-red            # devDependency ^5.0.1 → 5.0.9 (newest 5.x)
npm audit && npm test
```

`npm audit fix --dry-run` currently aborts with `EALLOWREMOTE`. npm 12.2.1's default
`allow-remote=none` refuses the `npm` tarball that `@node-red/registry` depends on. If the
targeted updates above hit the same error, deciding whether to relax `allow-remote` for that
install is a maintainer decision. It was not changed during this audit.
