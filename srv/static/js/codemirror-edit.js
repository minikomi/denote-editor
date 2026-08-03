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
let knownModTime = window.DENOTE_CONFIG?.modTime ?? 0;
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
const propsModal = document.getElementById("props-modal");
const propsList = document.getElementById("props-list");
const propsAddBtn = document.getElementById("props-add-btn");
const propsModalClose = document.getElementById("props-modal-close");
const propsModalCancel = document.getElementById("props-modal-cancel");
const propsModalSave = document.getElementById("props-modal-save");
const versionsModal = document.getElementById("versions-modal");
const versionsList = document.getElementById("versions-list");
const versionPreview = document.getElementById("version-preview");
const versionPreviewContent = document.getElementById("version-preview-content");
const versionPreviewDate = document.getElementById("version-preview-date");
const versionsRestoreBtn = document.getElementById("versions-restore-btn");
const versionsModalClose = document.getElementById("versions-modal-close");
const versionsModalCancel = document.getElementById("versions-modal-cancel");
const versionPreviewBack = document.getElementById("version-preview-back");
const captionModal = document.getElementById("caption-modal");
const captionInput = document.getElementById("caption-input");
const captionImage = document.getElementById("caption-image");
const captionModalClose = document.getElementById("caption-modal-close");
const captionModalCancel = document.getElementById("caption-modal-cancel");
const captionModalSave = document.getElementById("caption-modal-save");
const captionModalRemove = document.getElementById("caption-modal-remove");
const audioTranscribeModal = document.getElementById("audio-transcribe-modal");
const audioTranscribeFilename = document.getElementById("audio-transcribe-filename");
const audioTranscribeStatus = document.getElementById("audio-transcribe-status");
const audioTranscribeConfirm = document.getElementById("audio-transcribe-confirm");
const audioTranscribeCancel = document.getElementById("audio-transcribe-cancel");
const audioTranscribeClose = document.getElementById("audio-transcribe-close");
let audioTranscribeLineNumber = -1;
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
let changeGeneration = 0;
let propsContext = null;
let selectedVersion = null;
let captionLineNumber = -1;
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
    if (!editorRef) return initialDoc;
    if (typeof editorRef.getDocumentBody === "function") {
        return editorRef.getDocumentBody();
    }
    return editorRef.view?.state?.doc?.toString() ?? "";
}

function getHeroImageValue() {
    if (heroImageInput) return heroImageInput.value;
    return heroImageFallback;
}

// Finalize temp attachment links in the editor body after save.
// The server renames tmp-photos/ -> images/ and tmp-audio/ -> audio/,
// so we update the editor text locally to stay in sync. Only links that were
// included in the successful save are finalized, and they are replaced with
// range edits instead of resetting the whole document so the cursor does not
// jump while the user keeps typing.
function collectFinalizedAttachmentChanges(currentBody, submittedBody) {
    const re = /\[\[file:(tmp-photos|tmp-audio)\/([^\]\n\/]+)\]\]/g;
    const submittedReplacements = new Map();
    let match;

    while ((match = re.exec(submittedBody)) !== null) {
        const finalDir = match[1] === "tmp-photos" ? "images" : "audio";
        submittedReplacements.set(match[0], `[[file:${finalDir}/${match[2]}]]`);
    }

    const changes = [];
    re.lastIndex = 0;
    while ((match = re.exec(currentBody)) !== null) {
        const replacement = submittedReplacements.get(match[0]);
        if (!replacement || replacement === match[0]) continue;
        changes.push({
            from: match.index,
            to: match.index + match[0].length,
            insert: replacement,
        });
    }
    return changes;
}

