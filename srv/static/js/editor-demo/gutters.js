import {foldGutter, foldKeymap, keymap} from "./deps.js";

export function createDemoGutters() {
    return [
        foldGutter({
            openText: "▿",
            closedText: "▹",
        }),
        keymap.of(foldKeymap),
    ];
}
