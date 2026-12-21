import { config } from "./config.js";
import { schema } from "./schema.js";
import { createClient } from "./lib/github.js";
import { readPayload, writePayload, hashPassword, encode, decode } from "./lib/staticrypt.js";
import { createEditor } from "./lib/editor.js";
import { createPanel } from "./lib/panel.js";

const $ = (id) => document.getElementById(id);
const SESSION_KEY = "cms-session";
const dateFormat = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });

// client, key (password già derivata), fileSha, protectedHtml (pagina cifrata), savedHtml (ultimo
// contenuto salvato), baseline (sezioni al salvataggio), dirty, ahead, pendingMessage, context.
const state = { dirty: false, ahead: null, context: null, pendingMessage: null };

// ---------- messaggi ----------

function describe(error) {
    switch (error?.name === "GitHubError" ? error.status : null) {
        case 0:
            return "Connessione a GitHub non riuscita. Controlla la rete e riprova.";
        case 401:
            return "Token GitHub non valido o scaduto.";
        case 403:
            return "Il token non ha i permessi necessari: serve Contents in lettura e scrittura su questo repository.";
        case 404:
            return "Repository, branch o file non raggiungibile con questo token.";
        case 409:
            return "La pagina è stata modificata da un'altra sessione dopo l'apertura. Ricarica l'admin per vedere l'ultima versione.";
        case null:
            return error?.message ?? String(error);
        default:
            return `Errore di GitHub (${error.status}): ${error.message}`;
    }
}

let toastTimer;
function toast(message, kind = "info") {
    const element = $("toast");
    element.textContent = message;
    element.dataset.kind = kind;
    element.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (element.hidden = true), kind === "error" ? 9000 : 4000);
}

function showError(id, message) {
    $(id).textContent = message ?? "";
    $(id).hidden = !message;
}

// ---------- sessione ----------

function loadSession() {
    try {
        return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? localStorage.getItem(SESSION_KEY));
    } catch {
        return null;
    }
}

function storeSession(session, remember) {
    clearSession();
    (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, JSON.stringify(session));
}

function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(SESSION_KEY);
}

// Verifica token e password leggendo e decifrando la bozza. Nel browser resta solo la chiave derivata,
// mai la password in chiaro.
async function connect(token, { password, key }) {
    const client = createClient({ ...config, token });
    await client.getRepo();
    const file = await client.readFile(config.contentPath, config.draftBranch);
    const payload = readPayload(file.text);
    const derived = key ?? (await hashPassword(password, payload.salt));
    const html = await decode(payload.signedMessage, derived);
    if (html === null) throw new Error("Password della pagina errata.");
    Object.assign(state, { client, key: derived, fileSha: file.sha, protectedHtml: file.text, savedHtml: html });
    return { token, key: derived };
}

// ---------- editor ----------

const editor = createEditor({
    frame: $("edit-frame"),
    schema,
    onChange() {
        setDirty(true);
        panel.sync();
    },
    onFocus: (element) => panel.reveal(element),
    onContext: updateToolbar,
    onSave: openSaveDialog,
});

const panel = createPanel({
    root: $("panel"),
    schema,
    editor,
    onChange: () => setDirty(true),
});

// Contenuto di ogni parte della pagina, per capire cosa è cambiato e proporre il messaggio del commit.
function sectionMap(html) {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const map = new Map();
    map.set("titolo e descrizione", `${parsed.title}|${parsed.querySelector('meta[name="description"]')?.content}`);
    const header = parsed.querySelector("body > header");
    if (header) map.set("intestazione", header.innerHTML);
    for (const section of parsed.querySelectorAll("main > section")) {
        map.set(section.querySelector("h2")?.textContent.trim() || "apertura", section.innerHTML);
    }
    const footer = parsed.querySelector("body > footer");
    if (footer) map.set("piè di pagina", footer.innerHTML);
    return map;
}

function changedSections() {
    const current = sectionMap(editor.serialize());
    return [...current.keys()].filter((name) => current.get(name) !== state.baseline.get(name));
}

async function loadIntoEditor(html) {
    await editor.load(html);
    panel.reset();
    state.context = null;
    updateToolbar(editor.context());
    const targets = [...editor.document.querySelectorAll("section[id]")];
    $("link-targets").replaceChildren(...targets.map((section) => new Option(`#${section.id}`)));
}

function setDirty(dirty) {
    state.dirty = dirty;
    $("save").disabled = !dirty;
    $("discard").disabled = !dirty;
    renderStatus();
}

