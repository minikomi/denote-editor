import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {orgSubsetSyntax} from '../srv/static/js/editor-demo/orgSubsetSyntax.js';
import {createStructureField} from '../srv/static/js/editor-demo/fields/structure.js';
import {indentOrderedListItem, dedentOrderedListItem} from '../srv/static/js/editor-demo/keymap.js';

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

function setCursor(view, needle, offset = 0) {
    const index = view.state.doc.toString().indexOf(needle);
    if (index < 0) throw new Error(`Missing snippet: ${needle}`);
    view.dispatch({selection: {anchor: index + offset}});
}

test('indenting ordered item nests and renumbers siblings', () => {
    const doc = `1. Alpha\n2. Beta\n3. Gamma\n`;
    const view = createTestView(doc);
    setCursor(view, '2. Beta');
    const indented = indentOrderedListItem(view);
    assert.equal(indented, true);
    assert.equal(
        view.state.doc.toString(),
        `1. Alpha\n  1. Beta\n2. Gamma\n`
    );
});

test('dedenting ordered item restores numbering', () => {
    const doc = `1. Alpha\n  1. Beta\n2. Gamma\n`;
    const view = createTestView(doc);
    setCursor(view, '  1. Beta');
    const dedented = dedentOrderedListItem(view);
    assert.equal(dedented, true);
    assert.equal(
        view.state.doc.toString(),
        `1. Alpha\n2. Beta\n3. Gamma\n`
    );
});
