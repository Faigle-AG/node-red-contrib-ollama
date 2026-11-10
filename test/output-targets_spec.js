'use strict';

const assert = require('node:assert/strict');
const helper = require('node-red-node-test-helper');
const { trigger } = require('./helpers/harness');
const { startMock, stopMock, json, loadNode } = require('./helpers/ollama');

helper.init(require.resolve('node-red'));

describe('findings: optional Ollama target', function () {
    let mock;
    before(async function () {
        mock = await startMock();
    });
    after(async function () {
        await stopMock(mock);
    });
    beforeEach(function (done) {
        mock.requests.length = 0;
        mock.respond = (_entry, res) => json(res, 200, { response: 'synthetic answer' });
        helper.startServer(done);
    });
    afterEach(async function () {
        await helper.unload();
        await new Promise((resolve) => helper.stopServer(resolve));
    });
    for (const outputProperty of [undefined, '', '  ', null]) {
        it(`${String(outputProperty)} target performs the request without writing output data`, async function () {
            await loadNode(helper, {
                host: mock.url,
                outputProperty,
                outputPropertyType: 'unused-invalid-type',
            });
            helper.getNode('n1').setTypedProperty = async () =>
                assert.fail('disabled output must not call the setter');
            const result = await trigger(helper, 'n1', 'out', {
                payload: 'keep',
                other: { keep: true },
            });
            assert.ifError(result.err);
            assert.equal(result.msg.payload, 'keep');
            assert.deepEqual(result.msg.other, { keep: true });
            assert.equal(mock.requests.length, 1);
        });
    }
    for (const type of ['msg', 'flow', 'global']) {
        it(`writes the answer only to nested ${type}`, async function () {
            await loadNode(helper, {
                host: mock.url,
                outputProperty: 'answers.ollama',
                outputPropertyType: type,
            });
            const result = await trigger(helper, 'n1', 'out', { payload: 'keep' });
            assert.ifError(result.err);
            assert.equal(result.msg.payload, 'keep');
            const output =
                type === 'msg'
                    ? result.msg.answers.ollama
                    : helper.getNode('n1').context()[type].get('answers.ollama');
            assert.equal(output, 'synthetic answer');
            if (type !== 'msg') assert.equal(result.msg.answers, undefined);
            assert.equal(mock.requests.length, 1);
        });
    }
    it('rejects an active invalid target before requesting', async function () {
        await loadNode(helper, {
            host: mock.url,
            outputProperty: 'answer',
            outputPropertyType: 'str',
        });
        const result = await trigger(helper, 'n1', 'out', { payload: 'keep' });
        assert.equal(result.err.code, 'INVALID_CONFIGURATION');
        assert.equal(mock.requests.length, 0);
    });
});