function renderStatus() {
    const status = $("status");
    if (state.dirty) {
        status.dataset.state = "dirty";
        status.textContent = "Modifiche non salvate";
    } else if (state.ahead === null) {
        status.dataset.state = "";
        status.textContent = "";
    } else if (state.ahead > 0) {
        status.dataset.state = "draft";
        status.textContent = state.ahead === 1 ? "1 versione da pubblicare" : `${state.ahead} versioni da pubblicare`;
    } else {
        status.dataset.state = "live";
        status.textContent = "Tutto pubblicato";
    }
}

async function refreshAhead() {
    try {
        state.ahead = await state.client.countAhead(config.liveBranch, config.draftBranch);
    } catch {
        state.ahead = null;
    }
    renderStatus();
}

// ---------- barra degli strumenti ----------

function updateToolbar(context) {
    // Mentre si scrive nei campi della barra la selezione nella pagina non è affidabile: si tiene l'ultima.
    if ($("toolbar").contains(document.activeElement) && document.activeElement !== document.body && state.context?.host?.isConnected) {
        return;
    }
    state.context = context;
    const { host, link, note, paragraph } = context;
    for (const button of document.querySelectorAll("#format-tools [data-cmd]")) {
        button.disabled = button.dataset.cmd.startsWith("paragraph") ? !paragraph : !host;
    }
    $("tool-hint").hidden = Boolean(host);

    $("link-tools").hidden = !link;
    if (link) {
        $("link-href").value = link.getAttribute("href") ?? "";
        $("link-newtab").checked = link.getAttribute("target") === "_blank";
        $("link-remove").hidden = link === host;
    }
    $("note-tools").hidden = !note;
}

function refreshContext() {
    state.context = null;
    updateToolbar(editor.context());
}

const commands = {
    bold: () => editor.bold(),
    italic: () => editor.italic(),
    link() {
        editor.addLink();
        refreshContext();
        if (state.context.link) {
            $("link-href").focus();
            $("link-href").select();
        }
    },
    note: () => editor.addNote(),
    "paragraph-add": () => state.context.paragraph && editor.addParagraph(state.context.paragraph),
    "paragraph-remove": () => state.context.paragraph && editor.removeParagraph(state.context.paragraph),
};

function bindToolbar() {
    // mousedown non deve spostare il fuoco, altrimenti la selezione nella pagina si perde.
    $("toolbar").addEventListener("mousedown", (event) => {
        if (event.target.closest("button")) event.preventDefault();
    });
    $("format-tools").addEventListener("click", (event) => {
        const command = event.target.closest("[data-cmd]")?.dataset.cmd;
        if (command) commands[command]();
    });

    const applyLink = () => {
        const link = state.context?.link;
        if (link?.isConnected) editor.updateLink(link, { href: $("link-href").value.trim(), newTab: $("link-newtab").checked });
    };
    $("link-href").addEventListener("input", applyLink);
    $("link-newtab").addEventListener("change", applyLink);
    $("link-remove").addEventListener("click", () => {
        editor.removeLink(state.context.link);
        refreshContext();
    });
    $("note-unwrap").addEventListener("click", () => {
        editor.unwrapNote(state.context.note);
        refreshContext();
    });
    $("note-remove").addEventListener("click", () => {
        editor.removeNote(state.context.note);
        refreshContext();
    });

    $("preview-tools").addEventListener("click", (event) => {
        const width = event.target.closest("[data-width]")?.dataset.width;
        if (!width) return;
        $("canvas").dataset.width = width;
        for (const button of document.querySelectorAll("#preview-tools [data-width]")) {
            button.setAttribute("aria-pressed", String(button.dataset.width === width));
        }
    });
}

function setMode(mode) {
    const preview = mode === "preview";
    if (preview) $("preview-frame").srcdoc = editor.serialize();
    $("edit-frame").hidden = preview;
    $("preview-frame").hidden = !preview;
    for (const id of ["format-tools", "link-tools", "note-tools"]) $(id).hidden = true;
    $("preview-tools").hidden = !preview;
    $("panel").inert = preview;
    if (!preview) {
        $("format-tools").hidden = false;
        $("canvas").dataset.width = "desktop";
        refreshContext();
    } else {
        $("canvas").dataset.width = document.querySelector('#preview-tools [aria-pressed="true"]').dataset.width;
    }
    $("mode-edit").setAttribute("aria-pressed", String(!preview));
    $("mode-preview").setAttribute("aria-pressed", String(preview));
}

// ---------- salvataggio ----------

