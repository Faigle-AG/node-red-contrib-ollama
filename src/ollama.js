// The types each typed field offers in the editor (Phase 2.9). A configured type outside these
// fails clearly before anything is evaluated or requested.
const TYPES = {
    host: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    model: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    promptTemplate: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    inputProperty: ['msg', 'flow', 'global', 'str', 'jsonata', 'env'],
    outputProperty: ['msg', 'flow', 'global'],
};

module.exports = function (RED) {
    const { extendNode } = require('@faigle/node-red-runtime-utils')(RED);

    function createError(message, code, cause) {
        const err = new Error(message);
        err.code = code;
        if (cause) err.cause = cause;
        return err;
    }

    function OllamaNode(config) {
        RED.nodes.createNode(this, config);
        this.name = config.name;
        this.host = config.host;
        this.hostType = config.hostType || 'str';
        this.model = config.model;
        this.modelType = config.modelType || 'str';
        this.promptTemplate = config.promptTemplate;
        this.promptTemplateType = config.promptTemplateType || 'str';
        this.inputProperty = config.inputProperty;
        this.inputPropertyType = config.inputPropertyType || 'msg';
        this.outputProperty = config.outputProperty;
        this.outputPropertyType = config.outputPropertyType || 'msg';

        var node = this;

        extendNode(node);

        // Requests still running when the node closes are aborted and never send.
        const pending = new Set();
        let closing = false;

        node.on('close', function () {
            closing = true;
            for (const controller of pending) controller.abort();
            node.status.clear();
        });

        node.on('input', async function (msg, send, done) {
            send = send || node.send.bind(node);
            if (closing) {
                if (done) done();
                return;
            }

            const controller = new AbortController();
            pending.add(controller);

            try {
                if (!node.host) throw createError('Ollama host is missing', 'HOST_MISSING');
                if (!node.model) throw createError('Ollama model is missing', 'MODEL_MISSING');
                for (const field of ['host', 'model', 'promptTemplate']) {
                    if (
                        (field !== 'promptTemplate' || node[field]) &&
                        !TYPES[field].includes(node[`${field}Type`])
                    ) {
                        throw createError(
                            `Unsupported ${field} type: ${node[`${field}Type`]}`,
                            'INVALID_CONFIGURATION',
                        );
                    }
                }
                if (!TYPES.inputProperty.includes(node.inputPropertyType)) {
                    throw createError(
                        `Input data type '${node.inputPropertyType}' is not supported`,
                        'INVALID_CONFIGURATION',
                    );
                }
                if (!TYPES.outputProperty.includes(node.outputPropertyType)) {
                    throw new Error(`Unsupported target property type: ${node.outputPropertyType}`);
                }

                node.status.processing('requesting...');

                const inputData = await node.getTypedProperty(
                    node.inputProperty,
                    node.inputPropertyType,
                    msg,
                );

                const host = await node.getTypedProperty(node.host, node.hostType, msg);
                const model = await node.getTypedProperty(node.model, node.modelType, msg);
                const instructions = node.promptTemplate
                    ? await node.getTypedProperty(node.promptTemplate, node.promptTemplateType, msg)
                    : '';
                if (closing) {
                    if (done) done();
                    return;
                }
                if (typeof host !== 'string' || !host.trim())
                    throw createError('Ollama host is missing', 'HOST_MISSING');
                if (typeof model !== 'string' || !model.trim())
                    throw createError('Ollama model is missing', 'MODEL_MISSING');
                const finalPrompt = instructions
                    ? `${instructions}\n\n${inputData}`
                    : String(inputData);

                const response = await fetch(`${host.replace(/\/+$/, '')}/api/generate`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        model,
                        prompt: finalPrompt,
                        stream: false,
                    }),
                    signal: controller.signal,
                });

                if (!response.ok) {
                    throw createError(`API error: ${response.statusText}`, 'HTTP_ERROR', {
                        status: response.status,
                    });
                }

                const data = await response.json();
                if (closing) {
                    if (done) done();
                    return;
                }

                await node.setTypedProperty(
                    node.outputProperty,
                    node.outputPropertyType,
                    msg,
                    data.response,
                );
                if (closing) {
                    if (done) done();
                    return;
                }

                node.status.succeeded('success');

                send(msg);

                if (done) done();
            } catch (err) {
                if (closing) {
                    if (done) done();
                    return;
                }

                node.status.failed(err.message || 'error');

                if (done) {
                    done(err);
                } else {
                    node.error(err, msg);
                }
            } finally {
                pending.delete(controller);
            }
        });
    }

    RED.nodes.registerType('ollama', OllamaNode);
};

module.exports.TYPES = TYPES;
