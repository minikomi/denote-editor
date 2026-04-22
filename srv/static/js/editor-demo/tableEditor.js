const tableLineRegex = /^\s*\|.*\|\s*$/;
const separatorRegex = /^\s*\|[-+]+\|\s*$/;

function lineIndent(text) {
    const match = text.match(/^\s*/);
    return match ? match[0] : "";
}

function normalizeRows(rows) {
    const width = Math.max(1, ...rows.map((row) => row.length));
    return rows.map((row) => {
        const next = row.slice();
        while (next.length < width) next.push("");
        return next;
    });
}

function parseTableRows(lines) {
    const rows = [];
    for (const line of lines) {
        if (separatorRegex.test(line)) continue;
        const trimmed = line.trim();
        if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) continue;
        const inner = trimmed.slice(1, -1);
        const cells = inner.split("|").map((cell) => cell.trim());
        rows.push(cells);
    }
    return rows.length ? normalizeRows(rows) : null;
}

function tableDataToLines(rows, indent) {
    if (!rows || rows.length === 0) return [];
    const normalized = normalizeRows(rows);
    const colCount = normalized[0].length;
    const colWidths = new Array(colCount).fill(3);
    normalized.forEach((row) => {
        row.forEach((cell, idx) => {
            colWidths[idx] = Math.max(colWidths[idx], (cell ?? "").length);
        });
    });
    const buildRow = (row) => `${indent}| ${row.map((cell, idx) => (cell ?? "").padEnd(colWidths[idx], " ")).join(" | ")} |`;
    const lines = [];
    normalized.forEach((row, idx) => {
        lines.push(buildRow(row));
        if (idx === 0) {
            const sep = `${indent}|${colWidths.map((w) => "-".repeat(w + 2)).join("+")}|`;
            lines.push(sep);
        }
    });
    return lines;
}

function findTableBounds(doc, lineNumber) {
    let start = lineNumber;
    let end = lineNumber;
    const total = doc.lines;
    while (start > 1) {
        const prevLine = doc.line(start - 1);
        if (!tableLineRegex.test(prevLine.text)) break;
        start -= 1;
    }
    while (end < total) {
        const nextLine = doc.line(end + 1);
        if (!tableLineRegex.test(nextLine.text)) break;
        end += 1;
    }
    return {start, end};
}

function getSelectionLineNumbers(state) {
    const selection = state.selection.main;
    const fromLine = state.doc.lineAt(selection.from).number;
    const toPos = Math.max(selection.from, selection.to - 1);
    const toLine = state.doc.lineAt(toPos).number;
    const lines = [];
    for (let lineNumber = fromLine; lineNumber <= toLine; lineNumber++) {
        lines.push(lineNumber);
    }
    return lines;
}

function findExistingTableContext(state, lineNumber) {
    const doc = state.doc;

    const lineNumbers = getSelectionLineNumbers(state);
    for (const ln of lineNumbers) {
        const text = doc.line(ln).text;
        if (!tableLineRegex.test(text)) continue;
        const bounds = findTableBounds(doc, ln);
        return {
            lineNumber: ln,
            bounds,
        };
    }

    const probes = [lineNumber, lineNumber - 1, lineNumber + 1, lineNumber - 2, lineNumber + 2]
        .filter((ln) => ln >= 1 && ln <= doc.lines);
    for (const ln of probes) {
        const text = doc.line(ln).text;
        if (!tableLineRegex.test(text)) continue;
        const bounds = findTableBounds(doc, ln);
        return {
            lineNumber: ln,
            bounds,
        };
    }
    return null;
}

function focusInput(input) {
    if (!input) return;
    input.focus();
    input.select();
}

