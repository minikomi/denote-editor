import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {createCommandRegistry, registerDemoCommands} from '../srv/static/js/editor-demo/commands.js';
import {orgSubsetSyntax} from '../srv/static/js/editor-demo/orgSubsetSyntax.js';
import {createStructureField} from '../srv/static/js/editor-demo/fields/structure.js';

const registry = createCommandRegistry();
registerDemoCommands(registry);

function createTestView(docText) {
    const extensions = [
        orgSubsetSyntax(),
        ...createStructureField(),
    ];
    let state = EditorState.create({doc: docText, extensions});
    return {
        get state() {
            return state;
        },
        dispatch(spec) {
            const transaction = state.update(spec);
            state = transaction.state;
        },
    };
}

function setCursorTo(view, needle) {
    const text = view.state.doc.toString();
    const index = text.indexOf(needle);
    if (index < 0) {
        throw new Error(`Missing snippet: ${needle}`);
    }
    view.dispatch({selection: {anchor: index}});
}

function runCommand(name, view) {
    const result = registry.run(name, {view});
    assert.ok(result, `Command ${name} failed`);
}

test('moving heading down swaps full subtree', () => {
    const doc = `* Alpha\nAlpha body\n** TODO Child\nchild notes\n* Beta\nBeta body\n`;
    const view = createTestView(doc);
    assert.ok(view.state.doc.lines > 0, 'state doc missing');
    setCursorTo(view, 'Alpha body');
    runCommand('demo.moveBlockDown', view);
    assert.equal(
        view.state.doc.toString().trimEnd(),
        `* Beta\nBeta body\n\n* Alpha\nAlpha body\n** TODO Child\nchild notes`.trimEnd()
    );
});

test('moving list item up carries nested children', () => {
    const doc = `* Tasks\n- first\n- second\n  - sub second\n- third\n`;
    const view = createTestView(doc);
    assert.ok(view.state.doc.length > 0, 'state doc missing');
    setCursorTo(view, 'third');
    runCommand('demo.moveBlockUp', view);
    assert.equal(
        view.state.doc.toString().trimEnd(),
        `* Tasks\n- first\n- third\n\n- second\n  - sub second`.trimEnd()
    );
});

test('heading cannot leave parent scope', () => {
    const doc = `* Root\n** Child\n* Next\n`;
    const view = createTestView(doc);
    const before = view.state.doc.toString();
    setCursorTo(view, 'Child');
    const moved = registry.run('demo.moveBlockDown', {view});
    assert.equal(moved, false);
    assert.equal(view.state.doc.toString(), before);
});
