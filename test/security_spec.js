'use strict';

// Security audit tests (see SECURITY-AUDIT.md). `[open]` tests assert the desired behavior of an
// open finding and are pending until the node is fixed; `[guard]` tests pin verified-secure
// properties. Every endpoint is a loopback mock on an ephemeral port; nothing leaves the host.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { once } = require('node:events');
const helper = require('node-red-node-test-helper');
const ollamaNode = require('../src/ollama.js');
const { trigger, lastStatusText } = require('./helpers/harness');

helper.init(require.resolve('node-red'));

// Throwaway self-signed P-256 certificate for 127.0.0.1, used only to prove that TLS verification
// is on. It protects nothing and is not a secret.
const TEST_TLS = {
    key: [
        '-----BEGIN PRIVATE KEY-----',
        'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgWPYRihWis9xmTDeA',
        'kWQZKCxCxMuEg9aeLvKw57qsfS+hRANCAASpcjQZ3qZYI/byp0WeT9riJtjVEVm6',
        'RKkPfJznS9SgR8ZuKGHQOa3O5EkvSNIlU27lg/jk5Qvy3Yyme1lskb+c',
        '-----END PRIVATE KEY-----',
    ].join('\n'),
    cert: [
        '-----BEGIN CERTIFICATE-----',
        'MIIBXjCCAQSgAwIBAgIUKHmIRjfp0KkvVnzPSHDMpQCjVgEwCgYIKoZIzj0EAwIw',
        'FDESMBAGA1UEAwwJMTI3LjAuMC4xMCAXDTI2MTEwNDA4MTMyOVoYDzIxMjYxMDEx',
        'MDgxMzI5WjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwWTATBgcqhkjOPQIBBggqhkjO',
        'PQMBBwNCAASpcjQZ3qZYI/byp0WeT9riJtjVEVm6RKkPfJznS9SgR8ZuKGHQOa3O',
        '5EkvSNIlU27lg/jk5Qvy3Yyme1lskb+cozIwMDAPBgNVHREECDAGhwR/AAABMB0G',
        'A1UdDgQWBBQcuEfHM59g+lmhCuYfYUls3bGS5zAKBggqhkjOPQQDAgNIADBFAiEA',
        'otMv6Gm991OTbMYTowWHHzz21zKqULxnqvxivWrThWICIDD/tVruKq3hJ0DUiKLM',
        '8NkYq9LypDrcv6NWc52YVd6C',
        '-----END CERTIFICATE-----',
    ].join('\n'),
};

// A loopback HTTP(S) server that records every request and answers with `mock.respond`.
async function startMock(options) {
    const mock = { requests: [], respond: null };
    const handler = (req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const entry = { method: req.method, url: req.url, headers: req.headers, text };
            mock.requests.push(entry);
            res.on('error', () => {});
            mock.respond(entry, res);
        });
    };
    mock.server = options ? https.createServer(options, handler) : http.createServer(handler);
    mock.server.on('tlsClientError', () => {});
    mock.server.listen(0, '127.0.0.1');
    await once(mock.server, 'listening');
    mock.url = `${options ? 'https' : 'http'}://127.0.0.1:${mock.server.address().port}`;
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