export function createTableEditorModal({getView}) {
    const modal = document.getElementById("table-editor-modal");
    if (!modal) return {open: () => false};

    const byId = (...ids) => ids.map((id) => document.getElementById(id)).find(Boolean);

    const titleEl = document.getElementById("table-editor-title");
    const gridEl = document.getElementById("table-editor-grid");
    const tbody = gridEl?.querySelector("tbody");
    const scrollContainer = modal.querySelector(".table-editor-scroll");
    const closeButtons = [
        document.getElementById("table-editor-close"),
        document.getElementById("table-editor-cancel"),
    ].filter(Boolean);
    const saveButton = document.getElementById("table-editor-save");
    const addRowBtn = byId("table-editor-add-row", "table-add-row");
    const addColBtn = byId("table-editor-add-col", "table-add-col");
    const delRowBtn = byId("table-editor-del-row", "table-del-row");
    const delColBtn = byId("table-editor-del-col", "table-del-col");
    const moveRowUpBtn = byId("table-editor-move-row-up", "table-move-row-up");
    const moveRowDownBtn = byId("table-editor-move-row-down", "table-move-row-down");
    const moveColLeftBtn = byId("table-editor-move-col-left", "table-move-col-left");
    const moveColRightBtn = byId("table-editor-move-col-right", "table-move-col-right");

    let state = null;
    let selected = {row: 0, col: 0};

    function getDocLine(doc, number) {
        return doc.line(Math.max(1, Math.min(number, doc.lines)));
    }

    function open(options = {}) {
        const view = typeof getView === "function" ? getView() : null;
        if (!view) return false;
        const {state: cmState} = view;
        const requestedLine = Number.isInteger(options?.lineNumber) ? options.lineNumber : null;
        const line = requestedLine
            ? getDocLine(cmState.doc, requestedLine)
            : cmState.doc.lineAt(cmState.selection.main.head);
        const lineNumber = line.number;
        const existingTable = findExistingTableContext(cmState, lineNumber);
        if (existingTable) {
            const bounds = existingTable.bounds;
            const textLines = [];
            for (let ln = bounds.start; ln <= bounds.end; ln++) {
                textLines.push(cmState.doc.line(ln).text);
            }
            const rows = parseTableRows(textLines);
            if (!rows) return false;
            state = {
                isNew: false,
                startLine: bounds.start,
                endLine: bounds.end,
                indent: lineIndent(textLines[0]),
                rows,
            };
            titleEl.textContent = "Edit Table";
        } else {
            state = {
                isNew: true,
                targetLine: lineNumber,
                indent: lineIndent(line.text),
                lineWasBlank: line.text.trim().length === 0,
                rows: [
                    ["Column 1", "Column 2", "Column 3"],
                    ["", "", ""],
                ],
            };
            titleEl.textContent = "New Table";
        }
        selected = {row: 0, col: 0};
        renderGrid();
        modal.classList.add("open");
        setTimeout(() => {
            const first = modal.querySelector("#table-editor-grid input");
            focusInput(first);
        }, 0);
        return true;
    }

    function close() {
        modal.classList.remove("open");
        state = null;
    }

    function updateSelection() {
        modal.querySelectorAll("#table-editor-grid td").forEach((cell) => cell.classList.remove("selected"));
        const input = modal.querySelector(`input[data-row="${selected.row}"][data-col="${selected.col}"]`);
        if (input) {
            input.closest("td")?.classList.add("selected");
        }
    }

    function updateOverflowIndicator() {
        if (!scrollContainer) return;
        requestAnimationFrame(() => {
            const hasOverflow = scrollContainer.scrollWidth > scrollContainer.clientWidth + 2;
            scrollContainer.classList.toggle("has-overflow", hasOverflow);
        });
    }

    function handleKeydown(event, row, col) {
        if (!state) return;
        const maxRow = state.rows.length - 1;
        const maxCol = state.rows[0].length - 1;
        if (event.key === "Tab") {
            event.preventDefault();
            if (event.shiftKey) {
                if (col > 0) focusCell(row, col - 1);
                else if (row > 0) focusCell(row - 1, maxCol);
            } else {
                if (col < maxCol) focusCell(row, col + 1);
                else if (row < maxRow) focusCell(row + 1, 0);
                else {
                    addRow();
                    focusCell(row + 1, 0);
                }
            }
        } else if (event.key === "Enter") {
            event.preventDefault();
            if (row < maxRow) focusCell(row + 1, col);
            else {
                addRow();
                focusCell(row + 1, col);
            }
        }
    }

    function focusCell(row, col) {
        selected = {
            row: Math.max(0, Math.min(row, state.rows.length - 1)),
            col: Math.max(0, Math.min(col, state.rows[0].length - 1)),
        };
        const input = modal.querySelector(`input[data-row="${selected.row}"][data-col="${selected.col}"]`);
        focusInput(input);
        updateSelection();
    }

    function renderGrid() {
        if (!tbody || !state) return;
        state.rows = normalizeRows(state.rows);
        tbody.innerHTML = "";
        const colWidths = new Array(state.rows[0].length).fill(3);
        state.rows.forEach((row) => {
            row.forEach((cell, idx) => {
                colWidths[idx] = Math.max(colWidths[idx], (cell ?? "").length);
            });
        });
        state.rows.forEach((row, rowIndex) => {
            const tr = document.createElement("tr");
            row.forEach((cell, colIndex) => {
                const td = document.createElement("td");
                if (rowIndex === 0) td.classList.add("header-cell");
                const input = document.createElement("input");
                input.type = "text";
                input.value = cell ?? "";
                input.dataset.row = rowIndex;
                input.dataset.col = colIndex;
                const widthCh = colWidths[colIndex] + 2;
                input.style.width = `${widthCh}ch`;
                input.style.minWidth = `${widthCh}ch`;
                input.addEventListener("input", (event) => {
                    state.rows[rowIndex][colIndex] = event.target.value;
                });
                input.addEventListener("focus", () => {
                    selected = {row: rowIndex, col: colIndex};
                    updateSelection();
                });
                input.addEventListener("keydown", (event) => handleKeydown(event, rowIndex, colIndex));
                td.appendChild(input);
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        });
        updateSelection();
        updateOverflowIndicator();
    }

    function addRow() {
        if (!state) return;
        const colCount = state.rows[0].length;
        const newRow = new Array(colCount).fill("");
        state.rows.push(newRow);
        renderGrid();
        focusCell(state.rows.length - 1, 0);
    }

    function addColumn() {
        if (!state) return;
        state.rows.forEach((row, idx) => {
            row.push(idx === 0 ? `Column ${row.length + 1}` : "");
        });
        renderGrid();
        focusCell(selected.row, state.rows[0].length - 1);
    }

    function deleteRow() {
        if (!state) return;
        if (state.rows.length <= 1) return;
        const target = selected.row;
        if (target === 0) return;
        state.rows.splice(target, 1);
        if (selected.row >= state.rows.length) selected.row = state.rows.length - 1;
        renderGrid();
        focusCell(selected.row, selected.col);
    }

    function deleteColumn() {
        if (!state) return;
        if (state.rows[0].length <= 1) return;
        const target = selected.col;
        state.rows.forEach((row) => row.splice(target, 1));
        if (selected.col >= state.rows[0].length) selected.col = state.rows[0].length - 1;
        renderGrid();
        focusCell(selected.row, selected.col);
    }

    function moveRow(delta) {
        if (!state) return;
        const target = selected.row;
        const next = target + delta;
        if (target === 0 || next < 1 || next >= state.rows.length) return;
        const temp = state.rows[target];
        state.rows[target] = state.rows[next];
        state.rows[next] = temp;
        selected.row = next;
        renderGrid();
        focusCell(selected.row, selected.col);
    }

    function moveColumn(delta) {
        if (!state) return;
        const target = selected.col;
        const next = target + delta;
        if (next < 0 || next >= state.rows[0].length) return;
        state.rows.forEach((row) => {
            const temp = row[target];
            row[target] = row[next];
            row[next] = temp;
        });
        selected.col = next;
        renderGrid();
        focusCell(selected.row, selected.col);
    }

    function save() {
        if (!state) return;
        const view = typeof getView === "function" ? getView() : null;
        if (!view) return;
        const lines = tableDataToLines(state.rows, state.indent || "");
        const insertText = lines.join("\n");
        if (state.isNew) {
            const lineInfo = getDocLine(view.state.doc, state.targetLine);
            if (state.lineWasBlank) {
                view.dispatch({
                    changes: {from: lineInfo.from, to: lineInfo.to, insert: insertText},
                    selection: {anchor: lineInfo.from},
                    scrollIntoView: true,
                });
            } else {
                const addition = `\n\n${insertText}`;
                view.dispatch({
                    changes: {from: lineInfo.to, to: lineInfo.to, insert: addition},
                    selection: {anchor: lineInfo.to + addition.length},
                    scrollIntoView: true,
                });
            }
        } else {
            const doc = view.state.doc;
            const startLine = getDocLine(doc, state.startLine);
            const endLine = getDocLine(doc, state.endLine);
            view.dispatch({
                changes: {from: startLine.from, to: endLine.to, insert: insertText},
                selection: {anchor: startLine.from},
                scrollIntoView: true,
            });
        }
        close();
    }

    closeButtons.forEach((btn) => btn.addEventListener("click", close));
    modal.addEventListener("click", (event) => {
        if (event.target === modal) close();
    });
    saveButton?.addEventListener("click", save);
    addRowBtn?.addEventListener("click", addRow);
    addColBtn?.addEventListener("click", addColumn);
    delRowBtn?.addEventListener("click", deleteRow);
    delColBtn?.addEventListener("click", deleteColumn);
    moveRowUpBtn?.addEventListener("click", () => moveRow(-1));
    moveRowDownBtn?.addEventListener("click", () => moveRow(1));
    moveColLeftBtn?.addEventListener("click", () => moveColumn(-1));
    moveColRightBtn?.addEventListener("click", () => moveColumn(1));
    scrollContainer?.addEventListener("scroll", updateOverflowIndicator);

    return {open, close};
}
