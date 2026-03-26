import {getLineStructure} from "./fields/structure.js";

export function createCommandRegistry() {
    const commands = new Map();

    function register(name, handler) {
        commands.set(name, handler);
    }

    function run(name, context) {
        const handler = commands.get(name);
        if (!handler) {
            console.warn(`Command "${name}" missing`);
            return false;
        }
        return handler(context) === true;
    }

    function list() {
        return Array.from(commands.keys());
    }

    return {register, run, list};
}

export function registerDemoCommands(registry) {
    registry.register("demo.insertHeadingBelow", ({view}) => {
        const {state} = view;
        const {to} = state.selection.main;
        const line = state.doc.lineAt(to);
        const structure = getLineStructure(state, to);
        const level = structure?.kind === "heading" ? structure.level : 1;
        const stars = "*".repeat(level);
        const needsNewline = line.text.trim().length > 0;
        const insertText = `${needsNewline ? "\n" : ""}${stars} `;
        const start = line.to;
        view.dispatch({
            changes: {from: start, to: start, insert: insertText},
            selection: {anchor: start + insertText.length},
        });
        return true;
    });

    registry.register("demo.insertListItem", ({view}) => {
        const {state} = view;
        const {from, to} = state.selection.main;
        const line = state.doc.lineAt(to);
        const structure = getLineStructure(state, line.from);
        const selectionText = state.sliceDoc(from, to).trim();
        const lineText = selectionText || line.text.trim();
        const indent = structure?.kind === "list" ? structure.indent : "";
        const marker = structure?.kind === "list" ? structure.marker : "- ";

        if (lineText.length > 0) {
            const insertText = `${indent}${marker}${lineText}`;
            view.dispatch({
                changes: {from: line.from, to: line.to, insert: insertText},
                selection: {anchor: line.from + insertText.length},
            });
            return true;
        }

        const insert = `\n${indent}${marker}`;
        const pos = line.to;
        view.dispatch({
            changes: {from: pos, to: pos, insert},
            selection: {anchor: pos + insert.length},
        });
        return true;
    });

    registry.register("demo.toggleTodoKeyword", ({view}) => {
        const {state} = view;
        const line = state.doc.lineAt(state.selection.main.head);
        const structure = getLineStructure(state, line.from);
        if (!structure) {
            return false;
        }
        const cursorOffset = state.selection.main.head - line.from;
        let insert = line.text;

        if (structure.kind === "heading") {
            let next = "";
            if (structure.keyword === "TODO") {
                next = "DONE";
            } else if (structure.keyword === "DONE") {
                next = "";
            } else {
                next = "TODO";
            }
            insert = `${structure.stars}${next ? `${next} ` : ""}${structure.content}`.trimEnd();
        } else if (structure.kind === "list") {
            const cycle = ["", "[ ]", "[X]"];
            const currentIdx = cycle.indexOf(structure.checkbox ?? "");
            const nextIdx = (currentIdx + 1) % cycle.length;
            const nextCheckbox = cycle[nextIdx];
            const textPart = structure.content.length > 0 ? `${structure.content}` : "";
            insert = `${structure.indent}${structure.marker}${nextCheckbox ? `${nextCheckbox}${textPart ? " " : ""}` : ""}${textPart}`.trimEnd();
            if (!nextCheckbox && textPart.length === 0) {
                insert = `${structure.indent}${structure.marker}`;
            }
        }

        const newHead = line.from + Math.min(insert.length, Math.max(0, cursorOffset));
        view.dispatch({
            changes: {from: line.from, to: line.to, insert},
            selection: {anchor: newHead},
        });
        return true;
    });
}
