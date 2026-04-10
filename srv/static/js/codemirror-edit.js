import {createEditor} from "./editor-demo/createEditor.js";
import {createCommandRegistry, registerDemoCommands} from "./editor-demo/commands.js";
import {createTableEditorModal} from "./editor-demo/tableEditor.js";
import {createLinkModalController} from "./editor-demo/modals/linkModal.js";
import {createMobileGestureHandler} from "./editor-demo/mobileGestures.js";
import {smartIndentCommand, smartDedentCommand} from "./editor-demo/keymap.js";
import {undo, redo} from "./editor-demo/deps.js";

const mount = document.getElementById("codemirror-editor");
if (!mount) {
    throw new Error("Missing CodeMirror mount");
}

const initialDoc = window.DENOTE_CONFIG?.initialContent ?? "";
const noteId = window.DENOTE_CONFIG?.noteId ?? "";
const statusElement = document.getElementById("status");
const titleInput = document.getElementById("title");
const tagsInput = document.getElementById("tags");
const dateDisplay = document.getElementById("date-display");
const dateModal = document.getElementById("date-modal");
const dateInput = document.getElementById("date-input");
const timeInput = document.getElementById("time-input");
const dateModalClose = document.getElementById("date-modal-close");
const dateModalCancel = document.getElementById("date-modal-cancel");
const dateModalSave = document.getElementById("date-modal-save");
const heroImageInput = document.getElementById("hero-image-value");
const heroImageSection = document.getElementById("hero-image-section");
const heroImagePreview = document.getElementById("hero-image-preview");
const heroImageImg = document.getElementById("hero-image-img");
const heroImageAddBtn = document.getElementById("hero-image-add-btn");
const heroImageRemoveBtn = document.getElementById("hero-image-remove");
const imageFileInput = document.getElementById("image-file-input");
const uploadProgress = document.getElementById("upload-progress");
const uploadProgressText = document.getElementById("upload-progress-text");
const uploadProgressFill = document.getElementById("upload-progress-fill");
const uploadProgressData = new Map();
const toolbarNormal = document.getElementById("toolbar-normal");
const toolbarTable = document.getElementById("toolbar-table");
const toolbarOverflow = document.getElementById("toolbar-overflow");
const tableOverflow = document.getElementById("toolbar-table-overflow");
let isTableToolbarActive = false;
let voiceModal = null;
let mediaRecorder = null;
let audioChunks = [];
let audioBlob = null;
let voiceTimerInterval = null;
let voiceStartTime = null;
const TABLE_LINE_RE = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR_RE = /^\s*\|[-+]+\|\s*$/;
let currentDateStr = dateDisplay?.dataset.date ?? "";
let heroImageFallback = window.DENOTE_CONFIG?.heroImage ?? "";
let isDirty = false;
let isSaving = false;
let saveTimeout = null;
let statusResetTimeout = null;
const SAVE_DEBOUNCE_MS = 3000;
let activeUploads = 0;
let voiceProcessing = false;
let editorRef = null;
const getView = () => editorRef?.view ?? null;
const tableEditor = createTableEditorModal({
    getView,
});
const linkModal = createLinkModalController({
    getView,
});
const registry = createCommandRegistry();
registerDemoCommands(registry, {
    openLinkModal: () => linkModal?.open() ?? false,
});

function getDocumentBody() {
    return editorRef?.view?.state?.doc?.toString() ?? "";
}

function getHeroImageValue() {
    if (heroImageInput) return heroImageInput.value;
    return heroImageFallback;
}

function setStatus(state) {
    if (!statusElement) return;
    statusElement.className = state ? `editor-status ${state}` : "editor-status";
    if (statusResetTimeout) {
        clearTimeout(statusResetTimeout);
        statusResetTimeout = null;
    }
    if (state === "saved") {
        statusResetTimeout = window.setTimeout(() => {
            if (!isDirty) {
                statusElement.className = "editor-status";
            }
        }, 2000);
    }
}

function scheduleSave() {
    isDirty = true;
    setStatus("dirty");
    if (saveTimeout) {
        clearTimeout(saveTimeout);
        saveTimeout = null;
    }
    saveTimeout = window.setTimeout(() => {
        saveTimeout = null;
        save();
    }, SAVE_DEBOUNCE_MS);
}

async function save() {
    if (!noteId) return;
    if (!isDirty || isSaving) return;
    isSaving = true;
    setStatus("saving");
    currentDateStr = dateDisplay?.dataset.date ?? currentDateStr;
    const heroImage = getHeroImageValue();
    try {
        const response = await fetch(`/note/${noteId}/save`, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({
                title: titleInput?.value ?? "",
                tags: tagsInput?.value ?? "",
                date: currentDateStr,
                body: getDocumentBody(),
                heroImage,
            }),
        });
        if (!response.ok) {
            const errText = await response.text();
            throw new Error(errText || "Save failed");
        }
        isDirty = false;
        setStatus("saved");
    } catch (err) {
        console.error("Save error", err);
        isDirty = true;
        setStatus("dirty");
    } finally {
        isSaving = false;
    }
}

