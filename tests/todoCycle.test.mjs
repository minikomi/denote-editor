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

test('todo cycle updates every selected line and skips org directives', () => {
    const doc = `* TODO A
* DONE B
* C
- [ ] check
- [X] done
- plain
text
#+begin_src js

`;
    const view = createTestView(doc);
    view.dispatch({selection: {anchor: 0, head: view.state.doc.length}});

    const changed = registry.run('demo.cycleTodo', {view});
    assert.equal(changed, true);
    assert.equal(
        view.state.doc.toString(),
        `* DONE A
* B
* TODO C
- [X] check
- done
- [ ] plain
- [ ] text
#+begin_src js

`
    );
});

test('todo cycle works on a single cursor line', () => {
    const doc = `* TODO Task
* Next
`;
    const view = createTestView(doc);
    view.dispatch({selection: {anchor: 2}});

    const changed = registry.run('demo.cycleTodo', {view});
    assert.equal(changed, true);
    assert.equal(
        view.state.doc.toString(),
        `* DONE Task
* Next
`
    );
});
