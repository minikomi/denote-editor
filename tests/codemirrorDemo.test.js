import test from 'node:test';
import assert from 'node:assert';
import {EditorView} from '@codemirror/view';
import {EditorState} from '@codemirror/state';
import {createCommandRegistry, registerDemoCommands} from '../srv/static/js/editor-demo/commands.js';
import {createEditor} from '../srv/static/js/editor-demo/createEditor.js';

