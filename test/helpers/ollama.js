'use strict';

// Shared fixtures for the ollama specs: a loopback mock of Ollama, a flow loader and an editor
// loader. Every endpoint binds 127.0.0.1 on an ephemeral port; nothing leaves the host.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const ollamaNode = require('../../src/ollama.js');
const catchNode = require('@node-red/nodes/core/common/25-catch.js');

// An HTTP(S) server that records every request and answers with `mock.respond(entry, res)`.
// `entry.aborted` turns true when the client closes the connection before the answer ends.
async function startMock(tlsOptions) {
    const mock = { requests: [], respond: null };
    const handler = (req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const entry = {
                method: req.method,
                url: req.url,
                headers: req.headers,
                text,
                body: text ? JSON.parse(text) : undefined,
                aborted: false,
            };
            res.on('error', () => {});
            res.on('close', () => {
                if (!res.writableEnded) entry.aborted = true;
            });
            mock.requests.push(entry);
            mock.respond(entry, res);
        });
    };
    mock.server = tlsOptions ? https.createServer(tlsOptions, handler) : http.createServer(handler);
    mock.server.on('tlsClientError', () => {});
    mock.server.listen(0, '127.0.0.1');
    await once(mock.server, 'listening');
    mock.url = `${tlsOptions ? 'https' : 'http'}://127.0.0.1:${mock.server.address().port}`;
    return mock;
}

async function stopMock(mock) {
    mock.server.closeAllConnections();
    await new Promise((resolve) => mock.server.close(resolve));
}

function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

// Loads ollama node `n1`, wired to helper node `out`, and `extraNodes` on tab `f1`. Type fields
// are left out, so the runtime defaults apply unless `config` sets them.
function loadNode(helper, config, extraNodes = []) {
    return helper.load(
        [ollamaNode, catchNode],
        [
            { id: 'f1', type: 'tab' },
            {
                id: 'n1',
                z: 'f1',
                type: 'ollama',
                model: 'llama3',
                inputProperty: 'payload',
                outputProperty: 'payload',
                wires: [['out']],
                ...config,
            },
            { id: 'out', z: 'f1', type: 'helper' },
            ...extraNodes.map((node) => ({ z: 'f1', ...node })),
        ],
    );
}

// Runs the registration script of src/ollama.html against a recording RED/jQuery stub.
// `prepare(values)` runs oneditprepare on saved values and returns the typedInputs it created
// (by field) and every visibility it gave the Advanced section.
function loadEditor() {
    const html = fs.readFileSync(path.join(__dirname, '../../src/ollama.html'), 'utf8');
    let calls;
    const element = (selector) =>
        new Proxy(function () {}, {
            get(target, prop) {
                if (prop === 'selector') return selector;
                if (prop === 'typedInput') {
                    return (options) => {
                        calls.inputs[selector.replace('#node-input-', '')] = {
                            // Copied into this realm: the editor script runs in its own.
                            types: Array.from(options.types),
                            default: options.default,
                            typeField: options.typeField && options.typeField.selector,
                        };
                        return element(selector);
                    };
                }
                if (prop === 'toggle') {
                    return (open) => {
                        if (selector === '#node-advanced') calls.toggles.push(open);
                        return element(selector);
                    };
                }
                if (prop === 'is' || prop === 'prop') return () => false;
                if (prop === 'val') return () => '';
                return () => element(selector);
            },
            apply: () => element(selector),
        });
    const anything = () =>
        new Proxy(function () {}, { get: () => anything(), apply: () => anything() });
    const registered = new Map();
    const RED = {
        nodes: { registerType: (type, definition) => registered.set(type, definition) },
        validators: anything(),
        _: (key) => key,
    };
    for (const [, source] of html.matchAll(/<script type="text\/javascript">([\s\S]*?)<\/script>/g))
        vm.runInNewContext(source, { RED, $: (selector) => element(String(selector)), URL });
    const definition = registered.get('ollama');
    const saved = Object.fromEntries(
        Object.entries(definition.defaults).map(([key, spec]) => [key, spec.value]),
    );
    function prepare(values) {
        calls = { inputs: {}, toggles: [] };
        definition.oneditprepare.call(values);
        return calls;
    }
    return { html, registered, definition, saved, prepare };
}

module.exports = { ollamaNode, startMock, stopMock, json, loadNode, loadEditor };
