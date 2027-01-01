# Languages

Orchevia speaks English, French, Dutch, German and Spanish. People choose the language in
Settings → General → Language, or on the first page of the setup. Without a choice, the
app takes the language of the computer when it is one of the five, and English otherwise.
A paired browser has a choice of its own.

## Language of the results

Each workflow has one setting for what it writes: **Language of the results**. A new
workflow starts with **Automatic**, and for most work you never have to change it:

- A reply to somebody is in the language of what they wrote. A guest who writes in French
  gets a French draft.
- What is for you is in the language of the app: notes, summaries, lists, questions and
  the texts that Orchevia writes itself, such as “2 added, 1 needs a look”.
- When you write the task of an AI step in another language than the one of the app, its
  answer to you is in the language of your task. An app in Dutch gives you a French report
  when you ask for it in French. English is the exception, because the tasks of the
  ready-made templates are in English: with an app in Dutch, an English task gives a Dutch
  report. Choose **English** as the language of the results when you want it in English.
- When a message has no clear language, for example only “OK”, the reply is in the same
  language as what is for you.
- Another AI that checks an answer explains itself to you in the language of the app.

Choose one of the five languages instead when everything has to be in that one, also the
replies. One AI step can differ: open the step, then **More settings**, then **Language of
its answer**.

A workflow from before this setting shows **Not chosen**. It works as it always did until
you choose. A workflow that you send to somebody else takes the setting along, and
**Automatic** then means the language of their app.

What you see of it:

- **What the AI gets** in a step shows the exact sentences about the language.
- **Checks in this run** in a finished run says in which language the AI was asked to write,
  and when Orchevia did not recognize the language of a text. Orchevia asks for a language
  and does not test the answer for it.

What it does not change:

- **Your own words count first.** When the task of a step asks for a language, such as
  “Translate it into Spanish”, the AI does that. With “Teach by example”, the examples
  decide. A few short examples say too little about that, so the workflow then stays on
  **Automatic**.
- **Values that rules compare.** Dates and amounts stay as `2026-03-12` and `1234.50` in
  tables, records and between steps. In a text for people, a list step can write chosen
  fields as is usual in the language: `12 maart 2026` and `1.234,50`. The ready-made
  templates do that. An invoice number is never changed. A value that can mean two things
  stays as it is, such as `1.234` or `03/04/2026`.
- **Names that other steps and programs read**: files, columns, fields, and words such as
  `PASS` or `NOTHING`. The reasons that a list step gives, such as “Nothing fits.”, are in the
  language of the results, and a later step can compare them in any of the five languages, also with
  only the beginning up to the colon, such as `Only a part fits`.
- A text from outside, such as a mail, cannot change the language by asking for it.

### Tables with columns in your language

The ready-made templates for a business read a table by the names of its columns. They
know the names in the five languages: `Invoice`, `Factuur`, `Facture`, `Rechnung` and
`Factura` are the same column. “Today” can be `aujourd'hui`, `vandaag`, `heute` or `hoy`.

- **The name in the settings of the step comes first.** When that column has a value, this
  value counts.
- **Nothing is guessed.** When that column is empty and another one that fits has a value,
  or when two others fit and differ, the row goes to what needs a look. For whether something
  is paid, every column that fits counts: a “Yes” in one of them is never taken for unpaid.
- **A number in JSON is that number.** `1.234` without quotes is never read as 1234, however
  the texts beside it write their numbers.
- **E-invoices** from a table work the same way. An amount of VAT, such as `Montant TVA`, is
  never read as the rate. Orchevia compares it with the VAT that it works out. Two lists of
  lines that differ, such as `lines` and `lignes`, stop the invoice with a message, also when
  one of them is empty.
- **Only workflows with a language of the results** know the other names. A workflow from
  before that has none reads exactly the columns that it read before. Choose a language, or
  **Automatic**, and it knows them too.

### For contributors

`crates/core/src/answer_language.rs` decides, and `engine/asking.rs` puts it into the
question, in one place for every AI. `src/lib/answer-language.ts` and
`answer-language-prompt.ts` are the twins for the browser preview, and
`src/test/answer-language.json` pins the exact sentences. The language of a text is found
with a small list of words (`src/lib/answer-language.json`), without an AI and without the
internet. It is only a help for the AI: a text in a language that Orchevia does not know
counts as not recognized, and the AI goes by the text itself.

