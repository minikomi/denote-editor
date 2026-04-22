import {EditorView} from "./deps.js";

export function createGestureLogger() {
    return [EditorView.domEventHandlers({
        pointerdown(event, view) {
            view.dom.dataset.lastGesture = `${event.pointerType}:${event.button}`;
            return false;
        },
    })];
}