async function saveNow() {
    if (saveTimeout) {
        clearTimeout(saveTimeout);
        saveTimeout = null;
    }
    await save();
}

function hasPendingOperations() {
    return activeUploads > 0 || voiceProcessing;
}

async function waitForPendingOperations() {
    while (hasPendingOperations()) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

function ensureHeroImageInput() {
    if (heroImageInput) return heroImageInput;
    const hidden = document.createElement("input");
    hidden.type = "hidden";
    hidden.id = "hero-image-value";
    heroImageFallback = heroImageFallback ?? "";
    hidden.value = heroImageFallback;
    heroImageSection?.insertBefore(hidden, heroImageAddBtn ?? null);
    return hidden;
}

function updateHeroImage(value) {
    const input = ensureHeroImageInput();
    input.value = value ?? "";
    heroImageFallback = input.value;
    if (heroImagePreview && heroImageImg) {
        if (value) {
            heroImagePreview.style.display = "block";
            heroImageImg.src = value;
            heroImageAddBtn?.classList.add("has-image");
        } else {
            heroImagePreview.style.display = "none";
            heroImageImg.src = "";
            heroImageAddBtn?.classList.remove("has-image");
        }
    }
    scheduleSave();
}

async function handleHeroImageUpload(files) {
    const file = files?.[0];
    if (!file) return;
    const formData = new FormData();
    formData.append("image", file);
    try {
        activeUploads++;
        const response = await fetch("/api/upload-image", {
            method: "POST",
            body: formData,
        });
        if (!response.ok) {
            throw new Error("Upload failed");
        }
        const data = await response.json();
        const path = data?.filename ? `images/${data.filename}` : "";
        updateHeroImage(path);
    } catch (err) {
        console.error("Hero image upload failed", err);
        alert("Failed to upload image");
    } finally {
        activeUploads = Math.max(0, activeUploads - 1);
    }
}

const editor = createEditor({
    doc: initialDoc,
    parent: mount,
    registry,
    onDocChange: () => scheduleSave(),
    onSelectionChange: (state) => updateToolbarForSelection(state),
    onRequestTableEditor: () => tableEditor?.open(),
});
editorRef = editor;
createMobileGestureHandler({
    getView,
    runCommand: (name) => registry.run(name, {view: editor.view}),
});

function handleTableTabNavigation(event) {
    if (event.key !== "Tab") return;
    const view = editorRef?.view;
    if (!view) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    event.preventDefault();
    if (event.shiftKey) {
        alignTableAtSelection(view);
        navigateTableCell(view, -1, 0);
        return;
    }
    const row = info.table.lines[info.relativeIndex];
    const cellCount = row?.cells?.length ?? 0;
    const isLastCell = cellCount === 0 ? true : info.cellIndex >= cellCount - 1;
    const hasNextDataRow = info.table.lines.slice(info.relativeIndex + 1).some((line) => !line.separator);
    if (isLastCell && !hasNextDataRow) {
        addTableRowBelow(view);
    }
    alignTableAtSelection(view);
    navigateTableCell(view, 1, 0);
}

editor.view.dom.addEventListener("keydown", handleTableTabNavigation);
const run = (command) => {
    if (!command) return;
    registry.run(command, {view: editor.view});
};

const toolbarActions = new Map([
    ["heading", () => run("demo.toggleHeadingLevel")],
    ["list", () => run("demo.toggleList")],
    ["link", () => run("demo.openLinkModal")],
    ["todo-cycle", () => run("demo.cycleTodo")],
    ["move-up", () => run("demo.moveBlockUp")],
    ["move-down", () => run("demo.moveBlockDown")],
    ["cycle-fold", () => run("demo.cycleFold")],
    ["table", () => tableEditor?.open()],
    ["image", () => openImagePicker()],
    ["voice", () => openVoiceRecorder()],
    ["indent", () => editor.view && smartIndentCommand(editor.view)],
    ["dedent", () => editor.view && smartDedentCommand(editor.view)],
    ["undo", () => editor.view && undo(editor.view)],
    ["redo", () => editor.view && redo(editor.view)],
]);

const tableActionHandlers = new Map([
    ["edit", () => tableEditor?.open()],
    ["nav-left", () => navigateTableCell(editor.view, -1, 0)],
    ["nav-right", () => navigateTableCell(editor.view, 1, 0)],
    ["nav-up", () => navigateTableCell(editor.view, 0, -1)],
    ["nav-down", () => navigateTableCell(editor.view, 0, 1)],
    ["add-row", () => addTableRowBelow(editor.view)],
    ["del-row", () => deleteTableRow(editor.view)],
    ["add-col", () => addTableColumn(editor.view)],
    ["del-col", () => deleteTableColumn(editor.view)],
    ["move-row-up", () => moveTableRow(editor.view, -1)],
    ["move-row-down", () => moveTableRow(editor.view, 1)],
    ["move-col-left", () => moveTableColumn(editor.view, -1)],
    ["move-col-right", () => moveTableColumn(editor.view, 1)],
    ["align", () => alignTableAtSelection(editor.view)],
]);

document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
        const action = btn.getAttribute("data-action");
        if (!action) return;
        if (action === "more") {
            event.stopPropagation();
            toggleOverflowMenu();
            return;
        }
        if (action === "table-more") {
            event.stopPropagation();
            toggleTableOverflowMenu();
            return;
        }
        const handler = toolbarActions.get(action);
        if (!handler) return;
        handler();
        editor.view.focus();
    });
});