Texts of Orchevia in a result go through `answer_language::of_results`. A run keeps the
language that the app has when it starts (`RunExecution::language`), also when it goes on
later. An example that a workflow is tested with takes the one of its run, so that a test
compares the same words.

Inside a list step, `why` and `problems` stay in English until the last operation is done.
A condition and **Keep** know a reason of `src/lib/reasons.json` in every language, as a whole
sentence or up to its colon (`language/reasons.rs` and `src/lib/reasons.ts`). Add a new reason
to that file. In a template, compare `match`, or ask whether `problems` is empty.

## How it works

The source is English, and it stays that way. Nobody writes keys or calls a function for
an ordinary text. Three things do the work:

1. **A build step** (`scripts/languages/plugin.mjs`, used in `vite.config.ts` and
   `vitest.config.ts`) reads every component. A piece of JSX with the values in it
   becomes one message, so a translation can change the order of the words:

   ```tsx
   <p>
     Saved {time} in <strong>{folder}</strong>.
   </p>
   // "Saved {0} in <1>{1}</1>."
   ```

   `{0}`, `{1}` are values, and `<1>…</1>` or `<1/>` are elements. A choice between two
   words, such as `{n === 1 ? 'step' : 'steps'}`, becomes two whole messages. Attributes
   that people read (`title`, `aria-label`, `placeholder`, `label` …) work the same way.

2. **`shown(text)`** (`src/lib/language.ts`) translates a text that is only known while
   the app runs, such as an error from the core. It looks for the whole message, then for
   a message with values in it (`The folder {0} does not exist.`), and otherwise shows
   the text as it is. The build step puts it around every value on the page.

3. **The core** (`crates/core/src/language.rs`) uses the same lists for what it sends
   itself: alerts, desktop notifications and the tray menu. Everything else in Rust stays
   English, also in the database, and is translated when it reaches a page. Both sides
   read `src/test/language.json`, so they cannot drift apart.

A list is part of the app and is only loaded for its own language. With English, no list
is loaded at all. Nothing comes from the internet.

### Texts of people

A text that a person wrote is never translated, even when it is also a word of the app. A
workflow called "Home" stays "Home".

- Put `dir="auto"` on the element that shows a text of a person, of a file or of an AI.
  Everything below it stays as it is. It is also what makes right-to-left text work.
- Put `translate="no"` on names of programs, keys and other fixed words.
- `code`, `pre`, `kbd` and `samp`, and the value of an input, are left alone as well.
- In a sentence, a value between quotes is taken as a name. Other names are found by the
  code that fills the value (`workflow.name`, `path.display()`); `names` in
  `messages.json` lists them.

A new workflow gets its names, questions and fixed texts in the language of the person
when it is made (`src/lib/your-words.ts`, and `your_words.rs` for the jobs of an
assistant). From then on it belongs to them and does not change with the language. The
prompts of the built-in templates stay English, because they were tested that way, and so
do words that a later step looks for.

## Adding or changing a text

Write plain English in the component or in the core. Then run:

```bash
node scripts/languages.mjs collect
```

It writes `src/languages/messages.json`, the list of every text that people can see, with
the files that have it. A test fails when the list is out of date. A text without a
translation shows in English, so you do not have to translate it yourself.

Some advice:

- Write whole sentences. `Saved. ` + `Try again` can be translated, `is ` + `not ` cannot.
- Do not build a word from parts (`file` + `s`). Write both words with `? :`.
- A sentence that is put together outside of JSX and holds a name needs
  `t('Run {0}', [workflow.name])` from `src/lib/language.ts`.
- Use `locale()`, `decimals()` and the other helpers of `src/lib/language.ts` for dates,
  numbers, amounts and lists, never `'en-US'` or a fixed format.
- Compare codes, not texts: an `if` on an English sentence breaks when it is translated
  first.
- For search, use `findable(…)`. It finds the English words and those of the language.
- A text that nobody reads in the app (a prompt, a word to look for) goes into
  `scripts/languages/left-out.mjs`. `node scripts/languages.mjs left-out` shows what is
  not taken, to look for gaps.

## Translating

The translations are in `src/languages/fr.json`, `nl.json`, `de.json` and `es.json`:
English on the left, the translation on the right. You can edit them by hand. For a larger
part, work in portions:

