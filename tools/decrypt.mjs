#!/usr/bin/env node
// Decifra index.html in locale e scrive l'HTML in chiaro in .cms-local/source.html (escluso da git).
// La password viene letta, nell'ordine, da: variabile STATICRYPT_PASSWORD, file .cms-local/password.txt,
// richiesta interattiva nel terminale.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decryptPage } from "../admin/lib/staticrypt.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localDir = resolve(root, ".cms-local");
const input = resolve(root, process.argv[2] ?? "index.html");
const output = resolve(localDir, "source.html");

async function askHidden(question) {
    if (!process.stdin.isTTY) {
        throw new Error("Nessuna password: impostare STATICRYPT_PASSWORD o creare .cms-local/password.txt");
    }
    process.stdout.write(question);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    let value = "";
    try {
        for await (const chunk of process.stdin) {
            for (const char of chunk.toString("utf8")) {
                if (char === "\r" || char === "\n") return value;
                if (char === "\u0003") process.exit(130);
                if (char === "\u007f") value = value.slice(0, -1);
                else value += char;
            }
        }
        return value;
    } finally {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write("\n");
    }
}

async function readPassword() {
    if (process.env.STATICRYPT_PASSWORD) return process.env.STATICRYPT_PASSWORD;
    try {
        return (await readFile(resolve(localDir, "password.txt"), "utf8")).replace(/\r?\n$/, "");
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    return askHidden("Password della pagina: ");
}

const plainHtml = await decryptPage(await readFile(input, "utf8"), await readPassword());
if (plainHtml === null) {
    console.error("Password errata: la firma del messaggio non corrisponde.");
    process.exit(1);
}

await mkdir(localDir, { recursive: true });
await writeFile(output, plainHtml);
console.log(`Decifrato: ${output} (${plainHtml.length} caratteri)`);
