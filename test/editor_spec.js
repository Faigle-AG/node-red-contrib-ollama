'use strict';

const assert = require('node:assert/strict');
const { loadEditor } = require('./helpers/ollama');

describe('ollama editor', function () {
    const { html, registered, definition, saved, prepare } = loadEditor();
    const { defaults } = definition;
    const template = html.match(
        /<script type="text\/html" data-template-name="ollama">([\s\S]*?)<\/script>/,
    )[1];
    const split = template.indexOf('<div id="node-advanced"');
    const main = template.slice(0, split);
    const advanced = template.slice(split);
    const help = html.slice(html.indexOf('data-help-name="ollama"'));
    const ids = (text) => Array.from(text.matchAll(/id="(node-input-[^"]+)"/g), (m) => m[1]);

    // The dialog before the security review (commit 27d5e7a), in order.
    const BASELINE_FIELDS = [
        'node-input-name',
        'node-input-host',
        'node-input-hostType',
        'node-input-model',
        'node-input-modelType',
        'node-input-promptTemplate',
        'node-input-promptTemplateType',
        'node-input-inputProperty',
        'node-input-inputPropertyType',
        'node-input-outputProperty',
        'node-input-outputPropertyType',
    ];
    const ADVANCED = {
        timeout: 300,
        maxResponseSize: 16,
        allowedHosts: '',
        allowInsecureHttp: false,
    };

    // Runs oneditprepare with the given saved values and returns whether Advanced was opened.
    function advancedOpened(values) {
        const { toggles } = prepare(values);
        assert.equal(toggles.length, 1);
        return toggles[0];
    }

    it('registers ollama with the local LLM colour, shared editor.css and wrapper', function () {
        assert.deepEqual([...registered.keys()], ['ollama']);
        // Shared palette: LLM & AI Models, local (Soft Periwinkle).
        assert.equal(definition.color, '#9FA8DA');
        assert.equal(definition.category, 'ai processing');
        assert.match(html, /href="resources\/@faigle\/node-red-runtime-utils\/editor\.css"/);
        assert.match(html, /class="faigle-node-editor"/);
        assert.doesNotMatch(html, /<style|input-width-70/);
    });

    it('keeps the main dialog fields of the baseline and adds no warning rows', function () {
        assert.deepEqual(ids(main), BASELINE_FIELDS);
        assert.doesNotMatch(main, /form-tips|Warning|warning/);
        assert.match(main, /id="node-advanced-toggle"[\s\S]*?Advanced/);
        assert.doesNotMatch(advanced, /Warning|warning/);
    });

    it('puts every new option into the collapsed Advanced section with its default', function () {
        assert.match(template, /<div id="node-advanced" style="display: none">/);
        assert.deepEqual(
            ids(advanced),
            Object.keys(ADVANCED).map((name) => `node-input-${name}`),
        );
        for (const [name, value] of Object.entries(ADVANCED)) {
            assert.equal(defaults[name].value, value, name);
        }
        assert.match(advanced, /type="checkbox" id="node-input-allowInsecureHttp"/);
    });

    it('opens Advanced only when an advanced value differs from its default', function () {
        assert.equal(advancedOpened(saved), false, 'new node');
        assert.equal(advancedOpened({ host: 'http://localhost:11434' }), false, 'legacy node');
        assert.equal(advancedOpened({ ...saved, timeout: '300' }), false);
        for (const changed of [
            { timeout: 60 },
            { maxResponseSize: 0 },
            { allowedHosts: 'localhost' },
            { allowInsecureHttp: true },
        ]) {
            assert.equal(advancedOpened({ ...saved, ...changed }), true, JSON.stringify(changed));
        }
    });

    it('SEC-OLL-01/05 [fixed] validates Timeout and Max response; blank or 0 is valid', function () {
        for (const field of ['timeout', 'maxResponseSize']) {
            for (const valid of ['', '0', '0.5', '300', 64]) {
                assert.equal(defaults[field].validate(valid), true, `${field} ${valid}`);
            }
            for (const invalid of ['-1', 'abc', 'Infinity']) {
                assert.equal(defaults[field].validate(invalid), false, `${field} ${invalid}`);
            }
        }
        assert.equal(defaults.timeout.validate('2147484'), false);
    });

    it('SEC-OLL-02 [fixed] validates Allowed hosts with the runtime rule', function () {
        for (const valid of [
            '',
            'localhost',
            'localhost:11434, ollama.internal',
            '[::1]:8080',
            'bücher.example',
        ]) {
            assert.equal(defaults.allowedHosts.validate(valid), true, valid);
        }
        for (const invalid of [
            'http://localhost',
            'host/path',
            'a@b',
            'host?x',
            'ollama.internal:99999',
            'bad host:1:2',
        ]) {
            assert.equal(defaults.allowedHosts.validate(invalid), false, invalid);
        }
    });

    it('restores the baseline help and adds one Advanced section with the key warnings', function () {
        const headings = Array.from(help.matchAll(/^### (.+)$/gm), (m) => m[1]);
        assert.deepEqual(headings, ['Properties', 'Errors', 'Advanced']);
        const section = help.slice(help.indexOf('### Advanced'));
        for (const text of [
            'Timeout (s)',
            'Max response (MiB)',
            'Allowed hosts',
            'Allow unencrypted HTTP',
            '`INSECURE_URL`',
            '`HOST_NOT_ALLOWED`',
            '`TIMEOUT`',
            '`RESPONSE_TOO_LARGE`',
            '`INVALID_HOST`',
        ]) {
            assert.ok(section.includes(text), text);
        }
        assert.match(section, /\*\*Warning:\*\* with a `msg`, `flow`, `global` or `jsonata` Host/);
    });
});
