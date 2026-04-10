import {createEditor} from "./editor-demo/createEditor.js";
import {createCommandRegistry, registerDemoCommands} from "./editor-demo/commands.js";
import {createTableEditorModal} from "./editor-demo/tableEditor.js";
import {createLinkModalController} from "./editor-demo/modals/linkModal.js";
import {createMobileGestureHandler} from "./editor-demo/mobileGestures.js";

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
    onRequestTableEditor: () => tableEditor?.open(),
});
editorRef = editor;
createMobileGestureHandler({
    getView,
    runCommand: (name) => registry.run(name, {view: editor.view}),
});

const run = (command) => {
    if (!command) return;
    registry.run(command, {view: editor.view});
};

const toolbarActions = new Map([
    ["heading", "demo.toggleHeadingLevel"],
    ["list", "demo.toggleList"],
    ["link", "demo.openLinkModal"],
    ["todo-cycle", "demo.cycleTodo"],
    ["move-up", "demo.moveBlockUp"],
    ["move-down", "demo.moveBlockDown"],
    ["cycle-fold", "demo.cycleFold"],
    ["table", () => tableEditor?.open()],
]);

document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const action = btn.getAttribute("data-action");
        if (!action) return;
        const handler = toolbarActions.get(action);
        if (!handler) return;
        if (typeof handler === "string") {
            run(handler);
        } else if (typeof handler === "function") {
            handler();
        }
        editor.view.focus();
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