function openSaveDialog() {
    if (!state.dirty || $("save-dialog").open) return;
    // Una modifica annullata a mano lascia la pagina uguale all'ultima salvata: nessun commit vuoto.
    if (editor.serialize() === state.savedHtml) {
        state.pendingMessage = null;
        setDirty(false);
        toast("Non ci sono differenze da salvare.");
        return;
    }
    const changed = changedSections();
    const suggestion = changed.length ? `Aggiorna ${changed.join(", ")}` : "Aggiorna i contenuti della pagina";
    $("save-message").value = (state.pendingMessage ?? suggestion).slice(0, 100);
    showError("save-error", null);
    $("save-dialog").showModal();
    $("save-message").select();
}

async function save(message) {
    const html = editor.serialize();
    const signedMessage = await encode(html, state.key);
    // Un file che non si riesce più a decifrare sarebbe una pagina persa: si controlla prima di scrivere.
    if ((await decode(signedMessage, state.key)) !== html) {
        throw new Error("Verifica della cifratura non riuscita: non è stato salvato nulla.");
    }
    const protectedHtml = writePayload(state.protectedHtml, signedMessage);
    const result = await state.client.writeFile({
        path: config.contentPath,
        branch: config.draftBranch,
        text: protectedHtml,
        sha: state.fileSha,
        message,
    });
    Object.assign(state, {
        fileSha: result.sha,
        protectedHtml,
        savedHtml: html,
        baseline: sectionMap(html),
        pendingMessage: null,
    });
    setDirty(false);
}

async function busy(button, task) {
    button.disabled = true;
    try {
        return await task();
    } finally {
        button.disabled = false;
    }
}

function bindSave() {
    $("save").addEventListener("click", openSaveDialog);
    $("save-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        try {
            await busy($("save-confirm"), () => save($("save-message").value.trim()));
            $("save-dialog").close();
            toast("Bozza salvata.");
            refreshAhead();
        } catch (error) {
            showError("save-error", describe(error));
        }
    });
    $("discard").addEventListener("click", async () => {
        if (!confirm("Annullare tutte le modifiche non salvate?")) return;
        await loadIntoEditor(state.savedHtml);
        state.pendingMessage = null;
        setDirty(false);
    });
}

// ---------- pubblicazione ----------

