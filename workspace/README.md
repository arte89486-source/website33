# Spiral Flux — solo l’effetto

Una pagina **a schermo intero** con la spirale fotografica animata. Non include l’editor, i pannelli di HorizonX o altri elementi dell’interfaccia. Ciascuna delle dieci foto porta il nome del progetto sovrapposto in alto: il titolo è incorporato nella texture e quindi si curva e ruota insieme alla fotografia. La composizione conserva la prospettiva cilindrica del riferimento: le fotografie si avvolgono e si voltano ai lati, senza l’allargamento artificiale introdotto nella versione precedente. Il ritaglio esterno è quello della finestra.

## Aprire subito l’animazione

Apri **`Spiral-Flux.html`** nel browser: è autonomo e funziona anche offline; le dieci fotografie sono incorporate nel file.

## Anteprima e sviluppo

```bash
npm ci
npm run dev
```

Apri l’anteprima sulla porta **5173**. `npm run build` rigenera il file autonomo e produce una build statica in `dist/`.

Trascina orizzontalmente, usa la rotella del mouse oppure, dopo aver selezionato la pagina, i tasti freccia. È disponibile anche la navigazione con Home e Fine. L’animazione rispetta la preferenza di movimento ridotto. I parametri e le fotografie sono in `src/config.js`.

Le fotografie originali sono state reperite dalla pagina indicata come riferimento. Questa ricostruzione dimostrativa non è affiliata a HorizonX; verifica i diritti d’uso prima di una distribuzione commerciale.