document.addEventListener("click", (event) => {
    if (toolbarOverflow?.contains(event.target)) return;
    if (tableOverflow?.contains(event.target)) return;
    closeOverflowMenus();
});

document.querySelectorAll("[data-table-action]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
        const action = btn.getAttribute("data-table-action");
        if (!action) return;
        if (action === "table-more") {
            event.stopPropagation();
            toggleTableOverflowMenu();
            return;
        }
        const handler = tableActionHandlers.get(action);
        if (handler) {
            handler();
            editor.view.focus();
        }
    });
});

[titleInput, tagsInput, heroImageInput].forEach((input) => {
    if (input) {
        input.addEventListener("input", scheduleSave);
    }
});

window.addEventListener("beforeunload", (event) => {
    if (isDirty || hasPendingOperations()) {
        event.preventDefault();
        event.returnValue = "";
    }
});

const backLink = document.querySelector(".editor-back");
if (backLink) {
    backLink.addEventListener("click", async (event) => {
        if (!isDirty && !isSaving && !hasPendingOperations()) return;
        event.preventDefault();
        await waitForPendingOperations();
        if (isDirty && !isSaving) {
            await saveNow();
        }
        while (isSaving) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        window.location.href = backLink.href;
    });
}

let heroImageFileInput = null;
function getHeroImageFileInput() {
    if (heroImageFileInput) return heroImageFileInput;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.style.display = "none";
    input.addEventListener("change", (event) => {
        handleHeroImageUpload(event.target.files);
        event.target.value = "";
    });
    document.body.appendChild(input);
    heroImageFileInput = input;
    return input;
}

heroImageAddBtn?.addEventListener("click", () => {
    const input = getHeroImageFileInput();
    input.click();
});

heroImageRemoveBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    updateHeroImage("");
});

function refreshUploadProgress() {
    if (!uploadProgress || !uploadProgressText || !uploadProgressFill) return;
    if (uploadProgressData.size === 0) {
        uploadProgress.classList.remove("active");
        uploadProgressText.textContent = "";
        uploadProgressFill.style.width = "0%";
        return;
    }
    uploadProgress.classList.add("active");
    let totalLoaded = 0;
    let totalSize = 0;
    uploadProgressData.forEach(({loaded, total}) => {
        totalLoaded += loaded;
        totalSize += total;
    });
    const percent = totalSize > 0 ? Math.round((totalLoaded / totalSize) * 100) : 0;
    uploadProgressFill.style.width = `${percent}%`;
    uploadProgressText.textContent = uploadProgressData.size > 1
        ? `Uploading ${uploadProgressData.size} images... ${percent}%`
        : `Uploading... ${percent}%`;
}

function insertTextAtSelection(text) {
    const view = editorRef?.view;
    if (!view || !text) return;
    const {from, to} = view.state.selection.main;
    view.dispatch({
        changes: {from, to, insert: text},
        selection: {anchor: from + text.length},
        scrollIntoView: true,
    });
}

function replacePlaceholderText(placeholder, replacement) {
    const view = editorRef?.view;
    if (!view) return;
    const docText = view.state.doc.toString();
    const idx = docText.indexOf(placeholder);
    if (idx === -1) return;
    const from = idx;
    const to = idx + placeholder.length;
    const delta = replacement.length - placeholder.length;
    const selection = view.state.selection.main;
    let anchor = selection.anchor;
    let head = selection.head;
    if (anchor > to) anchor += delta;
    else if (anchor > from) anchor = from + Math.min(replacement.length, Math.max(0, anchor - from));
    if (head > to) head += delta;
    else if (head > from) head = from + Math.min(replacement.length, Math.max(0, head - from));
    view.dispatch({
        changes: {from, to, insert: replacement},
        selection: {anchor, head},
        scrollIntoView: true,
    });
}

