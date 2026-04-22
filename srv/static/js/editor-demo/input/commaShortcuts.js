import {EditorView} from "../deps.js";

function insertSnippet(view, text, cursorOffset = text.length) {
    const {from, to} = view.state.selection.main;
    view.dispatch({
        changes: {from, to, insert: text},
        selection: {anchor: from + cursorOffset},
        scrollIntoView: true,
    });
    return true;
}

function buildTableSnippet(columns) {
    const sanitized = columns.map((col) => col.trim()).filter(Boolean);
    if (sanitized.length === 0) return null;
    const headerRow = `| ${sanitized.join(" | ")} |`;
    const sepRow = `|${sanitized.map((col) => "-".repeat(Math.max(col.length + 2, 5))).join("+")}|`;
    const dataRow = `| ${sanitized.map((col) => " ".repeat(Math.max(col.length, 3))).join(" | ")} |`;
    const snippet = `${headerRow}\n${sepRow}\n${dataRow}`;
    const cursorOffset = headerRow.length + 1 + sepRow.length + 1 + 2;
    return {snippet, cursorOffset};
}

function insertSourceBlock(view) {
    const template = "#+BEGIN_SRC\n\n#+END_SRC";
    const cursorOffset = template.indexOf("\n\n") + 1;
    return insertSnippet(view, template, cursorOffset);
}

function insertQuoteBlock(view) {
    const template = "#+BEGIN_QUOTE\n\n#+END_QUOTE";
    const cursorOffset = template.indexOf("\n\n") + 1;
    return insertSnippet(view, template, cursorOffset);
}

export function createCommaShortcuts(registry, options = {}) {
    const {openTableEditor} = options;
    const runCommand = (name) => (view) => registry.run(name, {view});
    const handlers = {
        h: runCommand("demo.insertHeadingBelow"),
        l: runCommand("demo.insertListItem"),
        t: (view) => {
            if (openTableEditor) return openTableEditor(view);
            const fallback = buildTableSnippet(["Column 1", "Column 2"]);
            return fallback ? insertSnippet(view, fallback.snippet, fallback.cursorOffset) : false;
        },
        d: runCommand("demo.openLinkModal"),
        s: insertSourceBlock,
        q: insertQuoteBlock,
    };
    return [EditorView.inputHandler.of((view, from, to, insert) => {
        if (insert.length !== 1) return false;
        const action = handlers[insert];
        if (!action || from === 0) return false;
        if (view.state.sliceDoc(from - 1, from) !== ",") return false;
        const removalFrom = from - 1;
        view.dispatch({
            changes: {from: removalFrom, to, insert: ""},
            selection: {anchor: removalFrom},
        });
        const handled = action(view);
        if (!handled) {
            const restoreText = `,${insert}`;
            view.dispatch({
                changes: {from: removalFrom, to: removalFrom, insert: restoreText},
                selection: {anchor: removalFrom + restoreText.length},
            });
        }
        return true;
    })];
}