function finalizeTempAttachmentsInBody(submittedBody, submittedHero) {
    const body = getDocumentBody();
    const changes = collectFinalizedAttachmentChanges(body, submittedBody ?? body);
    if (changes.length > 0) {
        const view = editorRef?.view;
        if (view) {
            view.dispatch({changes});
        } else if (editorRef && typeof editorRef.setDocumentBody === "function") {
            let newBody = body;
            for (let i = changes.length - 1; i >= 0; i--) {
                const change = changes[i];
                newBody = newBody.slice(0, change.from) + change.insert + newBody.slice(change.to);
            }
            editorRef.setDocumentBody(newBody);
        }
    }
    // Also finalize hero image path, but only if the field still contains the
    // value that was part of the successful save.
    const heroPath = getHeroImageValue();
    const savedHero = submittedHero ?? heroPath;
    if (savedHero.startsWith("tmp-photos/") && heroPath === savedHero) {
        const finalHero = savedHero.replace(/^tmp-photos\//, "images/");
        if (heroImageInput) heroImageInput.value = finalHero;
        heroImageFallback = finalHero;
    }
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

    // Check if file was modified externally before saving
    try {
        const checkResp = await fetch(`/api/note/${noteId}`);
        if (checkResp.ok) {
            const checkData = await checkResp.json();
            if (checkData.modTime && checkData.modTime > knownModTime) {
                // File was changed externally. Reload rather than overwrite.
                if (confirm("This note was changed externally (e.g., quick capture). Reload to keep those changes? OK to reload, Cancel to overwrite with your version.")) {
                    window.location.reload();
                    return;
                }
                // User chose to overwrite — update knownModTime to avoid re-prompting
                knownModTime = checkData.modTime;
            }
        }
    } catch (_) {
        // Network error — proceed with save
    }

    isSaving = true;
    setStatus("saving");
    currentDateStr = dateDisplay?.dataset.date ?? currentDateStr;
    const submittedBody = getDocumentBody();
    const submittedGeneration = changeGeneration;
    const heroImage = getHeroImageValue();
    try {
        const response = await fetch(`/note/${noteId}/save`, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({
                title: titleInput?.value ?? "",
                tags: tagsInput?.value ?? "",
                date: currentDateStr,
                body: submittedBody,
                heroImage,
            }),
        });
        if (!response.ok) {
            const errText = await response.text();
            throw new Error(errText || "Save failed");
        }
        const hadConcurrentChanges = changeGeneration !== submittedGeneration;
        finalizeTempAttachmentsInBody(submittedBody, heroImage);
        isDirty = hadConcurrentChanges;
        // Update knownModTime to now so we don't re-trigger on visibility
        knownModTime = Math.floor(Date.now() / 1000);
        if (hadConcurrentChanges) {
            scheduleSave();
        } else {
            setStatus("saved");
        }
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
            heroImageImg.src = resolveHeroImageSrc(value);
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
        const path = typeof data?.path === "string" && data.path.length > 0
            ? data.path
            : (data?.filename ? `images/${data.filename}` : "");
        updateHeroImage(path);
    } catch (err) {
        console.error("Hero image upload failed", err);
        alert("Failed to upload image");
    } finally {
        activeUploads = Math.max(0, activeUploads - 1);
    }
}

function resolveHeroImageSrc(path) {
    if (!path) return "";
    if (
        path.startsWith("/") ||
        path.startsWith("http://") ||
        path.startsWith("https://") ||
        path.startsWith("data:")
    ) {
        return path;
    }
    return `/${path}`;
}

const editor = createEditor({
          doc: initialDoc,
          parent: mount,
          registry,
          onDocChange: () => {
              changeGeneration++;
              scheduleSave();
          },
          onSelectionChange: (state) => updateToolbarForSelection(state),
          onRequestTableEditor: () => tableEditor?.open(),
      });
editorRef = editor;

    // Handle focus=end query param (from journal redirect)
    const journalParams = new URLSearchParams(window.location.search);
    if (journalParams.get('focus') === 'end') {
        const docLength = editor.view.state.doc.length;
        editor.view.dispatch({
            selection: {anchor: docLength, head: docLength},
            scrollIntoView: true,
        });
    }

    createMobileGestureHandler({
        getView,
        runCommand: (name) => registry.run(name, {view: editor.view}),
        onLongPressTodo: (lineInfo) => showDeadlineMenu(lineInfo?.line?.number ?? -1),
        onLongPressImage: (lineInfo) => showCaptionModal(lineInfo?.line?.number ?? -1),
        onLongPressAudio: (lineInfo) => showAudioTranscribeModal(lineInfo?.line?.number ?? -1),
        onLongPressProperties: () => openPropertiesModal(),
        onLongPressTimestamp: (lineInfo) => showEditorTimestampModal(lineInfo),
        onTapTable: (lineInfo) => tableEditor?.open({lineNumber: lineInfo?.line?.number}),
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

// Atomic timestamp deletion in CodeMirror
editor.view.dom.addEventListener("beforeinput", (e) => {
    if (e.inputType !== "deleteContentBackward" && e.inputType !== "deleteContentForward") return;
    const view = editorRef?.view;
    if (!view) return;
    const sel = view.state.selection.main;
    if (!sel.empty) return; // Only handle caret (no selection)

    const TIMESTAMP_RE = /<(\d{4}-\d{2}-\d{2})\s+\w{3}(?:\s+\d{2}:\d{2})?>/g;

    if (e.inputType === "deleteContentBackward") {
        // Check if cursor is right after a closing '>'
        if (sel.head < 1) return;
        const charBefore = view.state.doc.sliceString(sel.head - 1, sel.head);
        if (charBefore !== ">") return;
        // Scan backwards for matching '<' before a timestamp
        const textBefore = view.state.doc.sliceString(0, sel.head);
        let lastTs = null;
        let match;
        TIMESTAMP_RE.lastIndex = 0;
        while ((match = TIMESTAMP_RE.exec(textBefore)) !== null) {
            if (match.index + match[0].length === sel.head) {
                lastTs = match;
            }
        }
        if (lastTs) {
            e.preventDefault();
            view.dispatch({
                changes: {from: lastTs.index, to: sel.head, insert: ""},
                scrollIntoView: true,
            });
        }
    } else if (e.inputType === "deleteContentForward") {
        // Check if cursor is right before an opening '<'
        if (sel.head >= view.state.doc.length) return;
        const charAt = view.state.doc.sliceString(sel.head, sel.head + 1);
        if (charAt !== "<") return;
        const textAfter = view.state.doc.sliceString(sel.head, view.state.doc.length);
        TIMESTAMP_RE.lastIndex = 0;
        const match = TIMESTAMP_RE.exec(textAfter);
        if (match && match.index === 0) {
            e.preventDefault();
            view.dispatch({
                changes: {from: sel.head, to: sel.head + match[0].length, insert: ""},
                scrollIntoView: true,
            });
        }
    }
});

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
    ["properties", () => openPropertiesModal()],
    ["versions", () => openVersionsModal()],
    ["summarize", () => summarizeSelection()],
    ["timestamp", () => insertEditorTimestamp()],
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

const focusToolbarActions = new Set([
    "heading",
    "list",
    "todo-cycle",
    "move-up",
    "move-down",
    "cycle-fold",
    "indent",
    "dedent",
    "undo",
    "redo",
]);

function focusEditor() {
    if (!editorRef) return;
    if (typeof editorRef.focus === "function") {
        editorRef.focus();
        return;
    }
    editorRef.view?.focus?.();
}

const keepOverflowOpenActions = new Set([
    "move-up",
    "move-down",
]);

const focusTableActions = new Set([
    "nav-left",
    "nav-right",
    "nav-up",
    "nav-down",
    "add-row",
    "del-row",
    "add-col",
    "del-col",
    "move-row-up",
    "move-row-down",
    "move-col-left",
    "move-col-right",
    "align",
    "undo",
]);

document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const action = btn.getAttribute("data-action");
        if (!action) return;
        if (action === "more") {
            toggleOverflowMenu();
            return;
        }
        if (action === "table-more") {
            toggleTableOverflowMenu();
            return;
        }
        const handler = toolbarActions.get(action);
        if (!handler) return;
        handler();
        const inOverflow = Boolean(toolbarOverflow?.contains(btn));
        if (inOverflow && !keepOverflowOpenActions.has(action)) {
            closeOverflowMenus();
        }
        if (focusToolbarActions.has(action)) {
            focusEditor();
        }
    });
});

