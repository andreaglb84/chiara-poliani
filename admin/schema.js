// Descrive le parti della pagina gestite tramite form. È l'unico file legato al markup del sito:
// i selettori puntano all'HTML esistente, che resta la sola fonte del contenuto.

export const schema = {
    // Campi generali della pagina. Con "attribute" il valore sta in un attributo, altrimenti nel testo.
    page: [
        { label: "Titolo nella scheda del browser", selector: "title" },
        { label: "Descrizione per i motori di ricerca", selector: 'meta[name="description"]', attribute: "content" },
    ],

    // Etichette provvisorie visibili nella pagina, da togliere prima di pubblicare.
    draftNote: { className: "todo", defaultText: "Da confermare" },

    // Paragrafi che si possono aggiungere, spezzare ed eliminare dall'editor visuale.
    paragraphs: ".prose > p",

    // Elenchi ripetuti: "item" è figlio diretto di "container". Un nuovo elemento nasce come copia vuota
    // di uno esistente. Con "after" il campo è il testo che segue l'elemento indicato (etichetta fissa).
    collections: [
        {
            id: "beliefs",
            label: "In cosa credo",
            itemLabel: "Principio",
            container: "#in-cosa-credo ol",
            item: "li",
            fields: [
                { label: "Titolo", selector: "h3" },
                { label: "Testo", selector: "p" },
            ],
        },
        {
            id: "services",
            label: "Servizi",
            itemLabel: "Servizio",
            container: "#servizi .services",
            item: "li",
            fields: [
                { label: "Titolo", selector: "h3" },
                { label: "Descrizione", selector: "p:not(.for)" },
                { label: "Per chi", selector: ".for", after: "strong" },
            ],
        },
        {
            id: "experiences",
            label: "Esperienze e collaborazioni",
            itemLabel: "Esperienza",
            container: "#esperienze .path",
            item: "div",
            fields: [
                { label: "Voce", selector: "dt" },
                { label: "Descrizione", selector: "dd" },
            ],
        },
        {
            id: "contacts",
            label: "Contatti",
            itemLabel: "Contatto",
            container: "#contatti .contact-list",
            item: "div",
            fields: [
                { label: "Voce", selector: "dt" },
                { label: "Valore", selector: "dd" },
            ],
        },
    ],
};
