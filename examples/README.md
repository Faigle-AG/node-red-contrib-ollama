# Ollama examples

Start Ollama and install a model (for example `ollama pull llama3`). Configure Host and Model in the imported flow; `localhost` means the Node-RED process/container's host. Import through **Menu → Import → Examples → @faigle/node-red-contrib-ollama**, deploy, then press Inject.

| Flow                                | Demonstrates                                              |
| ----------------------------------- | --------------------------------------------------------- |
| 01 Static prompt                    | Literal Source and message Target                         |
| 02 Message source and custom target | Preserving the prompt while writing the answer separately |
| 03 JSONata prompt and flow target   | JSONata input and reading a context result into Debug     |

Host, Model, Instructions and Source are typed values evaluated per request. Instructions remain an ordinary prompt prefix, not a system-role message. Generated content is untrusted and nondeterministic; validate it before downstream use. Clear the example flow-context value when finished.

Tests run the actual flows against a disposable local HTTP server and assert request/output contracts. They do not run Ollama or establish inference quality.