describe('ollama security', function () {
    this.timeout(10000);
    let llm;
    let attacker;
    let tls;

    function load(nodeConfig) {
        return helper.load(ollamaNode, [
            { id: 'f1', type: 'tab' },
            {
                id: 'n1',
                z: 'f1',
                type: 'ollama',
                host: llm.url,
                hostType: 'str',
                model: 'llama3',
                modelType: 'str',
                promptTemplate: '',
                inputProperty: 'payload',
                inputPropertyType: 'msg',
                outputProperty: 'payload',
                outputPropertyType: 'msg',
                wires: [['out']],
                ...nodeConfig,
            },
            { id: 'out', z: 'f1', type: 'helper' },
        ]);
    }

    before(async function () {
        llm = await startMock();
        attacker = await startMock();
        tls = await startMock(TEST_TLS);
    });

    after(async function () {
        await Promise.all([llm, attacker, tls].map(stopMock));
    });

    beforeEach(function (done) {
        for (const mock of [llm, attacker, tls]) {
            mock.requests.length = 0;
            mock.respond = (entry, res) => json(res, 200, { response: 'pong' });
        }
        helper.startServer(done);
    });

    afterEach(function (done) {
        helper.unload().then(() => helper.stopServer(done));
    });

    // Demonstrates SEC-OLL-01: response.json() buffers the whole body; an 80 MiB answer is
    // accepted and written to msg.payload.
    it.skip('SEC-OLL-01 [open] a response body larger than 64 MiB is rejected instead of buffered without limit', async function () {
        const chunk = Buffer.alloc(1024 * 1024, 'a');
        llm.respond = async (entry, res) => {
            const closed = once(res, 'close');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.write('{"response":"');
            for (let i = 0; i < 80 && !res.destroyed; i++) {
                if (!res.write(chunk)) await Promise.race([once(res, 'drain'), closed]);
            }
            if (!res.destroyed) res.end('"}');
        };
        await load({});

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' }, { timeout: 8000 });

        assert.ok(!result.msg, 'an oversized response must not be forwarded');
        assert.ok(result.err, 'an oversized response must be reported as an error');
    });

    // Demonstrates SEC-OLL-02: with a msg-sourced Host the message picks the whole URL, and a
    // query string or fragment neutralizes the fixed /api/generate suffix.
    it.skip('SEC-OLL-02 [open] a resolved host with a query string or fragment is rejected before any request', async function () {
        await load({ host: 'host', hostType: 'msg' });

        for (const suffix of ['/internal/admin?x=', '/internal/admin#']) {
            const result = await trigger(helper, 'n1', 'out', {
                payload: 'x',
                host: `${attacker.url}${suffix}`,
            });
            assert.ok(result.err, `host ending in ${suffix} must be rejected`);
        }
        assert.deepEqual(
            attacker.requests.map((r) => r.url),
            [],
            'no request may reach an endpoint other than <host>/api/generate',
        );
    });

    // Demonstrates SEC-OLL-03: fetch follows redirects by default, so the configured host can
    // send the prompt (307 keeps POST and body) to any other origin and the node uses its answer.
    it.skip('SEC-OLL-03 [open] a redirect to another origin is not followed and the prompt stays on the configured host', async function () {
        llm.respond = (entry, res) => {
            res.writeHead(307, { Location: `${attacker.url}/api/generate` });
            res.end();
        };
        attacker.respond = (entry, res) => json(res, 200, { response: 'from attacker' });
        await load({});

        const result = await trigger(helper, 'n1', 'out', { payload: 'confidential prompt' });

        assert.equal(attacker.requests.length, 0, 'the redirect target must receive nothing');
        assert.equal(result.msg, undefined, 'the redirected answer must not be forwarded');
        assert.ok(result.err);
    });

    // Demonstrates SEC-OLL-04: fetch rejects a URL with userinfo and its error message repeats the
    // full URL, so the password reaches the node status and msg.error.
    it.skip('SEC-OLL-04 [open] credentials embedded in the host URL are not echoed in errors or status', async function () {
        const port = new URL(llm.url).port;
        await load({ host: `http://audit-user:s3cret-pass@127.0.0.1:${port}` });

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' });

        assert.ok(result.err);
        assert.doesNotMatch(String(result.err.message), /s3cret-pass/);
        assert.doesNotMatch(String(result.err.stack), /s3cret-pass/);
        assert.doesNotMatch(String(lastStatusText(result)), /s3cret-pass/);
    });

    it('SEC-OLL-06 [guard] msg fields cannot change the endpoint, headers, type selection or request body', async function () {
        await load({});
        const payload = 'hi","model":"evil","stream":true,"options":{"num_ctx":99999999}}';

        const result = await trigger(helper, 'n1', 'out', {
            payload,
            host: attacker.url,
            hostType: 'msg',
            url: `${attacker.url}/api/generate`,
            baseUrl: attacker.url,
            headers: { Authorization: 'Bearer injected', 'X-Injected': '1' },
            options: { num_ctx: 99999999, num_predict: -1 },
            model: 'evil',
            modelType: 'msg',
            stream: true,
            format: 'json',
            keep_alive: -1,
            raw: true,
        });

        assert.equal(result.err, undefined);
        assert.equal(attacker.requests.length, 0);
        assert.equal(llm.requests.length, 1);
        assert.equal(llm.requests[0].url, '/api/generate');
        assert.equal(llm.requests[0].headers.authorization, undefined);
        assert.equal(llm.requests[0].headers['x-injected'], undefined);
        assert.deepEqual(JSON.parse(llm.requests[0].text), {
            model: 'llama3',
            prompt: payload,
            stream: false,
        });
    });

    it('SEC-OLL-07 [guard] TLS verification is on: a self-signed HTTPS host fails before any request is sent', async function () {
        await load({ host: tls.url });

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' }, { timeout: 3000 });

        assert.ok(result.err);
        assert.match(String(result.err.cause && result.err.cause.code), /SELF_SIGNED|CERT/);
        assert.equal(tls.requests.length, 0, 'no HTTP request may cross an unverified TLS session');
    });

    it('SEC-OLL-08 [guard] response JSON with __proto__ or constructor keys pollutes nothing and only "response" is written', async function () {
        llm.respond = (entry, res) =>
            json(
                res,
                200,
                '{"response":"ok","__proto__":{"polluted":"yes"},' +
                    '"constructor":{"prototype":{"polluted":"yes"}},"payload":"overwrite"}',
            );
        await load({ outputProperty: 'answer' });

        const result = await trigger(helper, 'n1', 'out', { payload: 'keep' });

        assert.equal(result.msg.answer, 'ok');
        assert.equal(result.msg.payload, 'keep');
        assert.equal({}.polluted, undefined);
        assert.equal(Object.prototype.polluted, undefined);
    });

    it('SEC-OLL-09 [guard] registers no HTTP endpoints and loads no process, file-system or network-server modules', function () {
        const routes = [];
        const recorder = (scope) =>
            new Proxy(
                {},
                {
                    get: (target, verb) => (route) =>
                        routes.push(`${scope}.${String(verb)} ${route}`),
                },
            );
        const registered = [];
        ollamaNode({
            nodes: { registerType: (type) => registered.push(type) },
            util: {},
            httpAdmin: recorder('httpAdmin'),
            httpNode: recorder('httpNode'),
        });
        assert.deepEqual(registered, ['ollama']);
        assert.deepEqual(routes, []);

        const source = fs.readFileSync(path.join(__dirname, '../src/ollama.js'), 'utf8');
        const required = [...source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
            (m) => m[1],
        );
        assert.deepEqual(required, ['@faigle/node-red-runtime-utils']);
        const editor = fs.readFileSync(path.join(__dirname, '../src/ollama.html'), 'utf8');
        assert.doesNotMatch(editor, /\$\.(ajax|get|post|getJSON)\s*\(|fetch\s*\(|XMLHttpRequest/);
    });
});