function compressImage(file, maxDimension = 2000, quality = 0.85) {
    return new Promise((resolve) => {
        if (file.type === "image/gif") {
            resolve(file);
            return;
        }
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
            URL.revokeObjectURL(url);
            let {width, height} = img;
            if (width > maxDimension || height > maxDimension) {
                if (width > height) {
                    height = Math.round(height * maxDimension / width);
                    width = maxDimension;
                } else {
                    width = Math.round(width * maxDimension / height);
                    height = maxDimension;
                }
            }
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, width, height);
            canvas.toBlob((blob) => {
                if (!blob) {
                    resolve(file);
                    return;
                }
                const compressed = new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), {
                    type: "image/jpeg",
                    lastModified: file.lastModified,
                });
                resolve(compressed);
            }, "image/jpeg", quality);
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(file);
        };
        img.src = url;
    });
}

function uploadImageFile(file, uploadId) {
    return new Promise((resolve, reject) => {
        const formData = new FormData();
        formData.append("image", file);
        const xhr = new XMLHttpRequest();
        xhr.upload.addEventListener("progress", (event) => {
            if (event.lengthComputable) {
                uploadProgressData.set(uploadId, {loaded: event.loaded, total: event.total});
                refreshUploadProgress();
            }
        });
        xhr.addEventListener("load", () => {
            if (xhr.status === 200) {
                try {
                    resolve(JSON.parse(xhr.responseText));
                } catch {
                    reject(new Error("Invalid response"));
                }
            } else {
                reject(new Error(xhr.responseText || "Upload failed"));
            }
        });
        xhr.addEventListener("error", () => reject(new Error("Network error")));
        xhr.addEventListener("abort", () => reject(new Error("Upload aborted")));
        xhr.timeout = 30000;
        xhr.addEventListener("timeout", () => reject(new Error("Upload timed out")));
        xhr.open("POST", "/api/upload-image");
        xhr.send(formData);
    });
}

function handleImageFiles(files) {
    if (!files?.length) return;
    const placeholders = files.map((file, index) => {
        const id = `upload-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`;
        return {file, id, text: `[[uploading:${id}:${file.name}]]`};
    });
    const text = placeholders.map((p) => p.text).join("\n") + "\n";
    insertTextAtSelection(text);
    placeholders.forEach(({file, id, text: placeholder}) => {
        activeUploads++;
        uploadProgressData.set(id, {loaded: 0, total: file.size});
        refreshUploadProgress();
        compressImage(file)
            .then((compressed) => {
                uploadProgressData.set(id, {loaded: 0, total: compressed.size});
                refreshUploadProgress();
                return uploadImageFile(compressed, id);
            })
            .then((response) => {
                replacePlaceholderText(placeholder, `[[file:${response.path}]]`);
                isDirty = true;
                saveNow();
            })
            .catch((error) => {
                console.error("Image upload failed", error);
                replacePlaceholderText(placeholder, `[[upload failed: ${file.name}]]`);
            })
            .finally(() => {
                uploadProgressData.delete(id);
                refreshUploadProgress();
                activeUploads = Math.max(0, activeUploads - 1);
            });
    });
}

if (imageFileInput) {
    imageFileInput.addEventListener("change", (event) => {
        const files = Array.from(event.target.files ?? []);
        imageFileInput.value = "";
        handleImageFiles(files);
    });
}

function openImagePicker() {
    if (!imageFileInput) return;
    imageFileInput.value = "";
    imageFileInput.click();
}

function parseTableCells(lineText) {
    const trimmed = lineText.trim();
    if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return [];
    const inner = trimmed.slice(1, -1);
    return inner.split("|").map((cell) => cell.trim());
}

function getCellBounds(lineText) {
    const pipeIndexes = [];
    for (let i = 0; i < lineText.length; i++) {
        if (lineText[i] === "|") pipeIndexes.push(i);
    }
    const cells = [];
    for (let i = 0; i < pipeIndexes.length - 1; i++) {
        cells.push([pipeIndexes[i] + 1, pipeIndexes[i + 1] - 1]);
    }
    return cells;
}

function displayWidth(str) {
    let width = 0;
    for (const char of str) {
        const code = char.codePointAt(0);
        if (
            (code >= 0x1100 && code <= 0x115f) ||
            (code >= 0x2e80 && code <= 0x9fff) ||
            (code >= 0xac00 && code <= 0xd7af) ||
            (code >= 0xf900 && code <= 0xfaff) ||
            (code >= 0xfe10 && code <= 0xfe1f) ||
            (code >= 0xfe30 && code <= 0xfe6f) ||
            (code >= 0xff00 && code <= 0xff60) ||
            (code >= 0xffe0 && code <= 0xffe6) ||
            (code >= 0x20000 && code <= 0x2ffff)
        ) {
            width += 2;
        } else {
            width += 1;
        }
    }
    return width;
}

function padEndDisplay(str, targetWidth) {
    const currentWidth = displayWidth(str);
    const padding = targetWidth - currentWidth;
    return padding > 0 ? `${str}${" ".repeat(padding)}` : str;
}

function isTableLineText(text) {
    return TABLE_LINE_RE.test(text);
}

function isTableSeparatorLine(text) {
    return TABLE_SEPARATOR_RE.test(text);
}

