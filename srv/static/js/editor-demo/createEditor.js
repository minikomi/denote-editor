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
import {createFoldState} from "./fields/foldState.js";
import {createAsyncOpsField} from "./fields/asyncOps.js";
import {createPlaceholdersField} from "./fields/placeholders.js";
import {createStructureField} from "./fields/structure.js";

const baseTheme = EditorView.theme({
    "&": {
        backgroundColor: "#0f172a",
        color: "#cbd5f5",
    },
    ".cm-content": {
        padding: "24px",
        fontFamily: "'JetBrains Mono', 'SFMono-Regular', Menlo, Monaco, Consolas, monospace",
        fontSize: "0.95rem",
        lineHeight: "1.45",
    },
    ".cm-activeLine": {
        backgroundColor: "rgba(59, 130, 246, 0.18)",
    },
    ".cm-gutters": {
        background: "#1e293b",
        color: "#a5b4fc",
        border: "none",
    },
}, {dark: true});

export function createEditor({doc, parent, registry, onStats, onStructure}) {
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

    const extensions = [
        baseTheme,
        history(),
        indentOnInput(),
        orgSubsetSyntax(),
        ...createDemoKeymap(registry),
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
            }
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

    return {
        view,
        reset(newDoc) {
            view.setState(buildState(newDoc));
            updateStats(view);
        },
        destroy() {
            view.destroy();
        },
    };
}
