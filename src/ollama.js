// The types each typed field offers in the editor. A configured type outside these fails clearly
// before anything is evaluated or requested.
const TYPES = {
    host: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    model: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    promptTemplate: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    inputProperty: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    outputProperty: ['msg', 'flow', 'global'],
};

// Request limits. They come from the editor only; `0` disables a limit, and msg cannot change them.
const LIMITS = {
    timeout: { default: 300, max: 2147483 }, // seconds; the maximum is the timer limit (~24.8 days)
    maxResponseSize: { default: 16, max: Infinity }, // MiB
};
const MIB = 1024 * 1024;

// Loopback host names as WHATWG URL reports them (IPv6 in brackets, IPv4-mapped in hex). Plain HTTP
// to these never leaves the machine, so it needs no opt-in.
function isLoopbackHost(hostname) {
    const host = String(hostname).toLowerCase().replace(/\.$/, '');
    return (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
        host === '[::1]' ||
        /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host)
    );
}

module.exports = function (RED) {
    const { extendNode } = require('@faigle/node-red-runtime-utils')(RED);
    const { targetValue, validateTarget, writeTarget } = require('./lib/output')(RED);

    function createError(message, code, cause) {
        const err = new Error(message);
        err.code = code;
        if (cause) err.cause = cause;
        return err;
    }

    // Replaces the `user:password@` part of every URL in a text.
    function redactUrlCredentials(text) {
        return String(text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, '$1[redacted]@');
    }

    function redactError(err, depth = 0) {
        if (!err || typeof err !== 'object') return err;
        for (const key of ['message', 'stack']) {
            if (typeof err[key] !== 'string') continue;
            const value = redactUrlCredentials(err[key]);
            if (value === err[key]) continue;
            try {
                Object.defineProperty(err, key, { value, writable: true, configurable: true });
            } catch {
                return createError(redactUrlCredentials(err.message), err.code);
            }
        }
        if (depth < 3 && err.cause && typeof err.cause === 'object') {
            redactError(err.cause, depth + 1);
        }
        return err;
    }

    function readLimit(value, name, label, unit) {
        const { default: fallback, max } = LIMITS[name];
        if (value === undefined || value === null) return fallback;
        if (typeof value === 'string' && !value.trim()) return fallback;
        const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
        if (!Number.isFinite(number) || number < 0 || number > max) {
            throw createError(
                `${label} must be a number of ${unit} from 0${max === Infinity ? '' : ` to ${max}`}`,
                'INVALID_CONFIGURATION',
            );
        }
        return number;
    }

    // "host" and "host:port" entries, separated by commas or whitespace. Empty allows any host.
    function readAllowedHosts(value) {
        if (value === undefined || value === null || value === '') return [];
        if (typeof value !== 'string') {
            throw createError('Allowed hosts must be text', 'INVALID_CONFIGURATION');
        }
        return value
            .split(/[\s,]+/)
            .filter(Boolean)
            .map((entry) => {
                let url = null;
                try {
                    url = new URL(`http://${entry}`);
                } catch {
                    // reported below
                }
                if (!url || !url.hostname || /[/?#@\\]/.test(entry)) {
                    throw createError(
                        `Allowed host '${entry}' must be a host name or host:port`,
                        'INVALID_CONFIGURATION',
                    );
                }
                const port = /:(\d+)$/.exec(entry);
                return { hostname: url.hostname, port: port ? String(Number(port[1])) : null };
            });
    }

    // Validates the resolved Host and returns the URL of its /api/generate endpoint. Only
    // http(s) without credentials, query or fragment; a path prefix (reverse proxy) is kept.
    // Plain HTTP is accepted for loopback hosts, otherwise only with "Allow unencrypted HTTP".
    function generateUrl(host, allowedHosts, allowInsecureHttp) {
        let url;
        try {
            url = new URL(host.trim());
        } catch {
            throw createError('Ollama host must be a valid HTTP or HTTPS URL', 'INVALID_HOST');
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            throw createError('Ollama host must use HTTP or HTTPS', 'INVALID_HOST');
        }
        if (url.username || url.password) {
            throw createError('Ollama host must not contain credentials', 'INVALID_HOST');
        }
        // An empty "?" or "#" leaves url.search/url.hash empty, so the text is checked too.
        if (url.search || url.hash || /[?#]/.test(host)) {
            throw createError(
                'Ollama host must not contain a query string or fragment',
                'INVALID_HOST',
            );
        }
        const insecure = url.protocol === 'http:' && !isLoopbackHost(url.hostname);
        if (insecure && !allowInsecureHttp) {
            throw createError(
                "Ollama host must use https: (plain http: is allowed for loopback hosts or with 'Allow unencrypted HTTP')",
                'INSECURE_URL',
            );
        }
        if (allowedHosts.length) {
            const port = url.port || (url.protocol === 'https:' ? '443' : '80');
            const allowed = allowedHosts.some(
                (entry) =>
                    entry.hostname === url.hostname && (entry.port === null || entry.port === port),
            );
            if (!allowed) {
                throw createError(`Ollama host '${url.host}' is not allowed`, 'HOST_NOT_ALLOWED');
            }
        }
        // The parser has already resolved dot segments, so nothing can cancel the suffix.
        url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/generate`;
        if (!url.pathname.endsWith('/api/generate')) {
            throw createError('Ollama host has an unsupported path', 'INVALID_HOST');
        }
        return { url: url.toString(), insecure };
    }

    function discardBody(response) {
        if (response.body && typeof response.body.cancel === 'function') {
            response.body.cancel().catch(() => {});
        }
    }

    function tooLarge(maxBytes) {
        return createError(
            `Ollama response exceeds the maximum size of ${maxBytes / MIB} MiB`,
            'RESPONSE_TOO_LARGE',
        );
    }

    // Reads the body as text, failing as soon as it exceeds maxBytes (0 = no limit). The declared
    // Content-Length is checked first; the running count also covers a missing or false one.
    async function readText(response, maxBytes) {
        const declared = Number(response.headers.get('content-length'));
        if (maxBytes && Number.isFinite(declared) && declared > maxBytes) {
            discardBody(response);
            throw tooLarge(maxBytes);
        }
        if (!response.body) return '';
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (maxBytes && total > maxBytes) {
                reader.cancel().catch(() => {});
                throw tooLarge(maxBytes);
            }
            chunks.push(value);
        }
        return new TextDecoder().decode(Buffer.concat(chunks));
    }

    function OllamaNode(config) {
        RED.nodes.createNode(this, config);
        this.name = config.name;
        this.host = config.host;
        this.hostType = config.hostType || 'str';
        this.model = config.model;
        this.modelType = config.modelType || 'str';
        this.promptTemplate = config.promptTemplate;
        this.promptTemplateType = config.promptTemplateType || 'str';
        this.inputProperty = config.inputProperty;
        this.inputPropertyType = config.inputPropertyType || 'msg';
        this.outputProperty = targetValue(config.outputProperty);
        this.outputPropertyType = config.outputPropertyType || 'msg';
        this.timeout = config.timeout;
        this.maxResponseSize = config.maxResponseSize;
        this.allowedHosts = config.allowedHosts;
        // HTTPS is the default: a missing property means no plain HTTP to remote hosts.
        this.allowInsecureHttp = config.allowInsecureHttp === true;

        const node = this;

        extendNode(node);

        // Requests still running when the node closes are aborted and never send.
        const pending = new Set();
        let closing = false;
        let insecureWarned = false;

        node.on('close', function () {
            closing = true;
            for (const controller of pending) controller.abort();
            node.status.clear();
        });

        node.on('input', async function (msg, send, done) {
            send = send || node.send.bind(node);
            if (closing) {
                if (done) done();
                return;
            }

            const controller = new AbortController();
            pending.add(controller);
            let timer;
            let timedOut = false;
            let timeoutSeconds = 0;
            let failure;

            try {
                if (!node.host) throw createError('Ollama host is missing', 'HOST_MISSING');
                if (!node.model) throw createError('Ollama model is missing', 'MODEL_MISSING');
                for (const field of ['host', 'model', 'promptTemplate']) {
                    if (
                        (field !== 'promptTemplate' || node[field]) &&
                        !TYPES[field].includes(node[`${field}Type`])
                    ) {
                        throw createError(
                            `Unsupported ${field} type: ${node[`${field}Type`]}`,
                            'INVALID_CONFIGURATION',
                        );
                    }
                }
                if (!TYPES.inputProperty.includes(node.inputPropertyType)) {
                    throw createError(
                        `Input data type '${node.inputPropertyType}' is not supported`,
                        'INVALID_CONFIGURATION',
                    );
                }
                validateTarget(node.outputProperty, node.outputPropertyType);
                timeoutSeconds = readLimit(node.timeout, 'timeout', 'Timeout', 'seconds');
                const maxBytes = Math.floor(
                    readLimit(node.maxResponseSize, 'maxResponseSize', 'Max response size', 'MiB') *
                        MIB,
                );
                const allowedHosts = readAllowedHosts(node.allowedHosts);

                node.status.processing('requesting...');

                const inputData = await node.getTypedProperty(
                    node.inputProperty,
                    node.inputPropertyType,
                    msg,
                );

                const host = await node.getTypedProperty(node.host, node.hostType, msg);
                const model = await node.getTypedProperty(node.model, node.modelType, msg);
                const instructions = node.promptTemplate
                    ? await node.getTypedProperty(node.promptTemplate, node.promptTemplateType, msg)
                    : '';
                if (closing) return;
                if (typeof host !== 'string' || !host.trim())
                    throw createError('Ollama host is missing', 'HOST_MISSING');
                if (typeof model !== 'string' || !model.trim())
                    throw createError('Ollama model is missing', 'MODEL_MISSING');
                const { url, insecure } = generateUrl(host, allowedHosts, node.allowInsecureHttp);
                if (insecure && !insecureWarned) {
                    insecureWarned = true;
                    node.warn(
                        'Ollama host uses unencrypted HTTP to a non-loopback host: prompts and answers travel unencrypted.',
                    );
                }
                const finalPrompt = instructions
                    ? `${instructions}\n\n${inputData}`
                    : String(inputData);

                // The deadline covers the whole request, including the body read.
                if (timeoutSeconds) {
                    timer = setTimeout(
                        () => {
                            timedOut = true;
                            controller.abort();
                        },
                        Math.max(1, Math.round(timeoutSeconds * 1000)),
                    );
                }

                const response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        model,
                        prompt: finalPrompt,
                        stream: false,
                    }),
                    signal: controller.signal,
                    // Never follow a redirect: a 3xx is reported as HTTP_ERROR below.
                    redirect: 'manual',
                });

                if (!response.ok) {
                    discardBody(response);
                    throw createError(`API error: ${response.statusText}`, 'HTTP_ERROR', {
                        status: response.status,
                    });
                }

                const text = await readText(response, maxBytes);
                clearTimeout(timer);
                const data = JSON.parse(text);
                if (closing) return;

                await writeTarget(
                    node,
                    node.outputProperty,
                    node.outputPropertyType,
                    msg,
                    data.response,
                    {
                        isClosing: () => closing,
                    },
                );
                if (closing) return;

                node.status.succeeded('success');
                send(msg);
            } catch (caught) {
                if (closing) return;

                const err = timedOut
                    ? createError(`Ollama request timed out after ${timeoutSeconds} s`, 'TIMEOUT')
                    : redactError(caught);

                node.status.failed(redactUrlCredentials(err.message || 'error'));
                if (done) failure = err;
                else node.error(err, msg);
            } finally {
                clearTimeout(timer);
                pending.delete(controller);
                if (done) done(failure);
            }
        });
    }

    RED.nodes.registerType('ollama', OllamaNode);
};

module.exports.TYPES = TYPES;
