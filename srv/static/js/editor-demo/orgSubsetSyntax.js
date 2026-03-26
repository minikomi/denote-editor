import {markdown, markdownLanguage} from "./deps.js";

export function orgSubsetSyntax() {
    return markdown({
        base: markdownLanguage,
        extensions: [],
    });
}
