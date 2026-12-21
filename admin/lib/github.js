// Client minimo per l'API REST di GitHub: lettura e scrittura di un file, cronologia, pubblicazione.

export class GitHubError extends Error {
    constructor(status, message) {
        super(message);
        this.name = "GitHubError";
        this.status = status;
    }
}

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

function fromBase64(base64) {
    const binary = atob(base64.replace(/\s/g, ""));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

export function createClient({ apiBase, owner, repo, token }) {
    const repoUrl = `${apiBase}/repos/${owner}/${repo}`;

    async function request(method, url, body) {
        let response;
        try {
            response = await fetch(url, {
                method,
                // Senza no-store il browser riusa per 60 secondi le risposte GET, e dopo un salvataggio
                // cronologia e stato risulterebbero vecchi.
                cache: "no-store",
                headers: {
                    Accept: "application/vnd.github+json",
                    Authorization: `Bearer ${token}`,
                    "X-GitHub-Api-Version": "2022-11-28",
                    ...(body ? { "Content-Type": "application/json" } : {}),
                },
                body: body ? JSON.stringify(body) : undefined,
            });
        } catch {
            throw new GitHubError(0, "Connessione a GitHub non riuscita");
        }
        if (response.status === 204) return null;
        const data = await response.json().catch(() => null);
        if (!response.ok) {
            throw new GitHubError(response.status, data?.message ?? response.statusText);
        }
        return data;
    }

    const filePath = (path) => path.split("/").map(encodeURIComponent).join("/");

    return {
        getUser: () => request("GET", `${apiBase}/user`),

        getRepo: () => request("GET", repoUrl),

        // ref può essere un branch oppure lo sha di un commit.
        async readFile(path, ref) {
            const data = await request("GET", `${repoUrl}/contents/${filePath(path)}?ref=${encodeURIComponent(ref)}`);
            return { sha: data.sha, text: fromBase64(data.content) };
        },

        // sha è quello del file letto: se nel frattempo il file è cambiato GitHub risponde 409.
        async writeFile({ path, branch, text, sha, message }) {
            const data = await request("PUT", `${repoUrl}/contents/${filePath(path)}`, {
                message,
                content: toBase64(text),
                sha,
                branch,
            });
            return { sha: data.content.sha, commitSha: data.commit.sha };
        },

        listCommits(path, branch, perPage = 50) {
            const query = new URLSearchParams({ sha: branch, path, per_page: String(perPage) });
            return request("GET", `${repoUrl}/commits?${query}`);
        },

        async countAhead(base, head) {
            const data = await request("GET", `${repoUrl}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`);
            return data.ahead_by;
        },

        // Porta base allo stesso commit di head. Se la storia è divergente ripiega su un merge.
        async publish({ base, head, message }) {
            const ref = await request("GET", `${repoUrl}/git/ref/heads/${encodeURIComponent(head)}`);
            try {
                await request("PATCH", `${repoUrl}/git/refs/heads/${encodeURIComponent(base)}`, {
                    sha: ref.object.sha,
                    force: false,
                });
            } catch (error) {
                if (error.status !== 422) throw error;
                await request("POST", `${repoUrl}/merges`, { base, head, commit_message: message });
            }
        },
    };
}
