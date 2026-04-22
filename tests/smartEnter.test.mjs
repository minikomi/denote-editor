import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {orgSubsetSyntax} from '../srv/static/js/editor-demo/orgSubsetSyntax.js';
import {createStructureField} from '../srv/static/js/editor-demo/fields/structure.js';
import {smartEnterCommand} from '../srv/static/js/editor-demo/keymap.js';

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

function moveCursorTo(view, needle, offset = 0) {
    const index = view.state.doc.toString().indexOf(needle);
    if (index < 0) throw new Error(`Missing snippet: ${needle}`);
    const anchor = index + offset;
    view.dispatch({selection: {anchor}});
    return anchor;
}

test('smart enter continues table rows with blank template', () => {
    const doc = `| Name | Age |\n|------+-----|\n| Alice | 30 |\n`;
    const view = createTestView(doc);
    moveCursorTo(view, '| Alice | 30 |', '| Alice | 30 |'.length);
    const handled = smartEnterCommand(view);
    assert.equal(handled, true);
    assert.equal(
        view.state.doc.toString(),
        `| Name | Age |\n|------+-----|\n| Alice | 30 |\n|       |     |\n`
    );
});

test('smart enter exits empty table rows', () => {
    const doc = `| Name | Age |\n|------+-----|\n|       |     |\n`;
    const view = createTestView(doc);
    moveCursorTo(view, '|       |     |', 2);
    const handled = smartEnterCommand(view);
    assert.equal(handled, true);
    assert.equal(view.state.doc.toString(), `| Name | Age |\n|------+-----|\n\n`);
});

test('smart enter injects blank line inside block', () => {
    const doc = '#+BEGIN_SRC bash\n#+END_SRC\n';
    const view = createTestView(doc);
    moveCursorTo(view, '#+BEGIN_SRC bash', '#+BEGIN_SRC bash'.length);
    const handled = smartEnterCommand(view);
    assert.equal(handled, true);
    assert.equal(view.state.doc.toString(), '#+BEGIN_SRC bash\n\n#+END_SRC\n');
});

test('smart enter moves cursor below block end', () => {
    const doc = '#+BEGIN_SRC bash\ncode\n#+END_SRC';
    const view = createTestView(doc);
    moveCursorTo(view, '#+END_SRC', '#+END_SRC'.length);
    const handled = smartEnterCommand(view);
    assert.equal(handled, true);
    assert.equal(view.state.doc.toString(), '#+BEGIN_SRC bash\ncode\n#+END_SRC\n');
});
