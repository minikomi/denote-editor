import {
    EditorState,
    EditorView,
    history,
    indentOnInput,
} from "./deps.js";
import {orgSubsetSyntax} from "./orgSubsetSyntax.js";
import {createDemoKeymap} from "./keymap.js";
import {createGestureLogger} from "./gestures.js";
import {createDemoDecorations} from "./decorations.js";
import {createDemoGutters} from "./gutters.js";
import {createFoldState, getFoldCycleMode} from "./fields/foldState.js";
import {createAsyncOpsField} from "./fields/asyncOps.js";
import {createPlaceholdersField} from "./fields/placeholders.js";
import {createStructureField} from "./fields/structure.js";
import {createCommaShortcuts} from "./input/commaShortcuts.js";

// Mobile-friendly text input attributes for Android/iOS keyboards.
// CodeMirror 6 defaults `cm-content` to spellcheck="false", autocorrect="off",
// autocapitalize="off", which disables Gboard/SwiftKey autocorrect, swipe typing,
// and sentence capitalization. These overrides enable native prose typing.
const mobileContentAttributes = EditorView.contentAttributes.of({
    spellcheck: "true",
    autocorrect: "on",
    autocapitalize: "sentences",
    inputmode: "text",
    autocomplete: "on",
    "data-gramm": "false",
    "data-gramm_editor": "false",
    "data-enable-grammarly": "false",
});

const mobileEditorAttributes = EditorView.editorAttributes.of({
    spellcheck: "true",
    autocorrect: "on",
    autocapitalize: "sentences",
});

const baseTheme = EditorView.theme({
    "&": {
        backgroundColor: "#f5f3e8",
        color: "#26221e",
        fontFamily: "'Iosevka SS14 Web', 'SF Mono', 'Menlo', monospace",
    },
    ".cm-content": {
        padding: "20px 16px",
        fontFamily: "inherit",
        fontSize: "15px",
        fontWeight: "600",
        lineHeight: "1.7",
    },
    ".cm-scroller": {
        fontFamily: "inherit",
        backgroundColor: "#f5f3e8",
        overflow: "auto",
    },
    ".cm-lineNumbers": {
        fontFamily: "inherit",
    },
    ".cm-activeLine": {
        backgroundColor: "rgba(96, 93, 86, 0.12)",
    },
    ".cm-gutters": {
        background: "#f5f3e8",
        color: "#8a8577",
        border: "none",
        position: "sticky",
        right: "0",
        zIndex: "4",
        borderLeft: "1px solid #e3ddcf",
        flex: "0 0 auto",
        order: "2",
    },
    ".cm-foldGutter .cm-gutterElement": {
        color: "#9f9884",
        fontFamily: "ui-monospace, Menlo, Monaco, 'SF Mono', monospace",
        fontWeight: "700",
    },
    ".cm-foldMarker": {
        display: "inline-block",
        width: "1ch",
        textAlign: "center",
        lineHeight: "1",
    },
}, {dark: false});

export function createEditor({
    doc,
    parent,
    registry,
    onStats,
    onStructure,
    onFoldModeChange,
    onRequestTableEditor,
    onDocChange,
    onSelectionChange,
}) {
    const updateStats = (view) => {
        if (!onStats) return;
        const cursor = view.state.selection.main.head;
        const line = view.state.doc.lineAt(cursor);
        onStats({
            lines: view.state.doc.lines,
            cursorLine: line.number,
            cursorColumn: cursor - line.from + 1,
        });
    };
    const notifyStructure = (state) => {
        if (!onStructure) return;
        onStructure(state);
    };
    let lastFoldMode = null;
    const notifyFoldMode = (state) => {
        if (!onFoldModeChange) return;
        const mode = getFoldCycleMode(state);
        if (mode === lastFoldMode) return;
        lastFoldMode = mode;
        onFoldModeChange(mode);
    };

    const notifyDocChange = (update) => {
        if (!onDocChange) return;
        onDocChange(update);
    };

    const notifySelectionChange = (state) => {
        if (!onSelectionChange) return;
        onSelectionChange(state);
    };

    const extensions = [
        baseTheme,
        history(),
        indentOnInput(),
        mobileContentAttributes,
        mobileEditorAttributes,
        orgSubsetSyntax(),
        ...createDemoKeymap(registry),
        ...createCommaShortcuts(registry, {openTableEditor: onRequestTableEditor}),
        ...createGestureLogger(),
        EditorView.lineWrapping,
        ...createDemoGutters(),
        ...createFoldState(),
        ...createAsyncOpsField(),
        ...createPlaceholdersField(),
        ...createStructureField(),
        ...createDemoDecorations(),
        EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) {
                updateStats(update.view);
            }
            if (update.docChanged) {
                notifyStructure(update.state);
                notifyDocChange(update);
            }
            if (update.selectionSet) {
                notifySelectionChange(update.state);
            }
            notifyFoldMode(update.state);
        }),
    ];

    const buildState = (text) => EditorState.create({
        doc: text,
        extensions,
    });

    const view = new EditorView({
        state: buildState(doc),
        parent,
    });
    updateStats(view);
    notifyStructure(view.state);
    notifyFoldMode(view.state);
    notifySelectionChange(view.state);

    return {
        view,
        reset(newDoc) {
            view.setState(buildState(newDoc));
            updateStats(view);
            notifyStructure(view.state);
            notifyFoldMode(view.state);
        },
        destroy() {
            view.destroy();
        },
    };
}
