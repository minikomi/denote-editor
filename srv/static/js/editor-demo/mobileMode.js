// Mobile / writing mode helpers.
//
// CodeMirror 6 disables native autocorrect / autocapitalize / spellcheck on its
// contenteditable surface by default (spellcheck="false", autocorrect="off",
// autocapitalize="off"). The `createEditor.js` extension layer re-enables those
// for the CM editor. This module additionally lets the user opt into a plain
// `<textarea>` fallback that always has the right attributes for Android/iOS
// keyboards (autocorrect, swipe, autocapitalize, IME composition, etc.) without
// fighting the editor's input/composition/keymap handlers.
//
// Behaviour:
//   - "Use plain mobile editor" preference is stored in localStorage under
//     `denote-editor.usePlainMobileEditor`.
//   - When enabled, the editor mounts a `<textarea>` with mobile-friendly
//     attributes and uses the same save pipeline as the CM editor.
//   - When disabled, the regular CodeMirror editor runs as before.

export const PLAIN_MOBILE_STORAGE_KEY = "denote-editor.usePlainMobileEditor";

export function isAndroidUA(userAgent) {
    if (userAgent) return /Android/i.test(userAgent);
    if (typeof navigator === "undefined") return false;
    return /Android/i.test(navigator.userAgent || "");
}

export function isLikelyMobileDevice() {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    const isMobileUA = /Mobi|Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    const hasTouch =
        (navigator.maxTouchPoints && navigator.maxTouchPoints > 0) ||
        "ontouchstart" in window;
    return isMobileUA || hasTouch;
}

export function shouldDefaultToPlainMobile(userAgent) {
    // Default the plain-textarea mode to "on" only on Android touch devices,
    // where the CM autocorrect problems are most acute. iOS works fine with
    // CM6 in practice and we leave it opt-in there.
    if (!isLikelyMobileDevice()) return false;
    return isAndroidUA(userAgent);
}

export function readPlainMobilePreference() {
    if (typeof localStorage === "undefined") return null;
    try {
        const raw = localStorage.getItem(PLAIN_MOBILE_STORAGE_KEY);
        if (raw === "true") return true;
        if (raw === "false") return false;
        return null;
    } catch (err) {
        return null;
    }
}

export function writePlainMobilePreference(enabled) {
    if (typeof localStorage === "undefined") return;
    try {
        localStorage.setItem(
            PLAIN_MOBILE_STORAGE_KEY,
            enabled ? "true" : "false"
        );
    } catch (err) {
        // Ignore storage failures (private mode, quota).
    }
}

export function resolveUsePlainMobile(userAgent) {
    const stored = readPlainMobilePreference();
    if (stored !== null) return stored;
    return shouldDefaultToPlainMobile(userAgent);
}

// Mount a plain `<textarea>` mobile/prose editor. Returns a controller with the
// same shape used by the CM editor wrapper (view, getDocumentBody, focus, etc.)
// so the save pipeline can read the document text without caring which mode is
// active.
export function mountPlainMobileEditor({mount, initialDoc, onChange, onSelectionChange}) {
    if (!mount) throw new Error("Missing mount for plain mobile editor");

    // Replace any existing children.
    while (mount.firstChild) {
        mount.removeChild(mount.firstChild);
    }
    mount.classList.add("plain-mobile-editor-mount");

    const textarea = document.createElement("textarea");
    textarea.className = "plain-mobile-editor";
    textarea.spellcheck = true;
    // Use setAttribute for autocorrect/autocapitalize because the `autocorrect`
    // property is not reflected in HTMLTextAreaElement. Setting attributes
    // ensures browsers (Safari iOS, Chrome Android) pick up the hints.
    textarea.setAttribute("autocorrect", "on");
    textarea.setAttribute("autocapitalize", "sentences");
    textarea.setAttribute("autocomplete", "on");
    textarea.setAttribute("inputmode", "text");
    textarea.setAttribute("data-gramm", "false");
    textarea.setAttribute("data-gramm_editor", "false");
    textarea.setAttribute("data-enable-grammarly", "false");
    textarea.setAttribute("aria-label", "Note body");
    textarea.value = initialDoc ?? "";

    mount.appendChild(textarea);
    if (typeof mount.classList?.add === "function") {
        mount.classList.add("plain-mobile-editor-mount");
    }

    const fireChange = () => {
        if (typeof onChange === "function") onChange(textarea.value);
    };
    const fireSelection = () => {
        if (typeof onSelectionChange === "function") {
            onSelectionChange({
                start: textarea.selectionStart,
                end: textarea.selectionEnd,
                value: textarea.value,
            });
        }
    };

    textarea.addEventListener("input", fireChange);
    textarea.addEventListener("change", fireChange);
    textarea.addEventListener("selectionchange", fireSelection);
    textarea.addEventListener("keyup", fireSelection);
    textarea.addEventListener("click", fireSelection);
    textarea.addEventListener("focus", fireSelection);

    return {
        view: {
            dom: textarea,
            contentDOM: textarea,
        },
        textarea,
        getDocumentBody() {
            return textarea.value;
        },
        setDocumentBody(value) {
            if (textarea.value === value) return;
            const {selectionStart, selectionEnd} = textarea;
            textarea.value = value ?? "";
            try {
                const max = textarea.value.length;
                textarea.selectionStart = Math.min(selectionStart ?? 0, max);
                textarea.selectionEnd = Math.min(selectionEnd ?? 0, max);
            } catch (err) {
                // Ignore selection restore errors.
            }
        },
        focus() {
            textarea.focus({preventScroll: true});
        },
        blur() {
            textarea.blur();
        },
        destroy() {
            textarea.removeEventListener("input", fireChange);
            textarea.removeEventListener("change", fireChange);
            textarea.removeEventListener("selectionchange", fireSelection);
            textarea.removeEventListener("keyup", fireSelection);
            textarea.removeEventListener("click", fireSelection);
            textarea.removeEventListener("focus", fireSelection);
            if (textarea.parentNode === mount) {
                mount.removeChild(textarea);
            }
            mount.classList.remove("plain-mobile-editor-mount");
        },
    };
}
