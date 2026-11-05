'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const helper = require('node-red-node-test-helper');
const { trigger, lastStatusText, delay } = require('./helpers/harness');
const { startMock, stopMock, json, loadNode } = require('./helpers/ollama');

helper.init(require.resolve('node-red'));

// Runs against a loopback-only mock of the Ollama /api/generate endpoint; no external network.
describe('ollama node', function () {
    let mock;

    const load = (config, extraNodes) =>
        loadNode(helper, { host: mock.url, ...config }, extraNodes);

    before(async function () {
        mock = await startMock();
    });

    after(async function () {
        await stopMock(mock);
    });

    beforeEach(function (done) {
        mock.requests.length = 0;
        mock.respond = (entry, res) => json(res, 200, { response: 'pong' });
        helper.startServer(done);
    });

    afterEach(function (done) {
        helper.unload();
        helper.stopServer(done);
    });

    it('posts the templated prompt to /api/generate and writes the response', async function () {
        await load({ promptTemplate: 'Summarize:', outputProperty: 'answer' });

        const result = await trigger(
            helper,
            'n1',
            'out',
            { payload: 'hello', topic: 't' },
            { settleMs: 50 },
        );

        const [request] = mock.requests;
        assert.equal(mock.requests.length, 1);
        assert.equal(request.method, 'POST');
        assert.equal(request.url, '/api/generate');
        assert.match(request.headers['content-type'], /application\/json/);
        assert.deepEqual(request.body, {
            model: 'llama3',
            prompt: 'Summarize:\n\nhello',
            stream: false,
        });
        assert.equal(result.msg.answer, 'pong');
        assert.equal(result.msg.payload, 'hello');
        assert.equal(result.msg.topic, 't');
        assert.equal(lastStatusText(result), 'success');
        assert.deepEqual(result.extra, { outputs: 0, errors: 0 });
    });

    it('legacy: stringifies object input with String()', async function () {
        await load({});

        await trigger(helper, 'n1', 'out', { payload: { a: 1 } });

        assert.equal(mock.requests[0].body.prompt, '[object Object]');
    });

    for (const [body, expected] of [
        [{ response: '' }, ''],
        // legacy: a response without a "response" field writes undefined
        [{ done: true }, undefined],
    ]) {
        it(`writes ${JSON.stringify(expected)} for ${JSON.stringify(body)} as a successful result`, async function () {
            mock.respond = (entry, res) => json(res, 200, body);
            await load({ outputProperty: 'answer' });

            const result = await trigger(helper, 'n1', 'out', { payload: 'x', answer: 'old' });

            assert.equal(result.msg.answer, expected);
            assert.equal(lastStatusText(result), 'success');
        });
    }

    it('reports HTTP_ERROR with the status to the caller and Catch nodes and sends nothing', async function () {
        mock.respond = (entry, res) => json(res, 500, { error: 'boom' });
        await load({}, [
            { id: 'c1', type: 'catch', scope: null, uncaught: false, wires: [['caught']] },
            { id: 'caught', type: 'helper' },
        ]);
        const caught = new Promise((resolve) => helper.getNode('caught').on('input', resolve));

        const result = await trigger(
            helper,
            'n1',
            'out',
            { payload: 'x', _marker: 'm1' },
            { settleMs: 50 },
        );

        assert.equal(result.err.code, 'HTTP_ERROR');
        assert.equal(result.err.message, 'API error: Internal Server Error');
        assert.deepEqual(result.err.cause, { status: 500 });
        assert.equal(lastStatusText(result), 'API error: Internal Server Error');
        assert.deepEqual(result.extra, { outputs: 0, errors: 0 });
        const msg = await caught;
        assert.equal(msg._marker, 'm1');
        assert.equal(msg.error.code, 'HTTP_ERROR');
        assert.deepEqual(msg.error.cause, { status: 500 });
    });

    it('passes network errors through when the host refuses the connection', async function () {
        const closed = http.createServer();
        await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
        const refusedHost = `http://127.0.0.1:${closed.address().port}`;
        await new Promise((resolve) => closed.close(resolve));
        await load({ host: refusedHost });

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' }, { timeout: 3000 });

        assert.ok(result.err);
        assert.equal(result.err.code, undefined);
        assert.equal(lastStatusText(result), result.err.message);
    });

    it('legacy: malformed JSON from a 2xx response fails with the uncoded parse error', async function () {
        mock.respond = (entry, res) => json(res, 200, 'not json');
        await load({});

        const result = await trigger(helper, 'n1', 'out', { payload: 'x' }, { settleMs: 50 });

        assert.ok(result.err instanceof SyntaxError);
        assert.equal(result.err.code, undefined);
        assert.deepEqual(result.extra, { outputs: 0, errors: 0 });
    });

    it('reports HOST_MISSING and MODEL_MISSING without a request', async function () {
        await load({ host: '' });
        const noHost = await trigger(helper, 'n1', 'out', { payload: 'x' });
        assert.equal(noHost.err.code, 'HOST_MISSING');

        helper.unload();
        await load({ model: '' });
        const noModel = await trigger(helper, 'n1', 'out', { payload: 'x' });
        assert.equal(noModel.err.code, 'MODEL_MISSING');

        assert.equal(mock.requests.length, 0);
    });

    it('aborts an in-flight request on close and sends nothing', async function () {
        mock.respond = () => {};
        await load({});
        const outputs = [];
        const errors = [];
        helper.getNode('out').on('input', (msg) => outputs.push(msg));
        helper.getNode('n1').on('call:error', (call) => errors.push(call.args[0]));

        helper.getNode('n1').receive({ payload: 'slow' });
        for (let i = 0; i < 50 && mock.requests.length === 0; i++) await delay(10);
        assert.equal(mock.requests.length, 1);

        await helper.unload();
        for (let i = 0; i < 50 && !mock.requests[0].aborted; i++) await delay(10);

        assert.equal(mock.requests[0].aborted, true);
        await delay(50);
        assert.deepEqual(outputs, []);
        assert.deepEqual(errors, []);
    });

    it('does not send or report success when closed during the output write', async function () {
        await load({});
        const node = helper.getNode('n1');
        const writeOutput = node.setTypedProperty;
        let release;
        let writeStarted = false;
        const gate = new Promise((resolve) => (release = resolve));
        node.setTypedProperty = async (...args) => {
            writeStarted = true;
            await gate;
            return writeOutput.apply(node, args);
        };
        const sends = [];
        const errors = [];
        const statuses = [];
        node.on('call:send', (call) => sends.push(call.args[0]));
        node.on('call:error', (call) => errors.push(call.args[0]));
        node.on('call:status', (call) => statuses.push(call.args[0]));

        node.receive({ payload: 'x' });
        for (let i = 0; i < 100 && !writeStarted; i++) await delay(10);
        assert.equal(writeStarted, true);

        await helper.unload();
        const statusesAtClose = statuses.length;
        release();
        await delay(50);

        assert.deepEqual(sends, []);
        assert.deepEqual(errors, []);
        assert.equal(
            statuses.slice(statusesAtClose).some((status) => status.text === 'success'),
            false,
        );
    });
});
