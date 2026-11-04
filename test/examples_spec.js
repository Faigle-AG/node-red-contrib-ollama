'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const helper = require('node-red-node-test-helper');
const { exampleFiles, readExample, loadExample } = require('./helpers/examples');

helper.init(require.resolve('node-red'));

describe('published Ollama examples with a disposable HTTP mock', function () {
    let server, url, requests;
    beforeEach(async function () {
        requests = [];
        server = http.createServer(async (req, res) => {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            requests.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks)) });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ response: 'Example answer' }));
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}`;
        await new Promise((resolve) => helper.startServer(resolve));
    });
    afterEach(async function () {
        await helper.unload();
        await new Promise((resolve) => helper.stopServer(resolve));
        await new Promise((resolve) => server.close(resolve));
    });
    for (const file of exampleFiles()) {
        it(path.basename(file), async function () {
            const flow = readExample(file);
            flow.find((n) => n.type === 'ollama').host = url;
            const { click } = await loadExample(flow, [require('../src/ollama')]);
            const [{ value }] = await click(flow.find((n) => n.type === 'inject').id);
            assert.equal(value, 'Example answer');
            assert.equal(requests.length, 1);
            assert.equal(requests[0].url, '/api/generate');
            assert.equal(requests[0].body.model, 'llama3.2');
            assert.equal(requests[0].body.stream, false);
            assert.match(requests[0].body.prompt, /^Answer in one short sentence\.\n\n/);
            assert.match(requests[0].body.prompt, /Node-RED|message queues/);
        });
    }
});