function findTableBounds(state, lineNumber) {
    const doc = state.doc;
    const total = doc.lines;
    let start = lineNumber;
    let end = lineNumber;
    const isTableLine = (ln) => {
        const text = doc.line(ln).text;
        return isTableLineText(text);
    };
    while (start > 1 && isTableLine(start - 1)) start--;
    while (end < total && isTableLine(end + 1)) end++;
    return {start, end};
}

function getTableContext(state, lineNumber) {
    if (lineNumber < 1 || lineNumber > state.doc.lines) return null;
    const bounds = findTableBounds(state, lineNumber);
    if (!bounds) return null;
    const lines = [];
    let hasData = false;
    for (let ln = bounds.start; ln <= bounds.end; ln++) {
        const text = state.doc.line(ln).text;
        const separator = isTableSeparatorLine(text);
        const cells = separator ? [] : parseTableCells(text);
        if (!separator) hasData = true;
        lines.push({
            lineNumber: ln,
            separator,
            cells,
        });
    }
    if (!hasData) return null;
    return {...bounds, lines};
}

function cloneTableLines(table) {
    return table.lines.map((entry) => ({
        separator: entry.separator,
        cells: entry.separator ? [] : entry.cells.slice(),
    }));
}

function buildTableTexts(lines) {
    const dataLines = lines.filter((line) => !line.separator);
    const colCount = Math.max(1, ...dataLines.map((line) => line.cells.length));
    const colWidths = new Array(colCount).fill(3);
    dataLines.forEach((line) => {
        for (let i = 0; i < colCount; i++) {
            const cell = line.cells[i] ?? "";
            colWidths[i] = Math.max(colWidths[i], displayWidth(cell));
        }
    });
    const texts = lines.map((line) => {
        if (line.separator) {
            return `|${colWidths.map((w) => "-".repeat(w + 2)).join("+")}|`;
        }
        const cells = [];
        for (let i = 0; i < colCount; i++) {
            cells.push(padEndDisplay(line.cells[i] ?? "", colWidths[i]));
        }
        return `| ${cells.join(" | ")} |`;
    });
    return texts;
}

function applyTableLines(view, table, lines, selection) {
    const doc = view.state.doc;
    const fromLine = doc.line(table.start);
    const toLine = doc.line(table.end);
    const insertText = lines.join("\n");
    let anchor = null;
    if (selection) {
        const relativeLine = Math.max(0, Math.min(selection.lineIndex, lines.length - 1));
        const offsetBefore = lines.slice(0, relativeLine).reduce((sum, text) => sum + text.length + 1, 0);
        const cellBounds = getCellBounds(lines[relativeLine]);
        const targetCell = Math.max(0, Math.min(selection.cellIndex ?? 0, cellBounds.length - 1));
        const cell = cellBounds[targetCell];
        const columnOffset = cell ? cell[0] + 1 : 0;
        anchor = fromLine.from + offsetBefore + columnOffset;
    }
    view.dispatch({
        changes: {
            from: fromLine.from,
            to: toLine.to,
            insert: insertText,
        },
        selection: anchor != null ? {anchor} : undefined,
        scrollIntoView: true,
    });
    scheduleSave();
}

function getTableSelectionInfo(view) {
    const state = view.state;
    const pos = state.selection.main.head;
    const line = state.doc.lineAt(pos);
    if (!isTableLineText(line.text)) return null;
    const table = getTableContext(state, line.number);
    if (!table) return null;
    const relativeIndex = table.lines.findIndex((entry) => entry.lineNumber === line.number);
    if (relativeIndex === -1) return null;
    const cellBounds = getCellBounds(line.text);
    const offsetInLine = pos - line.from;
    let cellIndex = 0;
    for (let i = 0; i < cellBounds.length; i++) {
        const [start, end] = cellBounds[i];
        if (offsetInLine >= start && offsetInLine <= end + 1) {
            cellIndex = i;
            break;
        }
    }
    return {table, relativeIndex, cellIndex, line};
}

function alignTableAtSelection(view) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    const lines = cloneTableLines(info.table);
    const texts = buildTableTexts(lines);
    applyTableLines(view, info.table, texts, {lineIndex: info.relativeIndex, cellIndex: info.cellIndex});
}

function addTableRowBelow(view) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    const lines = cloneTableLines(info.table);
    const reference = lines[info.relativeIndex];
    if (reference.separator) return;
    const colCount = reference.cells.length || (lines.find((line) => !line.separator)?.cells.length ?? 1);
    const newRow = {
        separator: false,
        cells: new Array(Math.max(1, colCount)).fill(""),
    };
    lines.splice(info.relativeIndex + 1, 0, newRow);
    const texts = buildTableTexts(lines);
    applyTableLines(view, info.table, texts, {lineIndex: info.relativeIndex + 1, cellIndex: 0});
}

