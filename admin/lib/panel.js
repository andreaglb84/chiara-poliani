// Pannello a campi: modifica i dati generali della pagina e gli elenchi ripetuti descritti nello schema.
// Legge e scrive direttamente il DOM dell'editor visuale, quindi le due viste restano allineate.

function h(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
        if (name === "class") element.className = value;
        else if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
        else element.setAttribute(name, value);
    }
    element.append(...children);
    return element;
}

let fieldCounter = 0;

export function createPanel({ root, schema, editor, onChange }) {
    const openSections = new Set(["page"]);
    const templates = new Map();
    let fields = [];
    let cards = [];

    const containerOf = (collection) => editor.document.querySelector(collection.container);
    const itemsOf = (collection) => {
        const container = containerOf(collection);
        return container ? [...container.querySelectorAll(`:scope > ${collection.item}`)] : [];
    };

    // Il testo che segue l'etichetta fissa (per esempio "Per chi") dentro lo stesso elemento.
    function tailAccessor(element, anchor) {
        return {
            read() {
                let text = "";
                for (let node = anchor.nextSibling; node; node = node.nextSibling) text += node.textContent;
                return text.trim();
            },
            write(value) {
                while (anchor.nextSibling) anchor.nextSibling.remove();
                element.append(value);
            },
        };
    }

    function accessorFor(item, field) {
        const element = item.querySelector(field.selector);
        if (!element) return null;
        const anchor = field.after ? element.querySelector(field.after) : null;
        if (anchor) return { element, rich: false, ...tailAccessor(element, anchor) };
        return {
            element,
            rich: true,
            read: () => element.innerHTML,
            write: (value) => {
                element.innerHTML = value;
            },
        };
    }

    function fieldRow(label, accessor) {
        const id = `field-${++fieldCounter}`;
        const input = h("div", {
            class: "field-input",
            contenteditable: "true",
            role: "textbox",
            "aria-labelledby": id,
        });
        const value = () => {
            if (!accessor.rich) return input.textContent;
            const copy = input.cloneNode(true);
            while (copy.lastChild?.nodeName === "BR") copy.lastChild.remove();
            return copy.innerHTML;
        };
        const show = () => {
            const current = accessor.read();
            if (accessor.rich) {
                if (input.innerHTML !== current) input.innerHTML = current;
            } else if (input.textContent !== current) {
                input.textContent = current;
            }
        };
        input.addEventListener("input", () => {
            accessor.write(value());
            onChange();
        });
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter") event.preventDefault();
        });
        input.addEventListener("paste", (event) => {
            event.preventDefault();
            const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/\s*\n\s*/g, " ");
            document.execCommand("insertText", false, text);
        });
        input.addEventListener("focus", () => editor.highlight(accessor.element?.isConnected ? accessor.element : null));
        input.addEventListener("blur", () => editor.highlight(null));
        show();
        fields.push({ input, show });
        return h("div", { class: "field" }, h("span", { class: "field-label", id }, label), input);
    }

    function section(id, label, count, ...content) {
        const summary = h("summary", {}, h("span", {}, label));
        if (count !== null) summary.append(h("span", { class: "count" }, String(count)));
        const details = h("details", { class: "panel-section" }, summary, h("div", { class: "panel-body" }, ...content));
        details.open = openSections.has(id);
        details.addEventListener("toggle", () => {
            if (details.open) openSections.add(id);
            else openSections.delete(id);
        });
        details.dataset.section = id;
        return details;
    }

    function pageSection() {
        const rows = [];
        for (const field of schema.page) {
            const element = editor.document.querySelector(field.selector);
            if (!element) continue;
            rows.push(
                fieldRow(field.label, {
                    element: null,
                    rich: false,
                    read: () => (field.attribute ? element.getAttribute(field.attribute) ?? "" : element.textContent),
                    write: (value) => {
                        if (field.attribute) element.setAttribute(field.attribute, value);
                        else element.textContent = value;
                    },
                })
            );
        }
        return section("page", "Pagina", null, ...rows);
    }

    function structureChanged(collection) {
        editor.refresh();
        onChange();
        openSections.add(collection.id);
        render();
    }

    function move(collection, item, offset) {
        const items = itemsOf(collection);
        const target = items[items.indexOf(item) + offset];
        if (!target) return;
        if (offset < 0) target.before(item);
        else target.after(item);
        structureChanged(collection);
        editor.highlight(item);
    }

    function remove(collection, item, title) {
        if (!confirm(`Eliminare "${title}"?`)) return;
        item.remove();
        structureChanged(collection);
    }

    function add(collection) {
        const items = itemsOf(collection);
        const source = items.at(-1) ?? templates.get(collection.id);
        const container = containerOf(collection);
        if (!source || !container) return;
        const item = source.cloneNode(true);
        item.removeAttribute("data-cms-active");
        for (const field of collection.fields) {
            const accessor = accessorFor(item, field);
            accessor?.write("");
        }
        container.append(item);
        structureChanged(collection);
        const card = cards.find((entry) => entry.item === item)?.card;
        card?.scrollIntoView({ block: "nearest" });
        card?.querySelector(".field-input")?.focus();
    }

    function collectionSection(collection) {
        const items = itemsOf(collection);
        const itemCards = items.map((item, index) => {
            const title = `${collection.itemLabel} ${index + 1}`;
            const button = (label, text, action, disabled = false) => {
                const element = h("button", { type: "button", class: "icon", title: label, "aria-label": `${label}: ${title}`, onclick: action }, text);
                element.disabled = disabled;
                return element;
            };
            const rows = [];
            for (const field of collection.fields) {
                const accessor = accessorFor(item, field);
                if (accessor) rows.push(fieldRow(field.label, accessor));
            }
            const card = h(
                "div",
                { class: "item-card" },
                h(
                    "div",
                    { class: "item-head" },
                    h("span", { class: "item-title" }, title),
                    h(
                        "div",
                        { class: "item-actions" },
                        button("Sposta su", "↑", () => move(collection, item, -1), index === 0),
                        button("Sposta giù", "↓", () => move(collection, item, 1), index === items.length - 1),
                        button("Elimina", "✕", () => remove(collection, item, title))
                    )
                ),
                ...rows
            );
            cards.push({ item, card, sectionId: collection.id });
            return card;
        });
        const addButton = h(
            "button",
            { type: "button", class: "add", onclick: () => add(collection) },
            `Aggiungi ${collection.itemLabel.toLowerCase()}`
        );
        addButton.disabled = !items.length && !templates.has(collection.id);
        return section(collection.id, collection.label, items.length, ...itemCards, addButton);
    }

    function render() {
        fields = [];
        cards = [];
        root.replaceChildren(pageSection(), ...schema.collections.map(collectionSection));
    }

    return {
        // Da chiamare dopo ogni caricamento di una pagina nell'editor.
        reset() {
            templates.clear();
            for (const collection of schema.collections) {
                const first = itemsOf(collection)[0];
                if (first) templates.set(collection.id, first.cloneNode(true));
            }
            render();
        },

        // Riallinea i campi dopo una modifica fatta nella pagina, senza toccare quello in uso.
        sync() {
            for (const field of fields) {
                if (document.activeElement !== field.input) field.show();
            }
        },

        // Mette in evidenza la scheda che corrisponde all'elemento selezionato nella pagina.
        reveal(element) {
            for (const { item, card, sectionId } of cards) {
                const isCurrent = Boolean(element) && item.contains(element);
                card.classList.toggle("is-current", isCurrent);
                if (isCurrent) {
                    openSections.add(sectionId);
                    card.closest("details").open = true;
                    card.scrollIntoView({ block: "nearest" });
                }
            }
        },
    };
}
