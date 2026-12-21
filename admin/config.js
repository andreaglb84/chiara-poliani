// Repository che fa da archivio dei contenuti. Ogni salvataggio è un commit su draftBranch,
// la pubblicazione porta draftBranch su liveBranch (quello servito da GitHub Pages).

const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
const forceGitHub = new URLSearchParams(location.search).has("github");

export const config = {
    owner: "andreaglb84",
    repo: "chiara-poliani",
    contentPath: "index.html",
    draftBranch: "develop",
    liveBranch: "main",
    siteUrl: "https://andreaglb84.github.io/chiara-poliani/",
    // In locale tools/dev-server.mjs espone una finta API GitHub, così le prove non toccano il repo vero.
    // Aggiungere ?github all'indirizzo per usare l'API reale anche da localhost.
    apiBase: isLocal && !forceGitHub ? `${location.origin}/__github` : "https://api.github.com",
    isMockApi: isLocal && !forceGitHub,
};