function deleteTableRow(view) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    const lines = cloneTableLines(info.table);
    if (lines[info.relativeIndex]?.separator) return;
    lines.splice(info.relativeIndex, 1);
    if (!lines.some((line) => !line.separator)) return;
    const texts = buildTableTexts(lines);
    const targetIndex = Math.min(info.relativeIndex, lines.length - 1);
    applyTableLines(view, info.table, texts, {lineIndex: targetIndex, cellIndex: 0});
}

function addTableColumn(view) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    const lines = cloneTableLines(info.table);
    lines.forEach((line) => {
        if (!line.separator) {
            line.cells.push("");
        }
    });
    const texts = buildTableTexts(lines);
    applyTableLines(view, info.table, texts, {lineIndex: info.relativeIndex, cellIndex: lines[info.relativeIndex].cells.length - 1});
}

function deleteTableColumn(view) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    const lines = cloneTableLines(info.table);
    const targetIndex = info.cellIndex;
    const columnCount = lines.reduce((max, line) => (!line.separator ? Math.max(max, line.cells.length) : max), 0);
    if (columnCount <= 1) return;
    lines.forEach((line) => {
        if (!line.separator && line.cells.length > targetIndex) {
            line.cells.splice(targetIndex, 1);
        }
    });
    const texts = buildTableTexts(lines);
    const newCellIndex = Math.max(0, Math.min(targetIndex, lines[info.relativeIndex].cells.length - 1));
    applyTableLines(view, info.table, texts, {lineIndex: info.relativeIndex, cellIndex: newCellIndex});
}

function moveTableRow(view, direction) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    if (direction !== -1 && direction !== 1) return;
    const lines = cloneTableLines(info.table);
    let target = info.relativeIndex + direction;
    while (target >= 0 && target < lines.length && lines[target].separator) {
        target += direction;
    }
    if (target < 0 || target >= lines.length) return;
    if (lines[target].separator) return;
    const [currentRow] = lines.splice(info.relativeIndex, 1);
    lines.splice(target, 0, currentRow);
    const texts = buildTableTexts(lines);
    applyTableLines(view, info.table, texts, {lineIndex: target, cellIndex: info.cellIndex});
}

function moveTableColumn(view, direction) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    if (direction !== -1 && direction !== 1) return;
    const lines = cloneTableLines(info.table);
    const columnIndex = info.cellIndex;
    const reference = lines.find((line) => !line.separator && line.cells.length > columnIndex);
    if (!reference) return;
    const targetIndex = columnIndex + direction;
    if (targetIndex < 0 || targetIndex >= reference.cells.length) return;
    lines.forEach((line) => {
        if (!line.separator && line.cells.length > Math.max(columnIndex, targetIndex)) {
            const temp = line.cells[columnIndex];
            line.cells[columnIndex] = line.cells[targetIndex];
            line.cells[targetIndex] = temp;
        }
    });
    const texts = buildTableTexts(lines);
    applyTableLines(view, info.table, texts, {lineIndex: info.relativeIndex, cellIndex: targetIndex});
}

function navigateTableCell(view, dx, dy) {
    if (!view?.state) return;
    const info = getTableSelectionInfo(view);
    if (!info) return;
    const table = info.table;
    let idx = info.relativeIndex;
    let cellIndex = info.cellIndex;
    const advanceRow = (currentIndex, direction) => {
        let next = currentIndex + direction;
        while (next >= 0 && next < table.lines.length) {
            if (!table.lines[next].separator) return next;
            next += direction;
        }
        return -1;
    };
    if (dx !== 0) {
        cellIndex += dx;
        while (true) {
            const row = table.lines[idx];
            const cellCount = row.cells.length;
            if (cellIndex < 0) {
                const prevRow = advanceRow(idx, -1);
                if (prevRow === -1) {
                    cellIndex = 0;
                    break;
                }
                idx = prevRow;
                cellIndex = table.lines[idx].cells.length - 1;
            } else if (cellIndex >= cellCount) {
                const nextRow = advanceRow(idx, 1);
                if (nextRow === -1) {
                    cellIndex = cellCount - 1;
                    break;
                }
                idx = nextRow;
                cellIndex = 0;
            } else {
                break;
            }
        }
    }
    if (dy !== 0) {
        const steps = Math.abs(dy);
        const direction = dy > 0 ? 1 : -1;
        for (let i = 0; i < steps; i++) {
            const nextRow = advanceRow(idx, direction);
            if (nextRow === -1) break;
            idx = nextRow;
        }
    }
    if (idx < 0 || idx >= table.lines.length) return;
    const targetLineNumber = table.lines[idx].lineNumber;
    const targetLine = view.state.doc.line(targetLineNumber);
    const bounds = getCellBounds(targetLine.text);
    const clampedCell = Math.max(0, Math.min(cellIndex, bounds.length - 1));
    const cell = bounds[clampedCell];
    const offsetInLine = cell ? cell[0] + 1 : targetLine.length;
    const anchor = targetLine.from + offsetInLine;
    view.dispatch({
        selection: {anchor},
        scrollIntoView: true,
    });
}

