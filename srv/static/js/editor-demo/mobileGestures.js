import {smartIndentCommand, smartDedentCommand} from "./keymap.js";
import {getLineStructure} from "./fields/structure.js";

const DOUBLE_TAP_WINDOW = 400;
const FIRST_TAP_FOCUS_DELAY = 320;
const CARET_PROXIMITY_PX = 22;
const LONG_PRESS_WINDOW = 500;
const TAP_MOVEMENT_THRESHOLD = 15;
const SWIPE_THRESHOLD = 50;
const TABLE_LINE_RE = /^\s*\|.*\|\s*$/;

export function createMobileGestureHandler({
    getView,
    runCommand,
    onLongPressTodo,
    onLongPressImage,
    onTapTable,
}) {
    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let touchStartedInEditor = false;
    let swipeTarget = null;
    let lastTapTime = 0;
    let lastTapLine = null;
    let longPressTimer = null;
    let longPressLine = null;
    let longPressConsumed = false;
    let suppressContextMenuUntil = 0;
    let suppressSelectionUntil = 0;
    let blockFocusUntil = 0;

    const armContextMenuSuppression = (durationMs = 700) => {
        suppressContextMenuUntil = Date.now() + durationMs;
    };

    const armSelectionSuppression = (durationMs = 700) => {
        suppressSelectionUntil = Date.now() + durationMs;
    };

    const clearDomSelection = () => {
        const selection = window.getSelection?.();
        if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
            selection.removeAllRanges();
        }
    };

    const clearLongPress = () => {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
        longPressLine = null;
        longPressConsumed = false;
    };

    const getLineInfoAtCoords = (view, clientX, clientY) => {
        const pos = view.posAtCoords({x: clientX, y: clientY});
        if (pos == null) return null;
        const line = view.state.doc.lineAt(pos);
        const structure = getLineStructure(view.state, line.from);
        return {line, structure, pos};
    };

    const setCursorToPos = (view, pos) => {
        view.dispatch({
            selection: {anchor: pos},
            scrollIntoView: false,
        });
    };

    const isTapNearCaret = (view, touchX, touchY, tappedLineNumber) => {
        const head = view.state.selection.main.head;
        const caretLine = view.state.doc.lineAt(head).number;
        if (caretLine !== tappedLineNumber) return false;
        const caretRect = view.coordsAtPos(head);
        if (!caretRect) return false;
        const dx = Math.abs(touchX - caretRect.left);
        const dy = Math.abs(touchY - ((caretRect.top + caretRect.bottom) / 2));
        return dx <= CARET_PROXIMITY_PX && dy <= CARET_PROXIMITY_PX;
    };

    const handleDoubleTap = (lineInfo) => {
        const view = typeof getView === "function" ? getView() : null;
        if (!view || !lineInfo?.line) return;
        if (!lineInfo.structure || (lineInfo.structure.kind !== "heading" && lineInfo.structure.kind !== "list")) {
            return;
        }
        setCursorToPos(view, lineInfo.pos ?? lineInfo.line.from);
        view.focus();
        if (typeof runCommand === "function") {
            runCommand("demo.cycleTodo");
        }
        // Match requested UX: consume gesture action then drop editor focus.
        view.contentDOM?.blur();
    };

    const handleSwipe = (lineInfo, deltaX) => {
        const view = typeof getView === "function" ? getView() : null;
        if (!view || !lineInfo?.line) return;
        if (!lineInfo.structure || (lineInfo.structure.kind !== "heading" && lineInfo.structure.kind !== "list")) {
            return;
        }
        setCursorToPos(view, lineInfo.pos ?? lineInfo.line.from);
        view.focus();
        if (deltaX > 0) {
            smartIndentCommand(view);
        } else {
            smartDedentCommand(view);
        }
    };

    document.addEventListener("touchstart", (event) => {
        const touch = event.touches[0];
        if (!touch) return;

        const view = typeof getView === "function" ? getView() : null;
        touchStartedInEditor = Boolean(view?.dom && view.dom.contains(event.target));
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        touchStartTime = Date.now();
        clearLongPress();

        if (touchStartX < 30) {
            swipeTarget = "edge";
            return;
        }
        if (!touchStartedInEditor || !view) {
            swipeTarget = null;
            return;
        }

        const info = getLineInfoAtCoords(view, touch.clientX, touch.clientY);
        swipeTarget = info ? {line: info.line.number, info} : null;
        if (!swipeTarget?.info) return;

        const now = Date.now();
        const isGestureLine = swipeTarget.info.structure &&
            (swipeTarget.info.structure.kind === "heading" || swipeTarget.info.structure.kind === "list");
        const isHeadingLine = swipeTarget.info.structure?.kind === "heading";
        if (isGestureLine && now - lastTapTime < DOUBLE_TAP_WINDOW && lastTapLine === swipeTarget.line) {
            // Only consume second tap; first tap remains native cursor placement.
            armContextMenuSuppression(900);
            armSelectionSuppression(900);
            clearDomSelection();
            event.preventDefault();
        } else if (isHeadingLine && isTapNearCaret(view, touchStartX, touchStartY, swipeTarget.line)) {
            // Experiment: briefly block focus only when tapping directly near current caret.
            blockFocusUntil = now + FIRST_TAP_FOCUS_DELAY;
            view.contentDOM?.blur();
            event.preventDefault();
        }

        const lineText = swipeTarget.info.line.text ?? "";
        const isTodoHeading = /^\*+\s+(TODO|DOING|WAITING|NEXT|STARTED)\s/.test(lineText);
        const isImageLine = /\[\[file:(images\/[^\]]+\.(?:jpg|jpeg|png|gif|webp))\]/i.test(lineText);
        if (!isTodoHeading && !isImageLine) return;

        // Suppress Android long-press text/context menus while we wait for gesture resolution.
        armContextMenuSuppression(LONG_PRESS_WINDOW + 1000);
        armSelectionSuppression(LONG_PRESS_WINDOW + 1000);
        const targetLine = swipeTarget.line;
        longPressLine = targetLine;
        longPressTimer = setTimeout(() => {
            if (!swipeTarget?.info || longPressLine !== targetLine) return;
            longPressConsumed = true;
            armContextMenuSuppression(700);
            armSelectionSuppression(700);
            clearDomSelection();
            const activeView = typeof getView === "function" ? getView() : null;
            activeView?.contentDOM?.blur();
            if (isTodoHeading && typeof onLongPressTodo === "function") {
                onLongPressTodo(swipeTarget.info);
            } else if (isImageLine && typeof onLongPressImage === "function") {
                onLongPressImage(swipeTarget.info);
            }
        }, LONG_PRESS_WINDOW);
    }, {passive: false});

    document.addEventListener("touchmove", (event) => {
        const touch = event.touches[0];
        if (!touch) return;
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        if (Math.abs(deltaX) > 10 || Math.abs(deltaY) > 10) {
            clearLongPress();
        }
        if (!swipeTarget) return;
        if (Math.abs(deltaY) > Math.abs(deltaX) + 10) {
            swipeTarget = null;
        }
    }, {passive: true});

    const clearTarget = () => {
        clearLongPress();
        swipeTarget = null;
        touchStartedInEditor = false;
    };

    document.addEventListener("touchcancel", clearTarget, {passive: true});

    document.addEventListener("touchend", (event) => {
        const hadLongPress = longPressConsumed;
        clearLongPress();
        if (!swipeTarget) return;

        const touch = event.changedTouches[0];
        if (!touch) {
            clearTarget();
            return;
        }
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        const deltaTime = Date.now() - touchStartTime;

        if (hadLongPress) {
            event.preventDefault();
            clearTarget();
            return;
        }

        // Tap / double tap branch.
        if (Math.abs(deltaX) < TAP_MOVEMENT_THRESHOLD && Math.abs(deltaY) < TAP_MOVEMENT_THRESHOLD && deltaTime < 300) {
            if (swipeTarget !== "edge" && swipeTarget?.line != null) {
                const lineText = swipeTarget.info?.line?.text ?? "";
                if (
                    touchStartedInEditor &&
                    typeof onTapTable === "function" &&
                    window.innerWidth <= 600 &&
                    TABLE_LINE_RE.test(lineText)
                ) {
                    event.preventDefault();
                    onTapTable(swipeTarget.info);
                    clearTarget();
                    return;
                }

                const now = Date.now();
                if (now - lastTapTime < DOUBLE_TAP_WINDOW && lastTapLine === swipeTarget.line) {
                    event.preventDefault();
                    armContextMenuSuppression(600);
                    armSelectionSuppression(600);
                    clearDomSelection();
                    handleDoubleTap(swipeTarget.info);
                    lastTapTime = 0;
                    lastTapLine = null;
                } else {
                    // Record first tap only; do not consume it.
                    lastTapTime = now;
                    lastTapLine = swipeTarget.line;
                }
            }
            clearTarget();
            return;
        }

        // Swipe branch.
        if (Math.abs(deltaX) >= SWIPE_THRESHOLD && Math.abs(deltaY) <= Math.abs(deltaX) && deltaTime <= 500) {
            if (swipeTarget === "edge" && deltaX > SWIPE_THRESHOLD) {
                window.location.href = "/";
            } else if (swipeTarget?.info) {
                handleSwipe(swipeTarget.info, deltaX);
            }
        }

        clearTarget();
    }, {passive: false});

    document.addEventListener("contextmenu", (event) => {
        if (Date.now() >= suppressContextMenuUntil) return;
        const view = typeof getView === "function" ? getView() : null;
        if (!view?.dom) return;
        if (view.dom.contains(event.target)) {
            event.preventDefault();
        }
    }, {capture: true});

    document.addEventListener("selectionchange", () => {
        if (Date.now() >= suppressSelectionUntil) return;
        const view = typeof getView === "function" ? getView() : null;
        if (!view?.dom) return;
        const selection = window.getSelection?.();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
        const {anchorNode, focusNode} = selection;
        if ((anchorNode && view.dom.contains(anchorNode)) || (focusNode && view.dom.contains(focusNode))) {
            clearDomSelection();
        }
    }, {capture: true});

    document.addEventListener("focusin", (event) => {
        if (Date.now() >= blockFocusUntil) return;
        const view = typeof getView === "function" ? getView() : null;
        if (!view?.dom) return;
        if (view.dom.contains(event.target)) {
            view.contentDOM?.blur();
        }
    }, {capture: true});
}