```bash
node scripts/languages.mjs                      # what is missing in each language
node scripts/languages.mjs next de 200          # the next 200 texts without German
node scripts/languages.mjs next de 200 2/4      # the same for the second of four people
node scripts/languages.mjs next de 200 in HomeView,App.tsx
node scripts/languages.mjs apply de answers.json
node scripts/languages.mjs tidy de              # remove texts that are gone
```

`next` prints one text per line with where it stands (`as`: a button, a heading, an
error), its files (`in`) and what its numbers hold (`with`):

```json
{
  "id": "8b1bad69",
  "en": "Between “{0}” and “{1}”",
  "to": "",
  "as": "text",
  "in": "src/lib/add-step.ts",
  "with": ["nameOf(from)", "nameOf(to)"]
}
```

Write the answers into a file, either as the same lines with `to` filled in, or as one
object with the ids:

```json
{ "8b1bad69": "Zwischen „{0}“ und „{1}“" }
```

`apply` checks each answer before it writes: every `{0}` and `<1>` must be there once, code
between backticks stays the same, and nothing is empty. It names the answers that it does
not take and keeps the others. Several people can apply at the same time.

A sign at the edge of a text (`✓`, `→`, `·`, `▶`) is not part of the message.

## Tone

Plain words, short sentences, no marketing and no exclamation marks, as in English. Say
what happens and what to do next.

|                  | French                    | Dutch               | German                | Spanish                         |
| ---------------- | ------------------------- | ------------------- | --------------------- | ------------------------------- |
| Address          | vous                      | je                  | Sie                   | tú                              |
| Quotes           | « … » with narrow spaces  | ‘…’                 | „…“                   | «…» without spaces              |
| Before `: ; ? !` | a no-break space          | nothing             | nothing               | nothing; `¿…?` around questions |
| Headings         | first word with a capital | the same            | nouns with a capital  | first word with a capital       |
| Buttons          | infinitive: Enregistrer   | infinitive: Opslaan | infinitive: Speichern | infinitive: Guardar             |

French uses U+202F before `;`, `?`, `!`, `%` and inside `« »`, and U+00A0 before `:`.

## Words

Use the same word everywhere. When you add one, add it here.

