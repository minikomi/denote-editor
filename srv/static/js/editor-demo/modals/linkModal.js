import {getLinkAtPos} from "../fields/structure.js";

function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
    }[ch] ?? ch));
}

function getActiveTab() {
    return document.querySelector(".link-tab.active")?.dataset.tab ?? "page";
}

export function createLinkModalController({getView}) {
    const modal = document.getElementById("link-modal");
    if (!modal) return null;

    const pageSearch = document.getElementById("link-page-search");
    const pageResults = document.getElementById("link-page-results");
    const pageSelected = document.getElementById("link-page-selected");
    const pageSelectedTitle = pageSelected?.querySelector(".link-page-selected-title");
    const pageClearBtn = pageSelected?.querySelector(".link-page-clear");
    const pageDescription = document.getElementById("link-page-description");
    const urlInput = document.getElementById("link-url");
    const urlDescription = document.getElementById("link-description");
    const deleteBtn = document.getElementById("link-modal-delete");
    const saveBtn = document.getElementById("link-modal-save");
    const cancelBtn = document.getElementById("link-modal-cancel");
    const closeBtn = document.getElementById("link-modal-close");

    if (!pageSearch || !pageResults || !pageDescription || !urlInput || !urlDescription || !saveBtn) {
        return null;
    }

    let selectedPage = null;
    let editingLink = null;
    let selectionRange = {from: 0, to: 0};
    let selectedText = "";
    let searchTimeout = null;
    let searchAbortController = null;

    const selectTab = (tab) => {
        document.querySelectorAll(".link-tab").forEach((el) => {
            el.classList.toggle("active", el.dataset.tab === tab);
        });
        document.querySelectorAll(".link-tab-content").forEach((panel) => {
            panel.classList.toggle("active", panel.id === `link-tab-${tab}`);
        });
    };

    const setSelectedPage = (page) => {
        selectedPage = page;
        if (selectedPage && pageSelected && pageSelectedTitle) {
            pageSelectedTitle.textContent = selectedPage.title;
            pageSelected.style.display = "";
        } else {
            if (pageSelected) pageSelected.style.display = "none";
        }
    };

    const resetSearch = () => {
        setSelectedPage(null);
        pageSearch.value = "";
        pageResults.innerHTML = "";
        pageResults.classList.remove("has-results");
        pageDescription.value = "";
    };

    const resetUrlFields = () => {
        urlInput.value = "";
        urlDescription.value = "";
    };

    const closeModal = () => {
        modal.classList.remove("open");
    };

    const attachResultHandlers = () => {
        pageResults.querySelectorAll(".link-page-result").forEach((result) => {
            result.addEventListener("click", () => {
                const id = result.dataset.id;
                const title = result.dataset.title;
                if (!id || !title) return;
                setSelectedPage({id, title});
                pageResults.classList.remove("has-results");
            });
        });
        pageResults.querySelectorAll(".link-page-result-create").forEach((result) => {
            result.addEventListener("click", async () => {
                const query = result.dataset.query;
                if (!query) return;
                try {
                    const resp = await fetch("/new", {
                        method: "POST",
                        headers: {"Content-Type": "application/json"},
                        body: JSON.stringify({title: query, tags: "", body: ""}),
                    });
                    if (!resp.ok) throw new Error("Create page failed");
                    const data = await resp.json();
                    setSelectedPage({id: data.id, title: query});
                    pageResults.classList.remove("has-results");
                } catch (err) {
                    console.error("Create page error", err);
                }
            });
        });
    };

    const renderSearchResults = (notes, query) => {
        pageResults.innerHTML = "";
        if (!notes.length) {
            pageResults.classList.toggle("has-results", !!query);
        }
        const exactMatch = notes.some((note) => note.Title.toLowerCase() === query.toLowerCase());
        if (query && !exactMatch) {
            const createDiv = document.createElement("div");
            createDiv.className = "link-page-result link-page-result-create";
            createDiv.dataset.query = query;
            createDiv.innerHTML = `
                <span class="link-page-result-title">Create "${escapeHtml(query)}"</span>
                <span class="link-page-result-meta">New page</span>
            `;
            pageResults.appendChild(createDiv);
        }
        notes.slice(0, 10).forEach((note) => {
            const div = document.createElement("div");
            div.className = "link-page-result";
            div.dataset.id = note.Identifier;
            div.dataset.title = note.Title;
            div.innerHTML = `
                <span class="link-page-result-title">${escapeHtml(note.Title)}</span>
                <span class="link-page-result-meta">${note.DateStr}</span>
            `;
            pageResults.appendChild(div);
        });
        pageResults.classList.toggle("has-results", pageResults.children.length > 0);
        attachResultHandlers();
    };

    const lookupPageById = async (noteId, description) => {
        try {
            const resp = await fetch(`/api/search?q=${encodeURIComponent(noteId)}`);
            if (resp.ok) {
                const notes = await resp.json();
                const note = notes.find((item) => item.Identifier === noteId);
                if (note) {
                    setSelectedPage({id: note.Identifier, title: note.Title});
                    return;
                }
            }
        } catch (err) {
            console.warn("Page lookup failed", err);
        }
        const fallbackTitle = description || noteId;
        setSelectedPage({id: noteId, title: fallbackTitle});
    };

    const open = () => {
        const view = typeof getView === "function" ? getView() : null;
        if (!view) return false;
        const {state} = view;
        const selection = state.selection.main;
        selectionRange = {from: selection.from, to: selection.to};
        selectedText = state.sliceDoc(selection.from, selection.to);
        editingLink = getLinkAtPos(state, selection.head);

        if (searchAbortController) {
            searchAbortController.abort();
            searchAbortController = null;
        }
        resetSearch();
        resetUrlFields();
        setSelectedPage(null);
        pageDescription.value = selectedText;
        urlDescription.value = selectedText;
        document.getElementById("link-modal-delete").style.display = editingLink ? "" : "none";

        if (editingLink) {
            if (editingLink.url.startsWith("denote:")) {
                const noteId = editingLink.url.slice("denote:".length);
                pageDescription.value = editingLink.description ?? "";
                lookupPageById(noteId, editingLink.description ?? "");
                selectTab("page");
            } else {
                urlInput.value = editingLink.url;
                urlDescription.value = editingLink.description ?? "";
                selectTab("url");
            }
        } else {
            selectTab("page");
        }

        modal.classList.add("open");
        pageSearch?.focus();
        return true;
    };

    document.querySelectorAll(".link-tab").forEach((tab) => {
        tab.addEventListener("click", () => selectTab(tab.dataset.tab));
    });

    const runSearch = async () => {
        const query = pageSearch.value.trim();
        if (!query) {
            pageResults.innerHTML = "";
            pageResults.classList.remove("has-results");
            return;
        }
        if (searchAbortController) searchAbortController.abort();
        searchAbortController = new AbortController();
        try {
            const resp = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
                signal: searchAbortController.signal,
            });
            const notes = resp.ok ? await resp.json() : [];
            renderSearchResults(Array.isArray(notes) ? notes : [], query);
        } catch (err) {
            if (err.name !== "AbortError") console.error("Search error", err);
        }
    };

    if (pageSearch) {
        pageSearch.addEventListener("input", () => {
            if (searchTimeout) clearTimeout(searchTimeout);
            searchTimeout = setTimeout(runSearch, 200);
        });
    }

    pageClearBtn?.addEventListener("click", () => setSelectedPage(null));

    const insertLinkText = (linkText) => {
        const view = typeof getView === "function" ? getView() : null;
        if (!view || !linkText) return;
        const {state} = view;
        const range = editingLink ? {from: editingLink.from, to: editingLink.to} : selectionRange;
        const anchor = range.from + linkText.length;
        view.dispatch({
            changes: {from: range.from, to: range.to, insert: linkText},
            selection: {anchor},
            scrollIntoView: true,
        });
    };

    const handleSave = () => {
        const tab = getActiveTab();
        let linkText = "";
        if (tab === "page" && selectedPage) {
            const desc = pageDescription.value.trim() || selectedPage.title;
            linkText = `[[denote:${selectedPage.id}][${desc}]]`;
        } else if (tab === "url") {
            const url = urlInput.value.trim();
            const desc = urlDescription.value.trim();
            if (url) linkText = desc ? `[[${url}][${desc}]]` : `[[${url}]]`;
        }
        if (linkText) {
            insertLinkText(linkText);
            closeModal();
        }
    };

    const handleDelete = () => {
        if (!editingLink) return;
        const view = typeof getView === "function" ? getView() : null;
        if (!view) return;
        view.dispatch({
            changes: {from: editingLink.from, to: editingLink.to, insert: ""},
            selection: {anchor: editingLink.from},
            scrollIntoView: true,
        });
        closeModal();
    };

    saveBtn?.addEventListener("click", handleSave);
    deleteBtn?.addEventListener("click", handleDelete);
    cancelBtn?.addEventListener("click", closeModal);
    closeBtn?.addEventListener("click", closeModal);
    modal.addEventListener("click", (event) => {
        if (event.target === modal) closeModal();
    });

    return {open};
}
