#!/usr/bin/env node
// Server di sviluppo. Serve il sito in locale e simula su /__github le poche chiamate dell'API di GitHub
// usate dall'admin, così si possono provare salvataggio, cronologia e pubblicazione senza toccare il repo.
// Lo stato è in memoria e parte da index.html. Token di prova: dev-token.
// A ogni scrittura l'ultimo file di ogni branch viene copiato in .cms-local/mock-<branch>.html.

import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT ?? 4173);
const TOKEN = "dev-token";
const CONTENT_PATH = "index.html";
const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
};

const sha1 = (text) => createHash("sha1").update(text).digest("hex");

// Storia lineare: ogni branch è l'elenco ordinato dei suoi commit, dal più vecchio al più recente.
const commits = new Map();
const branches = { main: [], develop: [] };

function addCommit(branchNames, message, text) {
    const date = new Date().toISOString();
    const sha = sha1(`${commits.size}:${date}:${message}`);
    commits.set(sha, { sha, message, date, text });
    for (const name of branchNames) branches[name].push(sha);
    return sha;
}

const head = (branch) => commits.get(branches[branch].at(-1));
const resolveRef = (ref) => (branches[ref] ? head(ref) : commits.get(ref));

async function mirror(branch) {
    await mkdir(join(root, ".cms-local"), { recursive: true });
    await writeFile(join(root, ".cms-local", `mock-${branch}.html`), head(branch).text);
}

function json(response, status, body) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(body === undefined ? "" : JSON.stringify(body));
}

async function readBody(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

async function handleApi(request, response, url) {
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
        return json(response, 401, { message: "Bad credentials" });
    }
    const path = url.pathname.replace(/^\/__github/, "");
    const repoPath = path.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    const { method } = request;

    if (method === "GET" && path === "/user") return json(response, 200, { login: "dev", name: "Sviluppo locale" });
    if (method === "GET" && repoPath === "") return json(response, 200, { full_name: "dev/mock", permissions: { push: true } });

    if (repoPath === `/contents/${CONTENT_PATH}`) {
        if (method === "GET") {
            const commit = resolveRef(url.searchParams.get("ref") ?? "main");
            if (!commit) return json(response, 404, { message: "Not Found" });
            const content = Buffer.from(commit.text, "utf8").toString("base64").replace(/(.{60})/g, "$1\n");
            return json(response, 200, { sha: sha1(commit.text), content, encoding: "base64" });
        }
        if (method === "PUT") {
            const body = await readBody(request);
            if (!branches[body.branch]) return json(response, 404, { message: "Branch not found" });
            if (sha1(head(body.branch).text) !== body.sha) {
                return json(response, 409, { message: `${CONTENT_PATH} does not match ${body.sha}` });
            }
            const text = Buffer.from(body.content, "base64").toString("utf8");
            const sha = addCommit([body.branch], body.message, text);
            await mirror(body.branch);
            return json(response, 200, { content: { sha: sha1(text) }, commit: { sha } });
        }
    }

    if (method === "GET" && repoPath === "/commits") {
        const history = (branches[url.searchParams.get("sha")] ?? []).map((sha) => commits.get(sha));
        const changes = history.filter((commit, index) => index === 0 || commit.text !== history[index - 1].text);
        return json(
            response,
            200,
            changes.reverse().map(({ sha, message, date }) => ({
                sha,
                commit: { message, author: { name: "Sviluppo locale", date } },
            }))
        );
    }

    const compare = repoPath.match(/^\/compare\/([^.]+)\.\.\.(.+)$/);
    if (method === "GET" && compare) {
        const [, base, headName] = compare;
        if (!branches[base] || !branches[headName]) return json(response, 404, { message: "Not Found" });
        const ahead = branches[headName].filter((sha) => !branches[base].includes(sha)).length;
        return json(response, 200, { ahead_by: ahead });
    }

    const readRef = repoPath.match(/^\/git\/ref\/heads\/(.+)$/);
    if (method === "GET" && readRef) {
        if (!branches[readRef[1]]) return json(response, 404, { message: "Not Found" });
        return json(response, 200, { object: { sha: head(readRef[1]).sha } });
    }

    const writeRef = repoPath.match(/^\/git\/refs\/heads\/(.+)$/);
    if (method === "PATCH" && writeRef) {
        const { sha } = await readBody(request);
        const branch = writeRef[1];
        const source = Object.values(branches).find((list) => list.includes(sha));
        const target = source?.slice(0, source.indexOf(sha) + 1);
        const isFastForward = target && branches[branch].every((own, index) => target[index] === own);
        if (!isFastForward) return json(response, 422, { message: "Update is not a fast forward" });
        branches[branch] = target;
        await mirror(branch);
        return json(response, 200, { object: { sha } });
    }

    return json(response, 404, { message: `Not Found: ${method} ${path}` });
}

async function handleStatic(response, url) {
    const segments = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    // File e cartelle nascosti (.git, .cms-local con password e sorgente in chiaro) non si servono mai.
    if (segments.some((segment) => segment.startsWith(".") || segment === "..")) {
        response.writeHead(403).end("Forbidden");
        return;
    }
    let file = join(root, ...segments);
    try {
        if ((await stat(file)).isDirectory()) {
            if (!url.pathname.endsWith("/")) {
                response.writeHead(301, { Location: `${url.pathname}/` }).end();
                return;
            }
            file = join(file, "index.html");
        }
        const body = await readFile(file);
        response.writeHead(200, {
            "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
            "Cache-Control": "no-store",
        });
        response.end(body);
    } catch {
        response.writeHead(404).end("Not found");
    }
}

addCommit(["main", "develop"], "Versione iniziale", await readFile(join(root, CONTENT_PATH), "utf8"));

createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    try {
        if (url.pathname.startsWith("/__github/")) await handleApi(request, response, url);
        else await handleStatic(response, url);
    } catch (error) {
        console.error(error);
        if (!response.headersSent) json(response, 500, { message: String(error) });
    }
}).listen(port, "127.0.0.1", () => {
    console.log(`Sito:  http://127.0.0.1:${port}/`);
    console.log(`Admin: http://127.0.0.1:${port}/admin/  (token: ${TOKEN})`);
});