document.addEventListener("click", (event) => {
    if (toolbarOverflow?.contains(event.target)) return;
    if (tableOverflow?.contains(event.target)) return;
    closeOverflowMenus();
});

document.querySelectorAll("[data-table-action]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const action = btn.getAttribute("data-table-action");
        if (!action) return;
        if (action === "table-more") {
            toggleTableOverflowMenu();
            return;
        }
        const handler = tableActionHandlers.get(action);
        if (handler) {
            handler();
            const inTableOverflow = Boolean(tableOverflow?.contains(btn));
            if (inTableOverflow) {
                tableOverflow?.classList.remove("visible");
            }
            if (focusTableActions.has(action)) {
                focusEditor();
            }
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

// Check for external changes when tab regains visibility
let onVisibilityChangeLastFetch = 0;
window.addEventListener("visibilitychange", async () => {
    if (document.hidden || !noteId) return;
    // Throttle: don't fetch more than once per 5s
    const now = Date.now();
    if (now - onVisibilityChangeLastFetch < 5000) return;
    onVisibilityChangeLastFetch = now;
    try {
        const resp = await fetch(`/api/note/${noteId}`);
        if (!resp.ok) return;
        const data = await resp.json();
        if (data.modTime && data.modTime > knownModTime) {
            // File was modified externally — reload to get fresh content
            if (isDirty) {
                if (!confirm("This note was changed in another tab or by quick capture. Reload to see the latest version? Unsaved changes will be lost.")) {
                    // Update knownModTime so we stop prompting, but don't reload
                    knownModTime = data.modTime;
                    return;
                }
            }
            // Reload the page to get fresh content
            window.location.reload();
        }
    } catch (_) {
        // Network error — silently ignore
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

if (heroImageInput?.value && heroImageImg) {
    heroImageImg.src = resolveHeroImageSrc(heroImageInput.value);
}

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

function insertEditorTimestamp() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dayName = dayNames[now.getDay()];
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const timestamp = '<' + year + '-' + month + '-' + day + ' ' + dayName + ' ' + hours + ':' + minutes + '>';
    insertTextAtSelection(timestamp);
}

function showEditorTimestampModal(lineInfo) {
    const view = editorRef?.view;
    if (!view || !lineInfo?.line) return;
    const lineText = lineInfo.line.text;
    const TIMESTAMP_RE = /<(\d{4}-\d{2}-\d{2})\s+(\w+)(?:\s+(\d{2}:\d{2}))?>/;
    const match = lineText.match(TIMESTAMP_RE);
    if (!match) return;

    const fullTimestamp = match[0];
    const dateStr = match[1]; // YYYY-MM-DD
    const dayName = match[2];
    const timeStr = match[3] || '';
    const lineFrom = lineInfo.line.from;

    // Find the position of the timestamp within the line
    const tsIndex = lineText.indexOf(fullTimestamp);
    const tsFrom = lineFrom + tsIndex;
    const tsTo = tsFrom + fullTimestamp.length;

    // Create modal using same classes as properties modal
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay open';
    overlay.innerHTML = `
        <div class="modal-content">
            <div class="modal-header">
                <span class="modal-title">Edit Timestamp</span>
                <button type="button" class="modal-close" id="ts-edit-cancel">✕</button>
            </div>
            <div class="modal-body">
                <label class="modal-label">
                    Date
                    <input type="date" class="modal-input" id="ts-edit-date" value="${dateStr}">
                </label>
                <label class="modal-label">
                    Time
                    <input type="time" class="modal-input" id="ts-edit-time" value="${timeStr}" step="60">
                </label>
            </div>
            <div class="modal-footer">
                <button type="button" class="modal-btn modal-btn-secondary" id="ts-edit-delete">Remove</button>
                <div class="modal-footer-spacer"></div>
                <button type="button" class="modal-btn modal-btn-primary" id="ts-edit-save">Save</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    document.getElementById('ts-edit-cancel').addEventListener('click', () => overlay.remove());
    document.getElementById('ts-edit-delete').addEventListener('click', () => {
        // Remove the timestamp from the line (replace with empty string)
        view.dispatch({
            changes: {from: tsFrom, to: tsTo, insert: ''},
            scrollIntoView: true,
        });
        view.focus();
        overlay.remove();
    });

    document.getElementById('ts-edit-save').addEventListener('click', () => {
        const dateInput = document.getElementById('ts-edit-date');
        const timeInput = document.getElementById('ts-edit-time');
        if (!dateInput.value) { overlay.remove(); return; }

        const d = new Date(dateInput.value + 'T12:00:00');
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const newDayName = dayNames[d.getDay()];
        let newTs = '<' + dateInput.value + ' ' + newDayName;
        if (timeInput.value) {
            newTs += ' ' + timeInput.value;
        }
        newTs += '>';

        view.dispatch({
            changes: {from: tsFrom, to: tsTo, insert: newTs},
            scrollIntoView: true,
        });
        view.focus();
        overlay.remove();
    });

    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.remove();
    });

    document.getElementById('ts-edit-date').focus();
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

function getLinesFromState(state) {
    if (!state) return [];
    return state.doc.toString().split("\n");
}

function getPositionFromLineColumn(lines, lineNumber, column) {
    if (!lines.length) return 0;
    const targetIndex = Math.max(0, Math.min(lineNumber - 1, lines.length - 1));
    let pos = 0;
    for (let i = 0; i < targetIndex; i++) {
        pos += lines[i].length;
        if (i < lines.length - 1) pos += 1;
    }
    const lineLength = lines[targetIndex]?.length ?? 0;
    return pos + Math.max(0, Math.min(column, lineLength));
}

function replaceDocumentWithLines(oldLines, newLines, anchorLine = 1, anchorColumn = 0) {
    const view = getView();
    if (!view) return;
    const oldText = oldLines.join("\n");
    const newText = newLines.join("\n");
    if (oldText === newText) return;
    const anchor = getPositionFromLineColumn(newLines, anchorLine, anchorColumn);
    view.dispatch({
        changes: {from: 0, to: view.state.doc.length, insert: newText},
        selection: {anchor},
        scrollIntoView: true,
    });
}

function parsePropertiesForLine(state, targetLineIndex) {
    const lines = getLinesFromState(state);
    const properties = [];
    let drawerStart = -1;
    let drawerEnd = -1;
    let headerLineIndex = -1;
    if (!lines.length) {
        return {properties, drawerStart, drawerEnd, headerLineIndex, lines};
    }
    const safeTarget = Math.max(0, Math.min(targetLineIndex, lines.length - 1));
    for (let i = safeTarget; i >= 0; i--) {
        if (/^\*+\s/.test(lines[i])) {
            headerLineIndex = i;
            break;
        }
    }
    const collectDrawer = (startIndex) => {
        drawerStart = startIndex;
        for (let i = startIndex + 1; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (trimmed === ":END:") {
                drawerEnd = i;
                break;
            }
            const match = trimmed.match(/^:([^:]+):\s*(.*)$/);
            if (match) {
                properties.push({key: match[1].trim(), value: match[2].trim()});
            }
        }
    };
    if (headerLineIndex >= 0) {
        const nextLine = headerLineIndex + 1;
        if (lines[nextLine]?.trim() === ":PROPERTIES:") {
            collectDrawer(nextLine);
        }
    }
    if (drawerStart === -1) {
        let potentialStart = -1;
        for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (trimmed === ":PROPERTIES:" && potentialStart === -1) {
                potentialStart = i;
                drawerStart = i;
                continue;
            }
            if (trimmed === ":END:" && potentialStart !== -1) {
                drawerEnd = i;
                break;
            }
            if (potentialStart !== -1 && drawerEnd === -1) {
                const match = trimmed.match(/^:([^:]+):\s*(.*)$/);
                if (match) {
                    properties.push({key: match[1].trim(), value: match[2].trim()});
                }
            }
            if (potentialStart === -1 && trimmed !== "" && !trimmed.startsWith(":")) {
                break;
            }
        }
    }
    return {properties, drawerStart, drawerEnd, headerLineIndex, lines};
}

function clearPropertiesList(message = "No properties. Click + to add.") {
    if (!propsList) return;
    propsList.innerHTML = `<div class="props-empty">${message}</div>`;
}

function appendPropertyRow(key = "", value = "") {
    if (!propsList) return null;
    const emptyState = propsList.querySelector(".props-empty");
    if (emptyState) emptyState.remove();
    const row = document.createElement("div");
    row.className = "props-row";
    const keyInput = document.createElement("input");
    keyInput.type = "text";
    keyInput.className = "props-key-input";
    keyInput.placeholder = "Key";
    keyInput.value = key;
    const valueInput = document.createElement("input");
    valueInput.type = "text";
    valueInput.className = "props-value-input";
    valueInput.placeholder = "Value";
    valueInput.value = value;
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "props-delete-btn";
    deleteBtn.textContent = "×";
    deleteBtn.addEventListener("click", () => {
        row.remove();
        if (!propsList.querySelector(".props-row")) {
            clearPropertiesList();
        }
    });
    row.append(keyInput, valueInput, deleteBtn);
    propsList.appendChild(row);
    return row;
}

function renderPropertiesList(props) {
    if (!propsList) return;
    propsList.innerHTML = "";
    if (!props?.length) {
        clearPropertiesList();
        return;
    }
    props.forEach((prop) => appendPropertyRow(prop.key, prop.value));
}

function focusFirstPropertyInput() {
    propsList?.querySelector(".props-key-input")?.focus();
}

function openPropertiesModal() {
    if (!propsModal) return false;
    const view = getView();
    if (!view) return false;
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    const lineIndex = line.number - 1;
    propsContext = {lineIndex};
    const info = parsePropertiesForLine(view.state, lineIndex);
    renderPropertiesList(info.properties);
    propsModal.classList.add("open");
    focusFirstPropertyInput();
    return true;
}

propsAddBtn?.addEventListener("click", () => {
    const row = appendPropertyRow();
    row?.querySelector(".props-key-input")?.focus();
});

const closePropsModal = () => {
    propsModal?.classList.remove("open");
    propsContext = null;
};

propsModalClose?.addEventListener("click", closePropsModal);
propsModalCancel?.addEventListener("click", closePropsModal);

propsModalSave?.addEventListener("click", () => {
    const view = getView();
    if (!view || !propsList) return;
    const baseLine = propsContext?.lineIndex ?? (view.state.doc.lineAt(view.state.selection.main.head).number - 1);
    const {lines, drawerStart, drawerEnd, headerLineIndex} = parsePropertiesForLine(view.state, baseLine);
    const rows = propsList.querySelectorAll(".props-row");
    const props = [];
    rows.forEach((row) => {
        const key = row.querySelector(".props-key-input")?.value.trim().toUpperCase() ?? "";
        const value = row.querySelector(".props-value-input")?.value.trim() ?? "";
        if (key) {
            props.push({key, value});
        }
    });
    const drawerLines = [];
    if (props.length > 0) {
        drawerLines.push(":PROPERTIES:");
        props.forEach((prop) => {
            drawerLines.push(`:${prop.key}: ${prop.value}`);
        });
        drawerLines.push(":END:");
    }
    let newLines = lines;
    if (drawerStart !== -1 && drawerEnd !== -1) {
        if (drawerLines.length > 0) {
            newLines = [...lines.slice(0, drawerStart), ...drawerLines, ...lines.slice(drawerEnd + 1)];
        } else {
            newLines = [...lines.slice(0, drawerStart), ...lines.slice(drawerEnd + 1)];
        }
    } else if (drawerLines.length > 0) {
        const insertAt = headerLineIndex >= 0 ? headerLineIndex + 1 : 0;
        newLines = [...lines.slice(0, insertAt), ...drawerLines, ...lines.slice(insertAt)];
    }
    replaceDocumentWithLines(lines, newLines, (headerLineIndex >= 0 ? headerLineIndex + 1 : 1), 0);
    closePropsModal();
});

function resetVersionsModalView() {
    if (!versionsList) return;
    versionsList.style.display = "";
    versionPreview?.style && (versionPreview.style.display = "none");
    if (versionsRestoreBtn) versionsRestoreBtn.style.display = "none";
    selectedVersion = null;
}

async function openVersionsModal() {
    if (!versionsModal || !versionsList) return false;
    versionsModal.classList.add("open");
    versionsList.innerHTML = '<div class="versions-loading">Loading versions...</div>';
    resetVersionsModalView();
    try {
        const response = await fetch(`/api/note/${noteId}/versions`);
        if (!response.ok) throw new Error("Load failed");
        const versions = await response.json();
        if (!versions.length) {
            versionsList.innerHTML = '<div class="versions-empty">No previous versions</div>';
            return true;
        }
        versionsList.innerHTML = "";
        versions.forEach((version) => {
            const item = document.createElement("div");
            item.className = "version-item";
            const dateSpan = document.createElement("span");
            dateSpan.className = "version-date";
            dateSpan.textContent = version.date;
            item.appendChild(dateSpan);
            item.addEventListener("click", () => showVersionPreview(version));
            versionsList.appendChild(item);
        });
    } catch (err) {
        console.error("Versions error", err);
        versionsList.innerHTML = '<div class="versions-empty">Error loading versions</div>';
    }
    return true;
}

async function showVersionPreview(version) {
    if (!versionPreview || !versionPreviewContent || !versionsList) return;
    try {
        const response = await fetch(`/api/note/${noteId}/version/${version.timestamp}`);
        if (!response.ok) throw new Error("Preview failed");
        const data = await response.json();
        versionPreviewDate && (versionPreviewDate.textContent = version.date);
        versionPreviewContent.textContent = data.content ?? "";
        versionPreview.style.display = "";
        versionsList.style.display = "none";
        if (versionsRestoreBtn) versionsRestoreBtn.style.display = "";
        selectedVersion = data;
    } catch (err) {
        console.error("Version preview error", err);
    }
}

const closeVersionsModal = () => {
    versionsModal?.classList.remove("open");
    resetVersionsModalView();
};

versionPreviewBack?.addEventListener("click", () => {
    resetVersionsModalView();
});

versionsRestoreBtn?.addEventListener("click", () => {
    if (!selectedVersion) return;
    const view = getView();
    if (!view) return;
    const content = selectedVersion.content ?? "";
    view.dispatch({
        changes: {from: 0, to: view.state.doc.length, insert: content},
        selection: {anchor: 0},
        scrollIntoView: true,
    });
    closeVersionsModal();
});

versionsModalClose?.addEventListener("click", closeVersionsModal);
versionsModalCancel?.addEventListener("click", closeVersionsModal);

async function summarizeSelection() {
    const view = getView();
    if (!view) return;
    const selection = view.state.selection.main;
    const hasSelection = selection.from !== selection.to;
    const textToSummarize = hasSelection
        ? view.state.sliceDoc(selection.from, selection.to)
        : view.state.doc.toString();
    if (!textToSummarize.trim()) {
        alert("Nothing to summarize.");
        return;
    }
    const placeholder = `[[summarizing-${Date.now()}-${Math.random().toString(36).slice(2, 8)}]]`;
    if (hasSelection) {
        insertTextAtSelection(placeholder);
    } else {
        insertTextAtSelection(`\n${placeholder}\n`);
    }
    try {
        const response = await fetch("/api/summarize", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({text: textToSummarize}),
        });
        if (!response.ok) {
            const errText = await response.text();
            throw new Error(errText || "Summarize failed");
        }
        const data = await response.json();
        replacePlaceholderText(placeholder, data.summary ?? "");
    } catch (err) {
        console.error("Summarize error", err);
        replacePlaceholderText(placeholder, `[[summarize failed: ${err.message}]]`);
    }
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

function removeDeadlineMenuOverlays() {
    document.querySelectorAll(".deadline-menu-overlay").forEach((element) => element.remove());
}

function formatOrgDate(dateStr, timeStr, timeEndStr) {
    const date = new Date(`${dateStr}T12:00:00`);
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const dayName = days[date.getDay()];
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    let result = `${year}-${month}-${day} ${dayName}`;
    if (timeStr) {
        result += ` ${timeStr}`;
        if (timeEndStr) {
            result += `-${timeEndStr}`;
        }
    }
    return result;
}

function insertDeadlineScheduled(lineNumber, type, dateStr, timeStr, timeEndStr) {
    const view = getView();
    if (!view) return;
    const lineIndex = lineNumber - 1;
    const oldLines = getLinesFromState(view.state);
    if (lineIndex < 0 || lineIndex >= oldLines.length) return;
    const newLines = oldLines.slice();
    const keyword = type === "deadline" ? "DEADLINE" : "SCHEDULED";
    const orgDate = formatOrgDate(dateStr, timeStr, timeEndStr);
    const newLine = `${keyword}: <${orgDate}>`;
    const nextLine = newLines[lineIndex + 1] || "";
    const hasTimestamp = /^\s*(DEADLINE|SCHEDULED):/.test(nextLine);
    if (hasTimestamp) {
        if (nextLine.includes(`${keyword}:`)) {
            newLines[lineIndex + 1] = newLine;
        } else {
            const otherMatch = nextLine.match(/^\s*(DEADLINE|SCHEDULED):\s*<[^>]+>/);
            if (otherMatch) {
                newLines[lineIndex + 1] = `${newLine} ${otherMatch[0].trim()}`;
            } else {
                newLines[lineIndex + 1] = `${newLine} ${nextLine}`.trimEnd();
            }
        }
    } else {
        newLines.splice(lineIndex + 1, 0, newLine);
    }
    replaceDocumentWithLines(oldLines, newLines, Math.min(lineIndex + 2, newLines.length), 0);
}

function removeDeadlineScheduled(lineNumber) {
    const view = getView();
    if (!view) return;
    const lineIndex = lineNumber - 1;
    const oldLines = getLinesFromState(view.state);
    if (lineIndex < 0 || lineIndex >= oldLines.length) return;
    const nextLine = oldLines[lineIndex + 1] || "";
    if (!/^\s*(DEADLINE|SCHEDULED):/.test(nextLine)) return;
    const newLines = oldLines.slice();
    newLines.splice(lineIndex + 1, 1);
    replaceDocumentWithLines(oldLines, newLines, Math.min(lineIndex + 1, newLines.length), 0);
}

function showDatePicker(lineNumber, type) {
    removeDeadlineMenuOverlays();
    const overlay = document.createElement("div");
    overlay.className = "deadline-menu-overlay";
    const defaultDate = new Date();
    if (type === "deadline") defaultDate.setDate(defaultDate.getDate() + 1);
    const dateStr = defaultDate.toISOString().split("T")[0];
    const timeFields = type === "scheduled"
        ? `
            <div class="deadline-time-row">
                <input type="time" class="deadline-time-input" placeholder="Start">
                <span class="deadline-time-sep">-</span>
                <input type="time" class="deadline-time-end" placeholder="End">
            </div>
        `
        : `
            <input type="time" class="deadline-time-input" placeholder="Time (optional)">
        `;
    overlay.innerHTML = `
        <div class="deadline-menu">
            <div class="deadline-menu-title">${type === "deadline" ? "Deadline" : "Scheduled"}</div>
            <input type="date" class="deadline-date-input" value="${dateStr}">
            ${timeFields}
            <div class="deadline-menu-actions">
                <button type="button" data-action="cancel" class="deadline-menu-cancel">Cancel</button>
                <button type="button" data-action="set" class="deadline-menu-set">Set</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    const dateInputEl = overlay.querySelector(".deadline-date-input");
    const timeInputEl = overlay.querySelector(".deadline-time-input");
    const timeEndInputEl = overlay.querySelector(".deadline-time-end");
    dateInputEl?.focus();
    overlay.addEventListener("click", (event) => {
        const btn = event.target.closest("button");
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === "cancel") {
            overlay.remove();
            return;
        }
        if (action === "set") {
            const dateValue = dateInputEl?.value ?? "";
            const timeValue = timeInputEl?.value ?? "";
            const timeEndValue = timeEndInputEl?.value ?? "";
            if (dateValue) {
                insertDeadlineScheduled(lineNumber, type, dateValue, timeValue, timeEndValue);
            }
            overlay.remove();
        }
    });
}

function showDeadlineMenu(lineNumber) {
    if (lineNumber < 1) return;
    const view = getView();
    if (!view) return;
    const lines = getLinesFromState(view.state);
    const line = lines[lineNumber - 1];
    if (!line) return;
    const nextLine = lines[lineNumber] || "";
    const hasDeadline = /^\s*DEADLINE:/.test(nextLine);
    const hasScheduled = /^\s*SCHEDULED:/.test(nextLine);
    removeDeadlineMenuOverlays();
    const overlay = document.createElement("div");
    overlay.className = "deadline-menu-overlay";
    overlay.innerHTML = `
        <div class="deadline-menu">
            <div class="deadline-menu-title">Set Date</div>
            <div class="deadline-menu-options">
                <button type="button" data-action="deadline" class="deadline-menu-btn${hasDeadline ? " active" : ""}">
                    <span class="deadline-menu-icon">⏰</span>
                    <span>Deadline</span>
                </button>
                <button type="button" data-action="scheduled" class="deadline-menu-btn${hasScheduled ? " active" : ""}">
                    <span class="deadline-menu-icon">📅</span>
                    <span>Scheduled</span>
                </button>
            </div>
            ${hasDeadline || hasScheduled ? '<button type="button" data-action="remove" class="deadline-menu-remove">Remove dates</button>' : ""}
            <button type="button" data-action="cancel" class="deadline-menu-cancel">Cancel</button>
        </div>
    `;
    document.body.appendChild(overlay);
    overlay.addEventListener("click", (event) => {
        const btn = event.target.closest("button");
        if (!btn) return;
        const action = btn.dataset.action;
        overlay.remove();
        if (action === "cancel") return;
        if (action === "remove") {
            removeDeadlineScheduled(lineNumber);
            return;
        }
        showDatePicker(lineNumber, action);
    });
}

function closeCaptionModal() {
    captionModal?.classList.remove("open");
    captionLineNumber = -1;
}

function showCaptionModal(lineNumber) {
    if (lineNumber < 1 || !captionModal || !captionInput) return;
    const view = getView();
    if (!view) return;
    const lines = getLinesFromState(view.state);
    const line = lines[lineNumber - 1] || "";
    const imageMatch = line.match(/\[\[file:(images\/[^\]]+\.(?:jpg|jpeg|png|gif|webp))\]/i);
    if (!imageMatch) return;
    captionLineNumber = lineNumber;
    let currentCaption = "";
    if (lineNumber > 1) {
        const previous = lines[lineNumber - 2] || "";
        const captionMatch = previous.match(/^\s*#\+CAPTION:\s*(.*)$/i);
        if (captionMatch) {
            currentCaption = captionMatch[1].trim();
        }
    }
    captionInput.value = currentCaption;
    if (captionImage) {
        captionImage.src = `/${imageMatch[1]}`;
    }
    captionModal.classList.add("open");
    captionInput.focus();
}

function applyCaptionChange(mode) {
    if (captionLineNumber < 1) return;
    const view = getView();
    if (!view || !captionInput) return;
    const oldLines = getLinesFromState(view.state);
    const lineIndex = captionLineNumber - 1;
    if (lineIndex < 0 || lineIndex >= oldLines.length) return;
    const newLines = oldLines.slice();
    const caption = captionInput.value.trim();
    const previousIndex = lineIndex - 1;
    const previousLine = previousIndex >= 0 ? newLines[previousIndex] : "";
    const hasCaptionLine = /^\s*#\+CAPTION:/i.test(previousLine);
    if (mode === "remove") {
        if (hasCaptionLine) {
            newLines.splice(previousIndex, 1);
        }
        replaceDocumentWithLines(oldLines, newLines, Math.max(1, lineIndex), 0);
        return;
    }
    if (hasCaptionLine) {
        if (caption) {
            newLines[previousIndex] = `#+CAPTION: ${caption}`;
        } else {
            newLines.splice(previousIndex, 1);
        }
    } else if (caption) {
        newLines.splice(lineIndex, 0, `#+CAPTION: ${caption}`);
    }
    replaceDocumentWithLines(oldLines, newLines, Math.max(1, lineIndex), 0);
}

captionModalClose?.addEventListener("click", closeCaptionModal);
captionModalCancel?.addEventListener("click", closeCaptionModal);
captionModal?.addEventListener("click", (event) => {
    if (event.target === captionModal) {
        closeCaptionModal();
    }
});
captionModalSave?.addEventListener("click", () => {
    applyCaptionChange("save");
    closeCaptionModal();
});
captionModalRemove?.addEventListener("click", () => {
    applyCaptionChange("remove");
    closeCaptionModal();
});

// ==================== AUDIO TRANSCRIBE MODAL ====================

function showAudioTranscribeModal(lineNumber) {
    if (lineNumber < 1 || !audioTranscribeModal) return;
    const view = editorRef?.view;
    if (!view) return;
    const doc = view.state.doc;
    if (lineNumber > doc.lines) return;
    const line = doc.line(lineNumber);
    const audioMatch = line.text.match(/\[\[file:(audio\/[^\]]+\.(?:webm|m4a|mp3|wav|ogg))\]/i);
    if (!audioMatch) return;
    audioTranscribeLineNumber = lineNumber;
    audioTranscribeModal.dataset.audioPath = audioMatch[1];
    if (audioTranscribeFilename) audioTranscribeFilename.textContent = audioMatch[1].split("/").pop();
    if (audioTranscribeStatus) audioTranscribeStatus.textContent = "";
    if (audioTranscribeConfirm) audioTranscribeConfirm.disabled = false;
    if (audioTranscribeCancel) audioTranscribeCancel.disabled = false;
    audioTranscribeModal.classList.add("open");
}

function closeAudioTranscribeModal() {
    audioTranscribeModal?.classList.remove("open");
}

audioTranscribeClose?.addEventListener("click", closeAudioTranscribeModal);
audioTranscribeCancel?.addEventListener("click", closeAudioTranscribeModal);
audioTranscribeModal?.addEventListener("click", (event) => {
    if (event.target === audioTranscribeModal) closeAudioTranscribeModal();
});

audioTranscribeConfirm?.addEventListener("click", async () => {
    const audioPath = audioTranscribeModal?.dataset.audioPath;
    if (!audioPath) return;
    if (audioTranscribeStatus) audioTranscribeStatus.textContent = "Transcribing\u2026";
    if (audioTranscribeConfirm) audioTranscribeConfirm.disabled = true;
    if (audioTranscribeCancel) audioTranscribeCancel.disabled = true;
    try {
        const audioResp = await fetch("/" + audioPath);
        if (!audioResp.ok) throw new Error("Failed to fetch audio file");
        const audioBlob = await audioResp.blob();
        const formData = new FormData();
        formData.append("audio", audioBlob, audioPath.split("/").pop());
        const transcribeResp = await fetch("/api/transcribe", {method: "POST", body: formData});
        if (!transcribeResp.ok) throw new Error("Transcription failed");
        const {transcript} = await transcribeResp.json();
        // Insert transcript after the audio line
        const view = editorRef?.view;
        if (view && audioTranscribeLineNumber >= 1) {
            const doc = view.state.doc;
            if (audioTranscribeLineNumber <= doc.lines) {
                const line = doc.line(audioTranscribeLineNumber);
                const insertPos = line.to;
                const insertText = "\n\n" + transcript;
                view.dispatch({changes: {from: insertPos, to: insertPos, insert: insertText}});
            }
        }
        closeAudioTranscribeModal();
    } catch (err) {
        if (audioTranscribeStatus) audioTranscribeStatus.textContent = "\u274c " + err.message;
        if (audioTranscribeConfirm) audioTranscribeConfirm.disabled = false;
        if (audioTranscribeCancel) audioTranscribeCancel.disabled = false;
    }
});