| English                       | French                  | Dutch                    | German                   | Spanish               |
| ----------------------------- | ----------------------- | ------------------------ | ------------------------ | --------------------- |
| Home                          | Accueil                 | Start                    | Start                    | Inicio                |
| workflow                      | workflow                | workflow                 | Workflow                 | flujo                 |
| step                          | étape                   | stap                     | Schritt                  | paso                  |
| run                           | exécution               | uitvoering               | Lauf                     | ejecución             |
| to run                        | lancer                  | uitvoeren                | ausführen                | ejecutar              |
| to start by itself            | démarrer tout seul      | vanzelf starten          | von selbst starten       | iniciarse solo        |
| template                      | modèle                  | sjabloon                 | Vorlage                  | plantilla             |
| automation                    | automatisation          | automatisering           | Automation               | automatización        |
| Conversations                 | Conversations           | Gesprekken               | Gespräche                | Conversaciones        |
| message (of a customer)       | message                 | bericht                  | Nachricht                | mensaje               |
| to hand over (to a person)    | confier                 | overdragen               | übergeben                | pasar                 |
| receiver (for messages)       | récepteur               | ontvanger                | Empfänger                | receptor              |
| Build with AI                 | Créer avec l’IA         | Bouwen met AI            | Mit KI erstellen         | Crear con IA          |
| Your AIs                      | Vos IA                  | Je AI’s                  | Ihre KIs                 | Tus IA                |
| schedule                      | horaire                 | schema                   | Zeitplan                 | horario               |
| approval                      | validation              | goedkeuring              | Freigabe                 | aprobación            |
| to approve                    | valider                 | goedkeuren               | freigeben                | aprobar               |
| to reject                     | refuser                 | afwijzen                 | ablehnen                 | rechazar              |
| Rehearse, a rehearsal         | Répéter, une répétition | Repeteren, een repetitie | Proben, eine Probe       | Ensayar, un ensayo    |
| Dry run                       | Essai à blanc           | Proefrun                 | Trockenlauf              | Simulación            |
| Inbox                         | Boîte de réception      | Inbox                    | Eingang                  | Bandeja de entrada    |
| What it can touch             | Ce qu’il peut toucher   | Waar hij bij kan         | Worauf er zugreifen kann | A qué puede acceder   |
| Sent and changed              | Envoyé et modifié       | Verstuurd en gewijzigd   | Gesendet und geändert    | Enviado y cambiado    |
| Undo                          | Annuler la modification | Ongedaan maken           | Rückgängig               | Deshacer              |
| Cancel                        | Annuler                 | Annuleren                | Abbrechen                | Cancelar              |
| Save                          | Enregistrer             | Opslaan                  | Speichern                | Guardar               |
| Settings                      | Paramètres              | Instellingen             | Einstellungen            | Ajustes               |
| AI                            | IA                      | AI                       | KI                       | IA                    |
| AI helper                     | assistant d’IA          | AI-helper                | KI-Helfer                | ayudante de IA        |
| AI step                       | étape d’IA              | AI-stap                  | KI-Schritt               | paso de IA            |
| prompt (what the AI is asked) | consigne                | prompt                   | Prompt                   | instrucción           |
| app                           | appli                   | app                      | App                      | aplicación            |
| tool                          | outil                   | hulpmiddel               | Werkzeug                 | herramienta           |
| key (secret)                  | clé                     | sleutel                  | Schlüssel                | clave                 |
| to connect                    | connecter               | verbinden                | verbinden                | conectar              |
| to sign in                    | se connecter            | inloggen                 | sich anmelden            | iniciar sesión        |
| playbook                      | fiche de projet         | projectkennis            | Projektwissen            | ficha de proyecto     |
| memory                        | mémoire                 | geheugen                 | Gedächtnis               | memoria               |
| usage                         | utilisation             | verbruik                 | Nutzung                  | consumo               |
| plan (what you pay)           | abonnement              | abonnement               | Abo                      | plan                  |
| alert                         | alerte                  | melding                  | Benachrichtigung         | aviso                 |
| mailbox                       | boîte mail              | postvak                  | Postfach                 | buzón                 |
| draft                         | brouillon               | concept                  | Entwurf                  | borrador              |
| folder                        | dossier                 | map                      | Ordner                   | carpeta               |
| file                          | fichier                 | bestand                  | Datei                    | archivo               |
| record, row of a table        | ligne                   | regel                    | Eintrag                  | registro              |
| report                        | rapport                 | verslag                  | Bericht                  | informe               |
| result                        | résultat                | resultaat                | Ergebnis                 | resultado             |
| condition                     | condition               | voorwaarde               | Bedingung                | condición             |
| command                       | commande                | opdracht                 | Befehl                   | comando               |
| failed                        | en échec                | mislukt                  | fehlgeschlagen           | fallido               |
| waiting                       | en attente              | wacht                    | wartet                   | en espera             |
| done                          | terminé                 | klaar                    | fertig                   | listo                 |
| backup                        | sauvegarde              | back-up                  | Sicherung                | copia de seguridad    |
| update                        | mise à jour             | update                   | Update                   | actualización         |
| computer                      | ordinateur              | computer                 | Computer                 | ordenador             |
| second choice (another AI)    | second choix            | tweede keus              | zweite Wahl              | segunda opción        |
| credit (money left)           | crédit                  | tegoed                   | Guthaben                 | saldo                 |
| finding                       | remarque                | bevinding                | Befund                   | hallazgo              |
| header of a request           | en-tête                 | header                   | Header                   | cabecera              |
| extra charge                  | supplément              | toeslag                  | Zuschlag                 | recargo               |
| discount                      | remise                  | korting                  | Rabatt                   | descuento             |
| credit note                   | avoir                   | creditnota               | Gutschrift               | factura rectificativa |
| to delete                     | supprimer               | verwijderen              | löschen                  | eliminar              |
| to allow                      | autoriser               | toestaan                 | erlauben                 | permitir              |

Names stay as they are: Orchevia, Claude Code, Codex, GitHub, Slack, pull request, commit,
branch (French: branche, Spanish: rama), JSON, CSV, PDF.

## What stays English

- Prompts that Orchevia writes for an AI, and the prompts of the built-in templates. The
  answer is in the [language of the results](#language-of-the-results).
- The [program for the terminal](./command-line.md), logs, and notes that were stored
  while the app ran in another language.
- Names of files that Orchevia writes, and of columns and fields in them.
- The verdict of a check (`PASS`, `FAIL`), because conditions compare it.

## Another project with these pages

A project that builds these components needs the same plugin, before the one of React:

```ts
import { languages } from './.desktop-ui-source/scripts/languages/plugin.mjs';

export default defineConfig({ plugins: [languages(), react()] });
```
