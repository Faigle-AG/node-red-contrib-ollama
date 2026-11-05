'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Topic colour from the shared palette: LLM & AI Models, local (Soft Periwinkle).
const EDITORS = [{ file: 'ollama.html', type: 'ollama', color: '#9FA8DA' }];

// Evaluates the editor's registration scripts against a minimal RED stub and returns
// the registered definitions by type.
function loadDefinitions(html) {
    const registered = new Map();
    const anything = () =>
        new Proxy(function () {}, { get: () => anything(), apply: () => anything() });
    const RED = {
        nodes: { registerType: (type, definition) => registered.set(type, definition) },
        validators: anything(),
        _: (key) => key,
    };
    const scripts = [...html.matchAll(/<script type="text\/javascript">([\s\S]*?)<\/script>/g)];
    for (const [, source] of scripts) vm.runInNewContext(source, { RED, $: anything() });
    return registered;
}

describe('ollama editor', function () {
    for (const editor of EDITORS) {
        describe(editor.file, function () {
            const html = fs.readFileSync(path.join(__dirname, '../src', editor.file), 'utf8');

            it(`registers ${editor.type} with the local LLM colour`, function () {
                const definition = loadDefinitions(html).get(editor.type);
                assert.ok(definition, `${editor.type} is registered`);
                assert.equal(definition.color, editor.color);
                assert.equal(definition.category, 'ai processing');
            });

            it('uses the shared editor.css and .faigle-node-editor wrapper', function () {
                assert.match(
                    html,
                    /href="resources\/@faigle\/node-red-runtime-utils\/editor\.css"/,
                );
                assert.match(html, /class="faigle-node-editor"/);
                assert.doesNotMatch(html, /<style|input-width-70/);
            });
        });
    }

    describe('ollama.html security options', function () {
        const html = fs.readFileSync(path.join(__dirname, '../src/ollama.html'), 'utf8');
        const { defaults } = loadDefinitions(html).get('ollama');

        it('SEC-OLL-01/05 [fixed] offers Timeout and Max response with generous defaults; blank or 0 is valid', function () {
            assert.equal(defaults.timeout.value, 300);
            assert.equal(defaults.maxResponseSize.value, 16);
            for (const field of ['timeout', 'maxResponseSize']) {
                for (const valid of ['', '0', '0.5', '300', 64]) {
                    assert.equal(defaults[field].validate(valid), true, `${field} ${valid}`);
                }
                for (const invalid of ['-1', 'abc', 'Infinity']) {
                    assert.equal(defaults[field].validate(invalid), false, `${field} ${invalid}`);
                }
            }
            assert.equal(defaults.timeout.validate('2147484'), false);
            assert.match(html, /id="node-input-timeout"/);
            assert.match(html, /id="node-input-maxResponseSize"/);
        });

        it('SEC-OLL-02 [fixed] offers Allowed hosts, warns about a runtime Host and documents both', function () {
            assert.equal(defaults.allowedHosts.value, '');
            for (const valid of [
                '',
                'localhost',
                'localhost:11434, ollama.internal',
                '[::1]:8080',
            ]) {
                assert.equal(defaults.allowedHosts.validate(valid), true, valid);
            }
            for (const invalid of ['http://localhost', 'host/path', 'a@b', 'host?x']) {
                assert.equal(defaults.allowedHosts.validate(invalid), false, invalid);
            }
            assert.match(html, /id="node-input-allowedHosts"/);
            assert.match(html, /id="ollama-host-warning"[\s\S]*?a message can choose the server/);
            const help = html.slice(html.indexOf('data-help-name="ollama"'));
            assert.match(help, /\*\*Warning:\*\* with a `msg`, `flow`, `global` or `jsonata` Host/);
            for (const code of [
                'INVALID_HOST',
                'HOST_NOT_ALLOWED',
                'TIMEOUT',
                'RESPONSE_TOO_LARGE',
            ]) {
                assert.match(help, new RegExp(`\`${code}\``), code);
            }
        });
    });
});
