// Editor visuale: mostra la pagina in un iframe e rende modificabili i testi sul posto.
// Il DOM dell'iframe è la fonte del contenuto; serialize() lo riporta a HTML pulito.

const XHTML = "http://www.w3.org/1999/xhtml";
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);
const MULTILINE_TAGS = new Set(["P", "DD", "LI", "BLOCKQUOTE", "FIGCAPTION", "DIV"]);
const HOST = '[contenteditable="true"]';

const EDIT_STYLE = `
html { scroll-behavior: auto !important; }
[contenteditable] { outline: 1px dashed transparent; outline-offset: 3px; border-radius: 2px; cursor: text; }
[contenteditable]:hover { outline-color: rgba(42, 117, 86, 0.6); }
[contenteditable]:focus { outline: 2px solid #2A7556; }
[contenteditable]:empty::before { content: attr(data-cms-placeholder); opacity: 0.45; }
[data-cms-active] { outline: 3px solid #F4B81C !important; outline-offset: 4px; }
`;

export function createEditor({ frame, schema, onChange, onFocus, onContext, onSave }) {
    let doc = null;
    const noteSelector = `.${schema.draftNote.className}`;

    // Gli script della pagina non devono girare durante la modifica: cambierebbero il DOM che poi viene
    // salvato. Restano nel documento con un type inerte e vengono ripristinati da serialize().
    function prepare(html) {
        const parsed = new DOMParser().parseFromString(html, "text/html");
        for (const script of parsed.querySelectorAll("script")) {
            script.setAttribute("data-cms-type", script.getAttribute("type") ?? "");
            script.setAttribute("type", "text/plain");
        }
        const policy = parsed.createElement("meta");
        policy.setAttribute("http-equiv", "Content-Security-Policy");
        policy.setAttribute("content", "script-src 'none'");
        policy.setAttribute("data-cms", "");
        parsed.head.prepend(policy);

        const style = parsed.createElement("style");
        style.setAttribute("data-cms", "");
        style.textContent = EDIT_STYLE;
        parsed.head.append(style);
        return `<!DOCTYPE html>\n${parsed.documentElement.outerHTML}`;
    }

    function load(html) {
        return new Promise((resolve) => {
            frame.addEventListener(
                "load",
                () => {
                    doc = frame.contentDocument;
                    refresh();
                    bind();
                    resolve();
                },
                { once: true }
            );
            frame.srcdoc = prepare(html);
        });
    }

    // I campi dello schema sono sempre modificabili per intero, anche quando contengono solo un link
    // o una nota: così si può scrivere anche fuori da quell'elemento.
    function schemaHosts() {
        const hosts = new Set(doc.querySelectorAll(schema.paragraphs));
        for (const collection of schema.collections) {
            const container = doc.querySelector(collection.container);
            if (!container) continue;
            for (const item of container.querySelectorAll(`:scope > ${collection.item}`)) {
                for (const field of collection.fields) {
                    const element = item.querySelector(field.selector);
                    if (element) hosts.add(element);
                }
            }
        }
        return hosts;
    }

    function hasOwnText(element) {
        for (const node of element.childNodes) {
            if (node.nodeType === Node.TEXT_NODE && node.nodeValue.trim()) return true;
        }
        return false;
    }

    // Diventa modificabile l'elemento più esterno che contiene testo proprio; i suoi discendenti
    // (grassetti, link, note) si modificano al suo interno.
    function refresh(root = doc.body) {
        const forced = schemaHosts();
        const visit = (element) => {
            if (element.namespaceURI !== XHTML || SKIPPED_TAGS.has(element.tagName)) return;
            if (forced.has(element) || element.hasAttribute("contenteditable") || hasOwnText(element)) {
                element.setAttribute("contenteditable", "true");
                element.setAttribute("data-cms-placeholder", "Scrivi qui");
                return;
            }
            for (const child of element.children) visit(child);
        };
        if (!root.closest(HOST)) visit(root);
    }

    function elementOf(node) {
        if (!node) return null;
        return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    }

    function context() {
        const selection = doc.getSelection();
        const element = elementOf(selection?.rangeCount ? selection.anchorNode : null);
        const host = element?.closest(HOST) ?? null;
        if (!host) return { host: null, link: null, note: null, paragraph: null };
        return {
            host,
            link: element.closest("a"),
            note: element.closest(noteSelector),
            paragraph: host.matches(schema.paragraphs) ? host : null,
        };
    }

    const emitContext = () => onContext?.(context());

    function changed() {
        onChange?.();
        emitContext();
    }

    function placeCaret(element, atEnd) {
        element.focus();
        const range = doc.createRange();
        range.selectNodeContents(element);
        range.collapse(!atEnd);
        const selection = doc.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }

    function exec(command, value) {
        frame.contentWindow.focus();
        doc.execCommand(command, false, value);
        changed();
    }

    function emptyCopy(element) {
        const copy = element.cloneNode(false);
        copy.removeAttribute("data-cms-active");
        return copy;
    }

    function splitParagraph(host) {
        const selection = doc.getSelection();
        const caret = selection.getRangeAt(0);
        caret.deleteContents();
        const tail = doc.createRange();
        tail.selectNodeContents(host);
        tail.setStart(caret.endContainer, caret.endOffset);
        const next = emptyCopy(host);
        next.append(tail.extractContents());
        host.after(next);
        placeCaret(next, false);
        changed();
    }

    function onKeyDown(event) {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            onSave?.();
            return;
        }
        const host = elementOf(event.target)?.closest(HOST);
        if (!host || event.isComposing) return;
        const isParagraph = host.matches(schema.paragraphs);

        if (event.key === "Enter") {
            event.preventDefault();
            if (isParagraph && !event.shiftKey) splitParagraph(host);
            else if (MULTILINE_TAGS.has(host.tagName)) exec("insertLineBreak");
            return;
        }
        // Backspace su un paragrafo vuoto lo elimina e torna alla fine di quello precedente.
        const previous = host.previousElementSibling;
        if (event.key === "Backspace" && isParagraph && !host.textContent && previous?.matches(schema.paragraphs)) {
            event.preventDefault();
            host.remove();
            placeCaret(previous, true);
            changed();
        }
    }

    function onPaste(event) {
        event.preventDefault();
        const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/\s*\n\s*/g, " ");
        doc.execCommand("insertText", false, text);
    }

    function bind() {
        doc.addEventListener("input", () => onChange?.());
        doc.addEventListener("focusin", (event) => {
            onFocus?.(elementOf(event.target)?.closest(HOST) ?? null);
            emitContext();
        });
        doc.addEventListener("selectionchange", emitContext);
        doc.addEventListener("click", (event) => {
            // In modifica i link non si seguono: un clic li seleziona per cambiarne testo e indirizzo.
            if (elementOf(event.target)?.closest("a")) event.preventDefault();
            emitContext();
        });
        doc.addEventListener("submit", (event) => event.preventDefault());
        doc.addEventListener("keydown", onKeyDown);
        doc.addEventListener("paste", onPaste);
        doc.addEventListener("drop", (event) => event.preventDefault());
        doc.addEventListener("dragstart", (event) => event.preventDefault());
    }

    function renameElement(element, tagName) {
        const replacement = element.ownerDocument.createElement(tagName);
        replacement.append(...element.childNodes);
        element.replaceWith(replacement);
    }

    // Toglie ciò che l'editor del browser lascia nei testi modificati.
    function cleanHost(host) {
        host.querySelectorAll("b").forEach((element) => renameElement(element, "strong"));
        host.querySelectorAll("i").forEach((element) => renameElement(element, "em"));
        while (host.lastChild?.nodeName === "BR") host.lastChild.remove();
        const walker = host.ownerDocument.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            // Chrome inserisce spazi non separabili quando si digitano spazi a fine riga o consecutivi.
            walker.currentNode.nodeValue = walker.currentNode.nodeValue.replace(/\u00a0/g, " ");
        }
        host.normalize();
        const first = host.firstChild;
        const last = host.lastChild;
        if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = first.nodeValue.trimStart();
        if (last?.nodeType === Node.TEXT_NODE) last.nodeValue = last.nodeValue.trimEnd();
    }

    function serialize() {
        const root = doc.documentElement.cloneNode(true);
        root.querySelectorAll("[data-cms]").forEach((element) => element.remove());
        for (const script of root.querySelectorAll("script[data-cms-type]")) {
            const type = script.getAttribute("data-cms-type");
            if (type) script.setAttribute("type", type);
            else script.removeAttribute("type");
        }
        root.querySelectorAll("[contenteditable]").forEach((host) => {
            cleanHost(host);
            host.removeAttribute("contenteditable");
        });
        for (const element of root.querySelectorAll("*")) {
            for (const name of element.getAttributeNames()) {
                if (name.startsWith("data-cms-")) element.removeAttribute(name);
            }
        }
        // Niente a capo finale: il parser lo sposterebbe dentro body e la pagina crescerebbe a ogni salvataggio.
        return `<!DOCTYPE html>\n${root.outerHTML}`;
    }

    function highlight(element) {
        doc.querySelectorAll("[data-cms-active]").forEach((active) => active.removeAttribute("data-cms-active"));
        if (!element) return;
        element.setAttribute("data-cms-active", "");
        element.scrollIntoView({ block: "center", behavior: "smooth" });
    }

    function addLink() {
        const selection = doc.getSelection();
        if (!selection.isCollapsed) return exec("createLink", "#");
        const host = context().host;
        if (!host) return;
        const before = doc.createRange();
        before.selectNodeContents(host);
        before.setEnd(selection.anchorNode, selection.anchorOffset);
        exec("insertHTML", `${/\S$/.test(before.toString()) ? " " : ""}<a href="#">testo del link</a>`);
    }

    function updateLink(link, { href, newTab }) {
        link.setAttribute("href", href);
        if (newTab) {
            link.setAttribute("target", "_blank");
            link.setAttribute("rel", "noopener");
        } else {
            link.removeAttribute("target");
            link.removeAttribute("rel");
        }
        onChange?.();
    }

    function unwrap(element) {
        const parent = element.parentElement;
        element.replaceWith(...element.childNodes);
        parent.normalize();
        refresh(parent);
        changed();
    }

    function addNote() {
        frame.contentWindow.focus();
        const selection = doc.getSelection();
        if (!selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        const note = doc.createElement("span");
        note.className = schema.draftNote.className;
        if (range.collapsed) {
            note.textContent = schema.draftNote.defaultText;
            range.insertNode(note);
            note.before(" ");
        } else {
            note.append(range.extractContents());
            range.insertNode(note);
        }
        selection.selectAllChildren(note);
        changed();
    }

    function removeNote(note) {
        const parent = note.parentElement;
        const before = note.previousSibling;
        if (before?.nodeType === Node.TEXT_NODE && !note.nextSibling) before.nodeValue = before.nodeValue.trimEnd();
        note.remove();
        parent.normalize();
        changed();
    }

    function addParagraph(paragraph) {
        const next = emptyCopy(paragraph);
        paragraph.after(next);
        placeCaret(next, false);
        changed();
    }

    function removeParagraph(paragraph) {
        const neighbor = [paragraph.previousElementSibling, paragraph.nextElementSibling].find((sibling) =>
            sibling?.matches(schema.paragraphs)
        );
        paragraph.remove();
        if (neighbor) placeCaret(neighbor, true);
        changed();
    }

    return {
        load,
        serialize,
        refresh,
        highlight,
        context: () => context(),
        get document() {
            return doc;
        },
        bold: () => exec("bold"),
        italic: () => exec("italic"),
        addLink,
        updateLink,
        removeLink: unwrap,
        addNote,
        unwrapNote: unwrap,
        removeNote,
        addParagraph,
        removeParagraph,
    };
}
