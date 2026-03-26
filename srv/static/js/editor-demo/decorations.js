import {StateField, EditorView, Decoration} from "./deps.js";

export function createDemoDecorations() {
    const decorationField = StateField.define({
        create() {
            return Decoration.none;
        },
        update(value) {
            return value;
        },
        provide: (field) => EditorView.decorations.from(field),
    });
    return [decorationField];
}
