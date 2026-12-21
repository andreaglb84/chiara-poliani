// Formato StatiCrypt 3.x, compatibile con il motore incorporato in index.html.
// Usa solo WebCrypto, quindi gira identico nel browser (admin) e in Node (tools/).

const subtle = globalThis.crypto.subtle;

const IV_HEX_LENGTH = 32;
const HMAC_HEX_LENGTH = 64;
const CONFIG_PATTERN = /staticryptConfig\s*=\s*(\{.*?\});/s;

function hexToBytes(hex) {
    if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) {
        throw new Error("Stringa esadecimale non valida");
    }
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
        bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
    }
    return bytes;
}

function bytesToHex(bytes) {
    let hex = "";
    for (const byte of bytes) {
        hex += byte.toString(16).padStart(2, "0");
    }
    return hex;
}

async function pbkdf2(password, salt, iterations, hash) {
    const encoder = new TextEncoder();
    const key = await subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await subtle.deriveBits({ name: "PBKDF2", hash, iterations, salt: encoder.encode(salt) }, key, 256);
    return bytesToHex(new Uint8Array(bits));
}

// Tre round concatenati (1k SHA-1, 14k SHA-256, 585k SHA-256): è la catena che StatiCrypt
// mantiene per retrocompatibilità. Il risultato è la chiave usata per AES e per HMAC.
export async function hashPassword(password, salt) {
    let hashed = await pbkdf2(password, salt, 1000, "SHA-1");
    hashed = await pbkdf2(hashed, salt, 14000, "SHA-256");
    return pbkdf2(hashed, salt, 585000, "SHA-256");
}

async function sign(hashedPassword, message) {
    const key = await subtle.importKey(
        "raw",
        hexToBytes(hashedPassword),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const signature = await subtle.sign("HMAC", key, new TextEncoder().encode(message));
    return bytesToHex(new Uint8Array(signature));
}

// Restituisce hmac + iv + testo cifrato, tutto in esadecimale.
export async function encode(plainText, hashedPassword) {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_HEX_LENGTH / 2));
    const key = await subtle.importKey("raw", hexToBytes(hashedPassword), "AES-CBC", false, ["encrypt"]);
    const encrypted = await subtle.encrypt({ name: "AES-CBC", iv }, key, new TextEncoder().encode(plainText));
    const message = bytesToHex(iv) + bytesToHex(new Uint8Array(encrypted));
    return (await sign(hashedPassword, message)) + message;
}

// Restituisce il testo in chiaro, oppure null se la password non corrisponde.
export async function decode(signedMessage, hashedPassword) {
    const expectedHmac = signedMessage.substring(0, HMAC_HEX_LENGTH);
    const message = signedMessage.substring(HMAC_HEX_LENGTH);
    if ((await sign(hashedPassword, message)) !== expectedHmac) {
        return null;
    }
    const iv = hexToBytes(message.substring(0, IV_HEX_LENGTH));
    const key = await subtle.importKey("raw", hexToBytes(hashedPassword), "AES-CBC", false, ["decrypt"]);
    const plain = await subtle.decrypt({ name: "AES-CBC", iv }, key, hexToBytes(message.substring(IV_HEX_LENGTH)));
    return new TextDecoder().decode(plain);
}

// Legge messaggio cifrato e salt dalla pagina protetta.
export function readPayload(protectedHtml) {
    const match = protectedHtml.match(CONFIG_PATTERN);
    if (!match) {
        throw new Error("Configurazione StatiCrypt non trovata nella pagina");
    }
    const config = JSON.parse(match[1]);
    return {
        signedMessage: config.staticryptEncryptedMsgUniqueVariableName,
        salt: config.staticryptSaltUniqueVariableName,
        config,
    };
}

// Sostituisce solo il messaggio cifrato: template, salt e opzioni della pagina restano invariati.
export function writePayload(protectedHtml, signedMessage) {
    const { config } = readPayload(protectedHtml);
    const updated = { ...config, staticryptEncryptedMsgUniqueVariableName: signedMessage };
    return protectedHtml.replace(CONFIG_PATTERN, () => `staticryptConfig = ${JSON.stringify(updated)};`);
}

export async function decryptPage(protectedHtml, password) {
    const { signedMessage, salt } = readPayload(protectedHtml);
    return decode(signedMessage, await hashPassword(password, salt));
}

export async function encryptPage(protectedHtml, plainHtml, password) {
    const { salt } = readPayload(protectedHtml);
    return writePayload(protectedHtml, await encode(plainHtml, await hashPassword(password, salt)));
}
