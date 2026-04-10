import {smartIndentCommand, smartDedentCommand} from "./keymap.js";
import {getLineStructure} from "./fields/structure.js";

const DOUBLE_TAP_WINDOW = 400;
const TAP_MOVEMENT_THRESHOLD = 15;
const SWIPE_THRESHOLD = 50;

export function createMobileGestureHandler({getView, runCommand}) {
    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let swipeTarget = null;
    let lastTapTime = 0;
    let lastTapLine = null;

    const getLineInfoAtCoords = (view, clientX, clientY) => {
        const pos = view.posAtCoords({x: clientX, y: clientY});
        if (pos == null) return null;
        const line = view.state.doc.lineAt(pos);
        const structure = getLineStructure(view.state, line.from);
        return {line, structure};
    };

    const setCursorToLine = (view, line) => {
        view.dispatch({
            selection: {anchor: line.from},
            scrollIntoView: false,
        });
    };

    const handleDoubleTap = (lineInfo) => {
        const view = typeof getView === "function" ? getView() : null;
        if (!view || !lineInfo?.line) return;
        if (!lineInfo.structure || (lineInfo.structure.kind !== "heading" && lineInfo.structure.kind !== "list")) {
            return;
        }
        setCursorToLine(view, lineInfo.line);
        view.focus();
        if (typeof runCommand === "function") {
            runCommand("demo.cycleTodo");
        }
    };

    const handleSwipe = (lineInfo, deltaX) => {
        const view = typeof getView === "function" ? getView() : null;
        if (!view || !lineInfo?.line) return;
        if (!lineInfo.structure || (lineInfo.structure.kind !== "heading" && lineInfo.structure.kind !== "list")) {
            return;
        }
        setCursorToLine(view, lineInfo.line);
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
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        touchStartTime = Date.now();
        if (touchStartX < 30) {
            swipeTarget = "edge";
            return;
        }
        const view = typeof getView === "function" ? getView() : null;
        if (!view) {
            swipeTarget = null;
            return;
        }
        const info = getLineInfoAtCoords(view, touch.clientX, touch.clientY);
        swipeTarget = info ? {line: info.line.number, info} : null;
    }, {passive: true});

    document.addEventListener("touchmove", (event) => {
        if (!swipeTarget) return;
        const touch = event.touches[0];
        if (!touch) return;
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        if (Math.abs(deltaY) > Math.abs(deltaX) + 10) {
            swipeTarget = null;
        }
    }, {passive: true});

    const clearTarget = () => {
        swipeTarget = null;
    };

    document.addEventListener("touchcancel", clearTarget, {passive: true});

    document.addEventListener("touchend", (event) => {
        if (!swipeTarget) return;
        const touch = event.changedTouches[0];
        if (!touch) {
            clearTarget();
            return;
        }
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        const deltaTime = Date.now() - touchStartTime;

        if (Math.abs(deltaX) < TAP_MOVEMENT_THRESHOLD && Math.abs(deltaY) < TAP_MOVEMENT_THRESHOLD && deltaTime < 300) {
            if (swipeTarget !== "edge") {
                const now = Date.now();
                if (lastTapLine === swipeTarget.line && now - lastTapTime < DOUBLE_TAP_WINDOW) {
                    handleDoubleTap(swipeTarget.info);
                    lastTapTime = 0;
                    lastTapLine = null;
                } else {
                    lastTapTime = now;
                    lastTapLine = swipeTarget.line;
                }
            }
            clearTarget();
            return;
        }

        if (Math.abs(deltaX) >= SWIPE_THRESHOLD && Math.abs(deltaY) <= Math.abs(deltaX) && deltaTime <= 500) {
            if (swipeTarget === "edge" && deltaX > SWIPE_THRESHOLD) {
                window.location.href = "/";
            } else if (swipeTarget?.info) {
                handleSwipe(swipeTarget.info, deltaX);
            }
        }

        clearTarget();
    }, {passive: true});
}
