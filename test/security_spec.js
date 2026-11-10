'use strict';

// Security regression tests. `[fixed]` tests pin a fixed finding, `[guard]` tests pin
// verified-secure properties. Every endpoint is a loopback mock on an ephemeral port; nothing
// leaves the host.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const helper = require('node-red-node-test-helper');
const { trigger, lastStatusText } = require('./helpers/harness');
const { ollamaNode, startMock, stopMock, json, loadNode } = require('./helpers/ollama');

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

describe('ollama security', function () {
    this.timeout(10000);
    let llm;
    let attacker;
    let tls;

    const load = (config) => loadNode(helper, { host: llm.url, ...config });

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

    // SEC-OLL-01: response.json() used to buffer the whole body; an 80 MiB answer was accepted and
    // written to msg.payload. The body is now streamed against Max response size (16 MiB default).
    it('SEC-OLL-01 [fixed] a response body larger than the 16 MiB default is rejected instead of buffered without limit', async function () {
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
        assert.equal(result.err.code, 'RESPONSE_TOO_LARGE');
    });

    it('SEC-OLL-01 [fixed] a declared Content-Length above Max response size fails before the body is read', async function () {
        llm.respond = (entry, res) => {
            res.writeHead(200, {
                'Content-Type': 'application/json',
                'Content-Length': String(32 * 1024 * 1024),
            });
            // A few bytes, then the server stalls: only the declared length can end this early.
            res.write('{"response":"');
        };
        await load({});

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' }, { timeout: 3000 });

        assert.equal(result.msg, undefined);
        assert.equal(result.err && result.err.code, 'RESPONSE_TOO_LARGE');
    });

    it('SEC-OLL-01 [fixed] Max response size is configurable, 0 disables it, and msg cannot change it', async function () {
        const body = JSON.stringify({ response: 'b'.repeat(2 * 1024 * 1024) });
        llm.respond = (entry, res) => json(res, 200, body);

        await load({ maxResponseSize: 1 });
        const capped = await trigger(helper, 'n1', 'out', {
            payload: 'x',
            maxResponseSize: 0,
            limits: { maxResponseSize: 0 },
        });
        assert.equal(capped.err && capped.err.code, 'RESPONSE_TOO_LARGE');
        await helper.unload();

        await load({ maxResponseSize: 0 });
        const unlimited = await trigger(helper, 'n1', 'out', { payload: 'x', maxResponseSize: 1 });
        assert.equal(unlimited.err, undefined);
        assert.equal(unlimited.msg.payload.length, 2 * 1024 * 1024);
    });

    // SEC-OLL-02: with a msg-sourced Host the message picked the whole URL, and a query string or
    // fragment neutralized the fixed /api/generate suffix. The resolved Host is now validated.
    it('SEC-OLL-02 [fixed] a query string, fragment, non-HTTP scheme or malformed host is rejected before any request', async function () {
        await load({ host: 'host', hostType: 'msg' });

        for (const host of [
            `${attacker.url}/internal/admin?x=`,
            `${attacker.url}/internal/admin#`,
            'data:application/json,{"response":"forged"}',
            'file:///etc/passwd',
            `ftp://127.0.0.1:${new URL(attacker.url).port}/`,
            'javascript:alert(1)',
            'not a url',
            '//127.0.0.1/',
        ]) {
            const result = await trigger(helper, 'n1', 'out', { payload: 'x', host });
            assert.equal(result.msg, undefined, host);
            assert.equal(result.err && result.err.code, 'INVALID_HOST', host);
        }
        assert.equal(attacker.requests.length, 0);
        assert.equal(llm.requests.length, 0);
    });

    it('SEC-OLL-02 [guard] a path prefix is kept and dot segments cannot cancel out /api/generate', async function () {
        await load({ host: 'host', hostType: 'msg' });

        for (const suffix of ['/proxy/', '/proxy/..', '/proxy/%2e%2e/', '/a/b/../../']) {
            const result = await trigger(helper, 'n1', 'out', {
                payload: 'x',
                host: `${llm.url}${suffix}`,
            });
            assert.equal(result.err, undefined, suffix);
        }
        assert.deepEqual(
            llm.requests.map((r) => r.url),
            ['/proxy/api/generate', '/api/generate', '/api/generate', '/api/generate'],
        );
    });

    it('SEC-OLL-02 [fixed] Allowed hosts restricts the resolved Host and msg cannot extend the list', async function () {
        const llmHost = new URL(llm.url).host;
        await load({ host: 'host', hostType: 'msg', allowedHosts: `example.invalid, ${llmHost}` });

        const blocked = await trigger(helper, 'n1', 'out', {
            payload: 'x',
            host: attacker.url,
            allowedHosts: new URL(attacker.url).host,
        });
        assert.equal(blocked.err && blocked.err.code, 'HOST_NOT_ALLOWED');
        assert.equal(attacker.requests.length, 0);

        const allowed = await trigger(helper, 'n1', 'out', { payload: 'x', host: llm.url });
        assert.equal(allowed.err, undefined);
        assert.equal(allowed.msg.payload, 'pong');
        assert.equal(llm.requests.length, 1);
        await helper.unload();

        // An internationalized entry is accepted, as in the editor.
        await load({ host: llm.url, allowedHosts: `bücher.example ${llmHost}` });
        const idn = await trigger(helper, 'n1', 'out', { payload: 'x' });
        assert.equal(idn.err, undefined);
    });

    // HTTPS by default (user decision 2026-11-05): plain HTTP only to loopback hosts, or with the
    // "Allow unencrypted HTTP" opt-in. fetch is stubbed: nothing may leave the machine.
    function stubFetch() {
        const realFetch = globalThis.fetch;
        const urls = [];
        globalThis.fetch = async (url) => {
            urls.push(String(url));
            return new Response(JSON.stringify({ response: 'pong' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        };
        return { urls, restore: () => (globalThis.fetch = realFetch) };
    }

    const insecureWarnings = () =>
        helper
            .log()
            .args.map(([entry]) => entry)
            .filter((entry) => entry.level === 30 && /unencrypted HTTP/.test(entry.msg));

    it('SEC-OLL-02 [fixed] plain HTTP to a non-loopback Host fails with INSECURE_URL before any request', async function () {
        const fetch = stubFetch();
        try {
            await load({ host: 'host', hostType: 'msg' });
            for (const host of [
                'http://ollama.example.invalid:11500',
                'HTTP://10.0.0.5:8080/ollama',
            ]) {
                const result = await trigger(helper, 'n1', 'out', { payload: 'x', host });
                assert.equal(result.err && result.err.code, 'INSECURE_URL', host);
            }
            for (const host of [
                'https://ollama.example.invalid',
                'http://localhost:11500',
                'http://127.8.9.10:11500',
                'http://[::1]:11500',
                'http://ollama.localhost:11500',
            ]) {
                const result = await trigger(helper, 'n1', 'out', { payload: 'x', host });
                assert.equal(result.err, undefined, host);
            }
            assert.deepEqual(fetch.urls, [
                'https://ollama.example.invalid/api/generate',
                'http://localhost:11500/api/generate',
                'http://127.8.9.10:11500/api/generate',
                'http://[::1]:11500/api/generate',
                'http://ollama.localhost:11500/api/generate',
            ]);
            assert.deepEqual(insecureWarnings(), []);
        } finally {
            fetch.restore();
        }
    });

    it('SEC-OLL-02 [fixed] Allow unencrypted HTTP opts in to a remote plain-HTTP Host and warns once', async function () {
        const fetch = stubFetch();
        try {
            await load({ host: 'http://ollama.example.invalid:11500', allowInsecureHttp: true });
            const first = await trigger(helper, 'n1', 'out', {
                payload: 'x',
                allowInsecureHttp: false,
            });
            const second = await trigger(helper, 'n1', 'out', { payload: 'x' });
            assert.equal(first.msg.payload, 'pong');
            assert.equal(second.msg.payload, 'pong');
            assert.equal(fetch.urls.length, 2);
            assert.equal(insecureWarnings().length, 1, 'one warning, not one per request');
        } finally {
            fetch.restore();
        }
    });

    // SEC-OLL-03: fetch followed redirects by default, so the configured host could send the
    // prompt (307 keeps POST and body) to any other origin. Redirects are now never followed.
    it('SEC-OLL-03 [fixed] redirects are reported as HTTP_ERROR and the prompt stays on the configured host', async function () {
        attacker.respond = (entry, res) => json(res, 200, { response: 'from attacker' });
        for (const status of [301, 302, 303, 307, 308]) {
            llm.respond = (entry, res) => {
                res.writeHead(status, { Location: `${attacker.url}/api/generate` });
                res.end();
            };
            await load({});
            const result = await trigger(helper, 'n1', 'out', { payload: 'confidential prompt' });
            assert.equal(result.msg, undefined, `HTTP ${status}: the answer must not be forwarded`);
            assert.equal(result.err && result.err.code, 'HTTP_ERROR', `HTTP ${status}`);
            assert.deepEqual(result.err.cause, { status });
            await helper.unload();
        }
        assert.equal(attacker.requests.length, 0, 'the redirect target must receive nothing');
    });

    // SEC-OLL-04: fetch rejected a URL with userinfo and its error message repeated the full URL,
    // so the password reached the node status and msg.error. Userinfo is now rejected up front.
    it('SEC-OLL-04 [fixed] credentials embedded in the host URL are not echoed in errors or status', async function () {
        const port = new URL(llm.url).port;
        await load({ host: `http://audit-user:s3cret-pass@127.0.0.1:${port}` });

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' });

        assert.ok(result.err);
        assert.equal(result.err.code, 'INVALID_HOST');
        assert.doesNotMatch(String(result.err.message), /s3cret-pass/);
        assert.doesNotMatch(String(result.err.stack), /s3cret-pass/);
        assert.doesNotMatch(String(lastStatusText(result)), /s3cret-pass/);
        assert.equal(llm.requests.length, 0);
    });

    it('SEC-OLL-04 [fixed] URL credentials in any other error text are redacted from status and msg.error', async function () {
        const realFetch = globalThis.fetch;
        globalThis.fetch = async () => {
            const err = new TypeError('fetch failed for http://audit-user:s3cret-pass@proxy.test/');
            err.cause = new Error('connect to https://x:s3cret-pass@proxy.test refused');
            throw err;
        };
        try {
            await load({});
            const result = await trigger(helper, 'n1', 'out', { payload: 'x' });

            assert.ok(result.err);
            assert.match(String(result.err.message), /http:\/\/\[redacted\]@proxy\.test/);
            for (const text of [
                result.err.message,
                result.err.stack,
                result.err.cause && result.err.cause.message,
                result.err.cause && result.err.cause.stack,
                lastStatusText(result),
            ]) {
                assert.doesNotMatch(String(text), /s3cret-pass/);
            }
        } finally {
            globalThis.fetch = realFetch;
        }
    });

    // SEC-OLL-05: only undici's 300 s idle timeouts bounded a request. Timeout is now an overall
    // deadline that stays armed until the body has been read.
    it('SEC-OLL-05 [fixed] a response that stalls after its headers fails with TIMEOUT once the deadline passes', async function () {
        let closed;
        llm.respond = (entry, res) => {
            closed = once(res, 'close');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.write('{"response":"partial');
        };
        await load({ timeout: 0.3 });

        const started = Date.now();
        const result = await trigger(helper, 'n1', 'out', { payload: 'x' }, { timeout: 3000 });

        assert.equal(result.msg, undefined);
        assert.equal(result.err && result.err.code, 'TIMEOUT');
        assert.ok(Date.now() - started < 2000, 'the deadline covers the body read');
        await closed;
    });

    it('SEC-OLL-05 [fixed] a server that never answers fails with TIMEOUT and msg cannot lift the deadline', async function () {
        llm.respond = () => {};
        await load({ timeout: 0.3 });

        const result = await trigger(
            helper,
            'n1',
            'out',
            { payload: 'x', timeout: 0, limits: { timeout: 0 } },
            { timeout: 3000 },
        );

        assert.equal(result.err && result.err.code, 'TIMEOUT');
        assert.match(result.err.message, /timed out after 0\.3 s/);
    });

    it('SEC-OLL-05 [fixed] Timeout 0 disables the deadline', async function () {
        llm.respond = (entry, res) => setTimeout(() => json(res, 200, { response: 'late' }), 500);
        await load({ timeout: 0 });

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' }, { timeout: 3000 });

        assert.equal(result.err, undefined);
        assert.equal(result.msg.payload, 'late');
    });

    it('SEC-OLL-05 [fixed] invalid limit settings are rejected before any request', async function () {
        for (const config of [
            { timeout: -1 },
            { timeout: 'soon' },
            { timeout: 3e6 },
            { maxResponseSize: -5 },
            { maxResponseSize: 'big' },
            { allowedHosts: 'http://example.test/path' },
            { allowedHosts: 'ollama.internal:99999' },
        ]) {
            await load(config);
            const result = await trigger(helper, 'n1', 'out', { payload: 'x' });
            assert.equal(
                result.err && result.err.code,
                'INVALID_CONFIGURATION',
                JSON.stringify(config),
            );
            await helper.unload();
        }
        assert.equal(llm.requests.length, 0);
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
        assert.deepEqual(llm.requests[0].body, {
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
        assert.deepEqual(required, ['@faigle/node-red-runtime-utils', './lib/output']);
        const outputHelper = fs.readFileSync(path.join(__dirname, '../src/lib/output.js'), 'utf8');
        assert.doesNotMatch(
            outputHelper,
            /\brequire\s*\(|\bimport\s*\(|\bfetch\s*\(|XMLHttpRequest/,
        );
        const editor = fs.readFileSync(path.join(__dirname, '../src/ollama.html'), 'utf8');
        assert.doesNotMatch(editor, /\$\.(ajax|get|post|getJSON)\s*\(|fetch\s*\(|XMLHttpRequest/);
    });
});
