'use strict';

const assert = require('node:assert/strict');
const helper = require('node-red-node-test-helper');
const { util } = require('@node-red/util');
const { ollamaNode, startMock, stopMock, json, loadNode, loadEditor } = require('./helpers/ollama');

helper.init(require.resolve('node-red'));

// The typed fields of the ollama node. T1 pins what the editor offers and checks that the runtime
// allows exactly those types, T3 evaluates every offered type, T4 rejects any other type before
// anything is evaluated or requested, and T5 pins the defaults of flows saved without type fields.

const VALUE = ['msg', 'flow', 'global', 'str', 'jsonata', 'env'];
const TARGET = ['msg', 'flow', 'global'];

// What the editor offers: the types in order, the selected default type, and the saved defaults
// of the value and of its type field.
const FIELDS = {
    host: { types: VALUE, default: 'str', value: 'http://localhost:11434', type: 'str' },
    model: { types: VALUE, default: 'str', value: 'llama3', type: 'str' },
    promptTemplate: { types: VALUE, default: 'str', value: '', type: 'str' },
    inputProperty: { types: VALUE, default: 'msg', value: 'payload', type: 'msg' },
    outputProperty: { types: TARGET, default: 'msg', value: 'payload', type: 'msg' },
};

describe('typed inputs', function () {
    describe('T1 editor pins and runtime parity', function () {
        const { definition, saved, prepare } = loadEditor();
        const { inputs } = prepare(saved);

        it('creates exactly the expected typed inputs', function () {
            assert.deepEqual(Object.keys(inputs).sort(), Object.keys(FIELDS).sort());
        });

        for (const [field, expected] of Object.entries(FIELDS)) {
            it(`${field}: offered types, defaults and runtime parity`, function () {
                assert.deepEqual(inputs[field].types, expected.types);
                assert.equal(inputs[field].default, expected.default);
                assert.equal(inputs[field].typeField, `#node-input-${field}Type`);
                assert.equal(definition.defaults[field].value, expected.value);
                assert.equal(definition.defaults[`${field}Type`].value, expected.type);
                assert.deepEqual([...ollamaNode.TYPES[field]].sort(), [...expected.types].sort());
            });
        }
    });

    describe('runtime', function () {
        this.timeout(10000);
        let mock;
        let realEvaluate;
        // Node-RED's evaluations of typed properties, by type, since the node was loaded.
        let evaluations = null;

        before(async function () {
            mock = await startMock();
            realEvaluate = util.evaluateNodeProperty;
            util.evaluateNodeProperty = function (value, type, ...rest) {
                if (evaluations) evaluations.push(type);
                return realEvaluate.call(this, value, type, ...rest);
            };
        });

        after(async function () {
            util.evaluateNodeProperty = realEvaluate;
            await stopMock(mock);
        });

        beforeEach(function (done) {
            mock.requests.length = 0;
            mock.respond = (entry, res) => json(res, 200, { response: 'pong' });
            helper.startServer(done);
        });

        afterEach(async function () {
            delete process.env.TYPED_29_VALUE;
            evaluations = null;
            await helper.unload();
            await new Promise((resolve) => helper.stopServer(resolve));
        });

        async function load(node, contextValue) {
            await loadNode(helper, { host: mock.url, ...node });
            const n1 = helper.getNode('n1');
            n1.context().flow.set('p', contextValue);
            n1.context().global.set('p', contextValue);
            evaluations = [];
            return n1;
        }

        function run(node, msg) {
            return new Promise((resolve) => {
                const timer = setTimeout(() => resolve({ timeout: true }), 1500);
                helper.getNode('out').once('input', (out) => {
                    clearTimeout(timer);
                    resolve({ msg: out });
                });
                node.once('call:error', (call) => {
                    clearTimeout(timer);
                    resolve({ err: call.args[0] });
                });
                node.receive(msg);
            });
        }

        // A configured value of each offered type that resolves to `value`, given msg.p, flow and
        // global p, and the environment variable.
        function representative(type, value) {
            process.env.TYPED_29_VALUE = value;
            return {
                msg: ['p', { p: value }],
                flow: ['p', {}],
                global: ['p', {}],
                str: [value, {}],
                jsonata: ['p', { p: value }],
                env: ['TYPED_29_VALUE', {}],
            }[type];
        }

        describe('T3 every offered type works', function () {
            for (const [field, sample] of Object.entries({
                host: null, // the mock's URL
                model: 'example-model',
                promptTemplate: 'Be concise.',
            })) {
                for (const type of VALUE) {
                    it(`${field} evaluates ${type} per message`, async function () {
                        const value = sample || mock.url;
                        const [configured, msg] = representative(type, value);
                        const n1 = await load(
                            {
                                [field]: configured,
                                [`${field}Type`]: type,
                                inputProperty: 'Hello',
                                inputPropertyType: 'str',
                            },
                            value,
                        );
                        const result = await run(n1, msg);
                        assert.equal(result.msg.payload, 'pong');
                        assert.equal(mock.requests.length, 1);
                        assert.equal(mock.requests[0].url, '/api/generate');
                        if (field === 'model') assert.equal(mock.requests[0].body.model, value);
                        if (field === 'promptTemplate')
                            assert.equal(mock.requests[0].body.prompt, value + '\n\nHello');
                    });
                }
            }

            for (const type of VALUE) {
                it(`inputProperty of type ${type} becomes the prompt`, async function () {
                    const [inputProperty, msg] = representative(type, 'hello');
                    const n1 = await load({ inputProperty, inputPropertyType: type }, 'hello');
                    const result = await run(n1, msg);
                    assert.equal(result.msg.payload, 'pong');
                    assert.equal(mock.requests.length, 1);
                    assert.equal(mock.requests[0].body.prompt, 'hello');
                    // The counter sees the node's own evaluation.
                    assert.ok(evaluations.includes(type), `evaluations: ${evaluations}`);
                });
            }

            for (const type of TARGET) {
                it(`outputProperty of type ${type} receives the response`, async function () {
                    const n1 = await load({
                        inputPropertyType: 'msg',
                        outputProperty: 'answer',
                        outputPropertyType: type,
                    });
                    const result = await run(n1, { payload: 'hello' });
                    const written =
                        type === 'msg' ? result.msg.answer : n1.context()[type].get('answer');
                    assert.equal(written, 'pong');
                    // The message is still forwarded, with its input untouched.
                    assert.equal(result.msg.payload, 'hello');
                });
            }
        });

        describe('T4 any other type fails before anything is evaluated or requested', function () {
            for (const field of ['host', 'model', 'promptTemplate']) {
                it(`${field} rejects an unsupported type before evaluation`, async function () {
                    const n1 = await load({ [field]: 'value', [`${field}Type`]: 'json' });
                    const result = await run(n1, { payload: 'hello' });
                    assert.equal(result.err.code, 'INVALID_CONFIGURATION');
                    assert.deepEqual(mock.requests, []);
                    assert.deepEqual(evaluations, []);
                });
            }

            for (const type of ['num', 'foo']) {
                it(`inputProperty of type ${type}`, async function () {
                    const n1 = await load({ inputPropertyType: type });
                    const result = await run(n1, { payload: 'hello' });
                    assert.equal(result.err.code, 'INVALID_CONFIGURATION');
                    assert.equal(result.err.message, `Input data type '${type}' is not supported`);
                    assert.deepEqual(mock.requests, []);
                    assert.deepEqual(evaluations, []);
                });
            }

            for (const type of ['str', 'foo']) {
                it(`outputProperty of type ${type} fails as invalid configuration before requesting`, async function () {
                    const n1 = await load({ inputPropertyType: 'msg', outputPropertyType: type });
                    const result = await run(n1, { payload: 'hello' });
                    assert.equal(result.err.code, 'INVALID_CONFIGURATION');
                    assert.match(
                        result.err.message,
                        /Target must be a msg, flow or global property/,
                    );
                    assert.deepEqual(mock.requests, []);
                    assert.deepEqual(evaluations, []);
                });
            }
        });

        describe('T5 flows saved without the type fields', function () {
            it('reads msg.payload and writes msg.payload', async function () {
                const n1 = await load({});
                const result = await run(n1, { payload: 'legacy' });
                assert.equal(mock.requests[0].body.prompt, 'legacy');
                assert.equal(result.msg.payload, 'pong');
            });
        });
    });
});
