import {keymap, defaultKeymap, historyKeymap} from "./deps.js";

export function createDemoKeymap(registry) {
    const wrap = (name) => (view) => registry.run(name, {view});
    return [keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        {key: "Mod-Enter", run: wrap("demo.insertHeadingBelow")},
        {key: "Shift-Enter", run: wrap("demo.insertListItem")},
        {key: "Mod-Shift-t", run: wrap("demo.toggleTodoKeyword")},
    ])];
}
