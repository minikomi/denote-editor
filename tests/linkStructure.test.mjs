import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {orgSubsetSyntax} from '../srv/static/js/editor-demo/orgSubsetSyntax.js';
import {createStructureField, getLinkAtPos} from '../srv/static/js/editor-demo/fields/structure.js';

function createState(doc) {
    return EditorState.create({
        doc,
        extensions: [orgSubsetSyntax(), ...createStructureField()],
    });
}

test('link metadata is captured for inline links', () => {
    const doc = '- text [[file:foo][desc]] end';
    const state = createState(doc);
    const cursor = doc.indexOf('[[file');
    const link = getLinkAtPos(state, cursor + 2);
    assert.ok(link, 'link entry missing');
    assert.equal(link.url, 'file:foo');
    assert.equal(link.description, 'desc');
});
