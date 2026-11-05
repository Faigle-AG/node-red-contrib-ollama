'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const helper = require('node-red-node-test-helper');
const { exampleFiles, readExample, loadExample } = require('./helpers/examples');
const { ollamaNode, startMock, stopMock, json } = require('./helpers/ollama');

helper.init(require.resolve('node-red'));

describe('published Ollama examples with a disposable HTTP mock', function () {
    let mock;
    beforeEach(async function () {
        mock = await startMock();
        mock.respond = (entry, res) => json(res, 200, { response: 'Example answer' });
        await new Promise((resolve) => helper.startServer(resolve));
    });
    afterEach(async function () {
        await helper.unload();
        await new Promise((resolve) => helper.stopServer(resolve));
        await stopMock(mock);
    });
    for (const file of exampleFiles()) {
        it(path.basename(file), async function () {
            const flow = readExample(file);
            flow.find((n) => n.type === 'ollama').host = mock.url;
            const { click } = await loadExample(flow, [ollamaNode]);
            const [{ value }] = await click(flow.find((n) => n.type === 'inject').id);
            assert.equal(value, 'Example answer');
            assert.equal(mock.requests.length, 1);
            const [{ url, body }] = mock.requests;
            assert.equal(url, '/api/generate');
            assert.equal(body.model, 'llama3.2');
            assert.equal(body.stream, false);
            assert.match(body.prompt, /^Answer in one short sentence\.\n\n/);
            assert.match(body.prompt, /Node-RED|message queues/);
        });
    }
});