async function openPublishDialog() {
    showError("publish-error", null);
    $("publish-summary").textContent = "Controllo della bozza in corso.";
    $("publish-warnings").hidden = true;
    $("publish-confirm").disabled = true;
    $("publish-dialog").showModal();
    await refreshAhead();

    const warnings = [];
    if (state.dirty) warnings.push("Ci sono modifiche non salvate: non verranno pubblicate.");
    const saved = new DOMParser().parseFromString(state.savedHtml, "text/html");
    const notes = saved.querySelectorAll(`.${schema.draftNote.className}`).length;
    if (notes === 1) warnings.push("La pagina contiene 1 nota di bozza, visibile a chi la visita.");
    if (notes > 1) warnings.push(`La pagina contiene ${notes} note di bozza, visibili a chi la visita.`);

    if (state.ahead === 0) {
        $("publish-summary").textContent = "Non c'è nulla da pubblicare: il sito è già allineato all'ultima bozza salvata.";
        return;
    }
    $("publish-summary").textContent = "L'ultima bozza salvata diventa la pagina online. Il sito si aggiorna entro un paio di minuti.";
    $("publish-warnings").replaceChildren(...warnings.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
    $("publish-warnings").hidden = !warnings.length;
    $("publish-confirm").disabled = false;
}

function bindPublish() {
    $("publish-open").addEventListener("click", openPublishDialog);
    $("publish-confirm").addEventListener("click", async () => {
        try {
            await busy($("publish-confirm"), () =>
                state.client.publish({ base: config.liveBranch, head: config.draftBranch, message: "Pubblica la bozza" })
            );
            $("publish-dialog").close();
            toast("Pubblicato. Il sito si aggiorna entro un paio di minuti.");
            refreshAhead();
        } catch (error) {
            showError("publish-error", describe(error));
        }
    });
}

// ---------- cronologia ----------

const history = { selected: null };

async function openHistory() {
    history.selected = null;
    $("history-items").replaceChildren();
    $("history-frame").srcdoc = "";
    $("history-restore").disabled = true;
    $("history-current").textContent = "Scegli una versione per vederla.";
    $("history-status").textContent = "Caricamento della cronologia.";
    $("history-dialog").showModal();
    try {
        const commits = await state.client.listCommits(config.contentPath, config.draftBranch);
        $("history-status").textContent = commits.length === 1 ? "1 versione salvata" : `${commits.length} versioni salvate`;
        $("history-items").replaceChildren(...commits.map(historyItem));
    } catch (error) {
        $("history-status").textContent = describe(error);
    }
}

function historyItem(commit) {
    const date = dateFormat.format(new Date(commit.commit.author.date));
    const button = document.createElement("button");
    button.type = "button";
    const message = Object.assign(document.createElement("span"), {
        className: "history-message",
        textContent: commit.commit.message.split("\n")[0],
    });
    const meta = Object.assign(document.createElement("span"), {
        className: "hint",
        textContent: `${date} · ${commit.commit.author.name}`,
    });
    button.append(message, meta);
    button.addEventListener("click", () => selectVersion(commit, date, button));
    const item = document.createElement("li");
    item.append(button);
    return item;
}

async function selectVersion(commit, date, button) {
    for (const other of $("history-items").querySelectorAll("button")) other.removeAttribute("aria-current");
    button.setAttribute("aria-current", "true");
    history.selected = null;
    $("history-restore").disabled = true;
    $("history-current").textContent = "Apertura della versione.";
    try {
        const file = await state.client.readFile(config.contentPath, commit.sha);
        const html = await decode(readPayload(file.text).signedMessage, state.key);
        if (button.getAttribute("aria-current") !== "true") return;
        if (html === null) {
            $("history-frame").srcdoc = "";
            $("history-current").textContent = "Questa versione è cifrata con una password diversa e non si può aprire.";
            return;
        }
        history.selected = { html, date };
        $("history-frame").srcdoc = html;
        $("history-current").textContent = `Versione del ${date}`;
        $("history-restore").disabled = false;
    } catch (error) {
        $("history-current").textContent = describe(error);
    }
}

function bindHistory() {
    $("history-open").addEventListener("click", openHistory);
    $("history-restore").addEventListener("click", async () => {
        const { html, date } = history.selected;
        if (state.dirty && !confirm("Le modifiche non salvate andranno perse. Continuare?")) return;
        $("history-dialog").close();
        setMode("edit");
        await loadIntoEditor(html);
        state.pendingMessage = `Ripristina la versione del ${date}`;
        setDirty(editor.serialize() !== state.savedHtml);
        toast("Versione caricata nell'editor. Salva per renderla la bozza corrente.");
    });
}

// ---------- avvio ----------

function showLogin(message) {
    $("splash").hidden = true;
    $("workspace").hidden = true;
    $("login").hidden = false;
    showError("login-error", message);
    $("login-token").focus();
}

async function openWorkspace() {
    $("splash").hidden = true;
    $("login").hidden = true;
    $("workspace").hidden = false;
    await loadIntoEditor(state.savedHtml);
    // Il confronto parte dall'HTML come lo riscrive l'editor, non dal sorgente: altrimenti una pagina
    // mai toccata risulterebbe modificata per sole differenze di formattazione.
    state.savedHtml = editor.serialize();
    state.baseline = sectionMap(state.savedHtml);
    setDirty(false);
    refreshAhead();
}

function bindGlobal() {
    $("help-repo").textContent = config.repo;
    document.head.append(
        Object.assign(document.createElement("style"), {
            textContent: `.field-input .${schema.draftNote.className} { display: inline-block; font-size: 0.7rem; font-weight: 700;
                letter-spacing: 0.04em; text-transform: uppercase; color: var(--berry); border: 1.5px dashed var(--berry);
                border-radius: 999px; padding: 0 0.5rem; vertical-align: middle; }`,
        })
    );

    $("login-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        showError("login-error", null);
        try {
            const session = await busy($("login-submit"), () =>
                connect($("login-token").value.trim(), { password: $("login-password").value })
            );
            storeSession(session, $("login-remember").checked);
            $("login-form").reset();
            await openWorkspace();
        } catch (error) {
            showError("login-error", describe(error));
        }
    });

    $("logout").addEventListener("click", () => {
        if (state.dirty && !confirm("Ci sono modifiche non salvate. Uscire comunque?")) return;
        clearSession();
        state.dirty = false;
        location.reload();
    });

    $("mode-edit").addEventListener("click", () => setMode("edit"));
    $("mode-preview").addEventListener("click", () => setMode("preview"));

    for (const button of document.querySelectorAll("dialog [data-close]")) {
        button.addEventListener("click", () => button.closest("dialog").close());
    }
    document.addEventListener("keydown", (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            openSaveDialog();
        }
    });
    window.addEventListener("beforeunload", (event) => {
        if (!state.dirty) return;
        event.preventDefault();
        event.returnValue = "";
    });
}

async function start() {
    bindGlobal();
    bindToolbar();
    bindSave();
    bindPublish();
    bindHistory();

    const session = loadSession();
    if (!session) return showLogin();
    try {
        await connect(session.token, { key: session.key });
        await openWorkspace();
    } catch (error) {
        // Un problema di rete non invalida le credenziali: si tengono per il tentativo successivo.
        if (error.status !== 0) clearSession();
        showLogin(describe(error));
    }
}

start();
