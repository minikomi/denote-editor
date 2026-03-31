import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {codeFolding} from '@codemirror/language';
import {createCommandRegistry, registerDemoCommands} from '../srv/static/js/editor-demo/commands.js';
import {orgSubsetSyntax} from '../srv/static/js/editor-demo/orgSubsetSyntax.js';
import {createStructureField} from '../srv/static/js/editor-demo/fields/structure.js';
import {createFoldState, getFoldCycleMode} from '../srv/static/js/editor-demo/fields/foldState.js';
import {foldState as cmFoldState} from '../srv/static/js/editor-demo/deps.js';

const registry = createCommandRegistry();
registerDemoCommands(registry);

function createTestView(docText) {
    const extensions = [
        orgSubsetSyntax(),
        codeFolding(),
        ...createStructureField(),
        ...createFoldState(),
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

function countFolds(state) {
    const field = state.field(cmFoldState, false);
    if (!field) return 0;
    let count = 0;
    field.between(0, state.doc.length, () => {
        count += 1;
    });
    return count;
}

test('global fold cycle rotates level 1 -> level 2 -> open', () => {
    const doc = `* Alpha\nalpha body\n** Beta\nbeta body\n*** Gamma\ngamma body\n** Delta\ndelta body\n* Second\n** Child\nchild body\n`;
    const view = createTestView(doc);
    assert.equal(getFoldCycleMode(view.state), 'open');

    const first = registry.run('demo.cycleFold', {view});
    assert.equal(first, true);
    assert.equal(getFoldCycleMode(view.state), 'level1');
    assert.equal(countFolds(view.state), 2, 'folded both level 1 headings');

    const second = registry.run('demo.cycleFold', {view});
    assert.equal(second, true);
    assert.equal(getFoldCycleMode(view.state), 'level2');
    assert.equal(countFolds(view.state), 3, 'folded all level 2 headings');

    const third = registry.run('demo.cycleFold', {view});
    assert.equal(third, true);
    assert.equal(getFoldCycleMode(view.state), 'open');
    assert.equal(countFolds(view.state), 0, 'all folds cleared');
});
