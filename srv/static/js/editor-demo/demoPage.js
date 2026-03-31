import {createEditor} from "./createEditor.js";
import {createCommandRegistry, registerDemoCommands} from "./commands.js";
import {getLineStructure, getStructureSnapshot} from "./fields/structure.js";
import {FoldCycleModes} from "./fields/foldState.js";
import {createTableEditorModal} from "./tableEditor.js";

const dataScript = document.getElementById("codemirror-demo-doc");
let sampleDoc = {body: "* Demo"};
if (dataScript?.textContent) {
    try {
        sampleDoc = JSON.parse(dataScript.textContent);
    } catch (err) {
        console.warn("Unable to parse demo document", err);
    }
}
const initialDoc = sampleDoc.body ?? "";

const mount = document.getElementById("codemirror-demo-editor");
if (!mount) {
    throw new Error("Missing editor mount");
}

const statsElement = document.getElementById("demo-stats");
const updateStats = ({lines, cursorLine, cursorColumn}) => {
    if (!statsElement) return;
    statsElement.textContent = `${lines} lines • L${cursorLine} C${cursorColumn}`;
};
const structureElement = document.getElementById("structure-dump");
const cursorElement = document.getElementById("cursor-structure");
const renderStructure = (state) => {
    if (!structureElement) return;
    const snapshot = getStructureSnapshot(state);
    if (!snapshot) {
        structureElement.textContent = "(no structure)";
        return;
    }
    const lineMap = new Map(snapshot.entries.map((entry) => [entry.line, entry]));
    const lines = [];
    const visited = new Set();
    const visit = (entry, depth) => {
        if (!entry || visited.has(entry.line)) return;
        visited.add(entry.line);
        const prefix = "  ".repeat(depth);
        let label = "";
        if (entry.kind === "heading") {
            label = `${prefix}*${entry.level} ${entry.keyword ? `[${entry.keyword}] ` : ""}${entry.content ?? ""}`;
        } else if (entry.kind === "list") {
            label = `${prefix}- ${entry.checkbox ?? ""} ${entry.content ?? ""}`.trim();
        } else if (entry.kind === "blockStart") {
            label = `${prefix}BEGIN_${entry.blockType}`;
        } else if (entry.kind === "blockEnd") {
            label = `${prefix}END_${entry.blockType}`;
        } else if (entry.kind === "text") {
            label = `${prefix}${entry.content}`;
        } else {
            label = `${prefix}${entry.kind}`;
        }
        lines.push(label.trimEnd());
        const childLines = entry.children?.map((line) => lineMap.get(line)).filter(Boolean) ?? [];
        childLines.forEach((child) => visit(child, depth + 1));
    };
    snapshot.entries.forEach((entry) => {
        if (!entry.parentLine) {
            visit(entry, 0);
        }
    });
    structureElement.textContent = lines.join("\n") || "(empty)";
};

const registry = createCommandRegistry();
registerDemoCommands(registry);

let editorRef = null;
const tableEditorController = createTableEditorModal({
    getView: () => editorRef?.view ?? null,
});

const foldCycleButton = document.querySelector('[data-command="demo.cycleFold"]');
const foldModeLabels = {
    level1: "Level 1",
    level2: "Level 2",
    open: "All Open",
};
const updateFoldCycleButton = (mode) => {
    if (!foldCycleButton) return;
    const index = FoldCycleModes.indexOf(mode);
    const next = FoldCycleModes[(index + 1) % FoldCycleModes.length];
    const label = foldModeLabels[next] ?? "Level 1";
    foldCycleButton.textContent = `Cycle Fold -> ${label}`;
};

const editor = createEditor({
    doc: initialDoc,
    parent: mount,
    registry,
    onStats: updateStats,
    onStructure: renderStructure,
    onFoldModeChange: updateFoldCycleButton,
    onRequestTableEditor: () => tableEditorController.open(),
});
editorRef = editor;

const actions = {
    reset() {
        editor.reset(initialDoc);
        editor.view.focus();
    },
    focus() {
        editor.view.focus();
    },
    "log-state"() {
        const sel = editor.view.state.sliceDoc(
            editor.view.state.selection.main.from,
            editor.view.state.selection.main.to,
        ) || "(empty)";
        console.log("Selection:", sel);
        console.log("Document:", editor.view.state.doc.toString());
    },
};

document.querySelectorAll("[data-demo-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const action = btn.getAttribute("data-demo-action");
        const fn = actions[action];
        if (fn) fn();
    });
});

document.querySelectorAll("[data-command]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const command = btn.getAttribute("data-command");
        if (command) {
            registry.run(command, {view: editor.view});
            editor.view.focus();
        }
    });
});

const inspectButton = document.getElementById("cursor-structure-btn");
const updateCursorInfo = () => {
    if (!cursorElement) return;
    const info = getLineStructure(editor.view.state, editor.view.state.selection.main.head);
    cursorElement.textContent = info ? JSON.stringify(info, null, 2) : "(no structure)";
};
if (inspectButton) {
    inspectButton.addEventListener("click", updateCursorInfo);
}
editor.view.dom.addEventListener("keyup", updateCursorInfo);
editor.view.dom.addEventListener("click", updateCursorInfo);
updateCursorInfo();
