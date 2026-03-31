const test = require('node:test');
const assert = require('node:assert');
const {EditorView} = require('@codemirror/view');
const {EditorState} = require('@codemirror/state');
const {createEditor} = require('../srv/static/js/editor-demo/createEditor.js');
const {createCommandRegistry, registerDemoCommands} = require('../srv/static/js/editor-demo/commands.js');