function isCursorInTable(state) {
    const pos = state.selection.main.head;
    const line = state.doc.lineAt(pos);
    return /^\s*\|.*\|\s*$/.test(line.text.trim());
}

function updateToolbarForSelection(state) {
    const inTable = isCursorInTable(state);
    if (inTable === isTableToolbarActive) return;
    isTableToolbarActive = inTable;
    if (inTable) {
        toolbarNormal?.classList.add("hidden");
        toolbarTable?.classList.add("active");
    } else {
        toolbarNormal?.classList.remove("hidden");
        toolbarTable?.classList.remove("active");
        tableOverflow?.classList.remove("visible");
    }
    toolbarOverflow?.classList.remove("open");
}

function toggleOverflowMenu() {
    toolbarOverflow?.classList.toggle("open");
}

function toggleTableOverflowMenu() {
    tableOverflow?.classList.toggle("visible");
}

function closeOverflowMenus() {
    toolbarOverflow?.classList.remove("open");
    tableOverflow?.classList.remove("visible");
}

function ensureVoiceModal() {
    if (voiceModal) return voiceModal;
    const modal = document.createElement("div");
    modal.className = "modal-overlay voice-modal";
    modal.id = "voice-modal";
    modal.innerHTML = `
        <div class="modal-content voice-modal-content">
            <div class="modal-header">
                <span class="modal-title">Voice Note</span>
                <button type="button" class="modal-close" id="voice-modal-close">✕</button>
            </div>
            <div class="modal-body voice-modal-body">
                <div id="voice-record-section">
                    <button id="voice-record-btn" class="voice-record-btn">
                        <span class="voice-record-icon">●</span>
                    </button>
                    <div id="voice-status">Tap to record</div>
                    <div id="voice-timer">00:00</div>
                </div>
                <div id="voice-playback-section" style="display:none;">
                    <audio id="voice-playback" controls></audio>
                    <div class="voice-actions">
                        <button id="voice-rerecord" class="modal-btn modal-btn-secondary">Record again</button>
                        <button id="voice-insert" class="modal-btn modal-btn-primary">Insert</button>
                    </div>
                    <label class="voice-transcribe-label">
                        <input type="checkbox" id="voice-transcribe" checked>
                        Transcribe audio
                    </label>
                </div>
                <div id="voice-processing" style="display:none;">
                    <div class="voice-processing-spinner"></div>
                    <div id="voice-processing-status">Processing...</div>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    voiceModal = modal;
    modal.addEventListener("click", (event) => {
        if (event.target === modal) {
            closeVoiceModal();
        }
    });
    modal.querySelector("#voice-modal-close")?.addEventListener("click", closeVoiceModal);
    modal.querySelector("#voice-record-btn")?.addEventListener("click", toggleVoiceRecording);
    modal.querySelector("#voice-rerecord")?.addEventListener("click", resetVoiceRecording);
    modal.querySelector("#voice-insert")?.addEventListener("click", insertVoiceNote);
    return modal;
}

function openVoiceRecorder() {
    ensureVoiceModal();
    resetVoiceRecording();
    voiceModal?.classList.add("open");
}

function closeVoiceModal() {
    voiceModal?.classList.remove("open");
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
        mediaRecorder.stop();
    }
    resetVoiceRecording();
}

function resetVoiceRecording() {
    const recordSection = document.getElementById("voice-record-section");
    const playbackSection = document.getElementById("voice-playback-section");
    const processing = document.getElementById("voice-processing");
    const statusEl = document.getElementById("voice-status");
    const timerEl = document.getElementById("voice-timer");
    const recordBtn = document.getElementById("voice-record-btn");
    if (timerEl) timerEl.textContent = "00:00";
    if (statusEl) statusEl.textContent = "Tap to record";
    if (recordBtn) recordBtn.classList.remove("recording");
    if (recordSection) recordSection.style.display = "block";
    if (playbackSection) playbackSection.style.display = "none";
    if (processing) processing.style.display = "none";
    audioChunks = [];
    audioBlob = null;
    if (voiceTimerInterval) {
        clearInterval(voiceTimerInterval);
        voiceTimerInterval = null;
    }
}

function updateVoiceTimer() {
    if (!voiceStartTime) return;
    const elapsed = Math.floor((Date.now() - voiceStartTime) / 1000);
    const mins = Math.floor(elapsed / 60).toString().padStart(2, "0");
    const secs = (elapsed % 60).toString().padStart(2, "0");
    const timerEl = document.getElementById("voice-timer");
    if (timerEl) timerEl.textContent = `${mins}:${secs}`;
}

async function toggleVoiceRecording() {
    if (!voiceModal) ensureVoiceModal();
    if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
        return;
    }
    try {
        const stream = await navigator.mediaDevices.getUserMedia({audio: true});
        audioChunks = [];
        mediaRecorder = new MediaRecorder(stream);
        mediaRecorder.addEventListener("dataavailable", (event) => {
            if (event.data.size > 0) {
                audioChunks.push(event.data);
            }
        });
        mediaRecorder.addEventListener("stop", () => {
            audioBlob = new Blob(audioChunks, {type: audioChunks[0]?.type || "audio/webm"});
            const recordSection = document.getElementById("voice-record-section");
            const playbackSection = document.getElementById("voice-playback-section");
            if (recordSection) recordSection.style.display = "none";
            if (playbackSection) playbackSection.style.display = "block";
            const audioEl = document.getElementById("voice-playback");
            if (audioEl && audioBlob) {
                audioEl.src = URL.createObjectURL(audioBlob);
            }
            const recordBtn = document.getElementById("voice-record-btn");
            if (recordBtn) recordBtn.classList.remove("recording");
            if (voiceTimerInterval) {
                clearInterval(voiceTimerInterval);
                voiceTimerInterval = null;
            }
        });
        mediaRecorder.start();
        voiceStartTime = Date.now();
        voiceTimerInterval = setInterval(updateVoiceTimer, 100);
        const statusEl = document.getElementById("voice-status");
        const recordBtn = document.getElementById("voice-record-btn");
        if (statusEl) statusEl.textContent = "Recording... tap to stop";
        if (recordBtn) recordBtn.classList.add("recording");
    } catch (error) {
        alert("Microphone access is required for voice input.");
    }
}

async function insertVoiceNote() {
    if (!audioBlob) return;
    const playbackSection = document.getElementById("voice-playback-section");
    const processing = document.getElementById("voice-processing");
    const processingStatus = document.getElementById("voice-processing-status");
    const shouldTranscribe = document.getElementById("voice-transcribe")?.checked ?? false;
    const audioSizeMB = audioBlob.size / (1024 * 1024);
    if (shouldTranscribe && audioSizeMB > 25) {
        const confirmed = window.confirm(`Recording is ${audioSizeMB.toFixed(1)}MB. Transcription may fail or be slow. Continue anyway?`);
        if (!confirmed) return;
    }
    if (playbackSection) playbackSection.style.display = "none";
    if (processing) processing.style.display = "block";
    if (processingStatus) processingStatus.textContent = "Uploading...";
    voiceProcessing = true;
    try {
        const formData = new FormData();
        const ext = audioBlob.type.includes("webm") ? "webm" : "m4a";
        formData.append("audio", audioBlob, `recording.${ext}`);
        const uploadResp = await fetch("/api/upload-audio", {method: "POST", body: formData});
        if (!uploadResp.ok) {
            throw new Error(await uploadResp.text());
        }
        const result = await uploadResp.json();
        let insertText = `[[file:${result.path}]]`;
        if (shouldTranscribe) {
            if (processingStatus) processingStatus.textContent = "Transcribing...";
            const transcribeForm = new FormData();
            transcribeForm.append("audio", audioBlob);
            const transcribeResp = await fetch("/api/transcribe", {method: "POST", body: transcribeForm});
            if (transcribeResp.ok) {
                const {transcript} = await transcribeResp.json();
                if (transcript) {
                    insertText += `\n\n${transcript}`;
                }
            }
        }
        insertTextAtSelection(`${insertText}\n`);
        closeVoiceModal();
    } catch (error) {
        console.error("Voice note error", error);
        if (processingStatus) processingStatus.textContent = `Error: ${error.message}`;
        setTimeout(() => {
            if (processing) processing.style.display = "none";
            if (playbackSection) playbackSection.style.display = "block";
        }, 2000);
    } finally {
        voiceProcessing = false;
    }
}

function openDateModal() {
    if (!dateDisplay || !dateModal) return;
    const parts = currentDateStr.split(" ");
    dateInput.value = parts[0] || "";
    if (parts.length >= 3 && /^[A-Za-z]{3}$/.test(parts[1])) {
        timeInput.value = parts[2] || "";
    } else {
        timeInput.value = parts[1] || "";
    }
    dateModal.classList.add("open");
    dateInput.focus();
}

dateDisplay?.addEventListener("click", openDateModal);
dateModalClose?.addEventListener("click", () => dateModal?.classList.remove("open"));
dateModalCancel?.addEventListener("click", () => dateModal?.classList.remove("open"));
dateModalSave?.addEventListener("click", () => {
    if (!dateModal) return;
    const dateVal = dateInput.value;
    const timeVal = timeInput.value;
    if (dateVal) {
        currentDateStr = timeVal ? `${dateVal} ${timeVal}` : dateVal;
        if (dateDisplay) {
            dateDisplay.textContent = currentDateStr;
            dateDisplay.dataset.date = currentDateStr;
        }
        scheduleSave();
    }
    dateModal.classList.remove("open");
});
