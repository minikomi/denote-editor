import {foldGutter, foldKeymap, keymap} from "./deps.js";

export function createDemoGutters() {
    const buildMarker = (open) => {
        const marker = document.createElement("span");
        marker.className = "cm-foldMarker";
        marker.textContent = open ? "▼" : "▶";
        return marker;
    };

    return [
        foldGutter({
            markerDOM(open) {
                return buildMarker(open);
            },
            // Keep gutter width stable so marker doesn't disappear on fold state changes.
            initialSpacer() {
                return buildMarker(false);
            },
        }),
        keymap.of(foldKeymap),
    ];
}
