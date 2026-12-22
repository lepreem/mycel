# Mycel

Your notes, on your computer. Write in rich text with real maths, link anything to anything, and
see how it all connects.

## Install it

You need a Mac and [Bun](https://bun.com) to build the app. On Windows there's no app build yet, so
run `bun install` and `bun start`, then open http://localhost:4747.

On a Mac:

```bash
bun install
bun run app
```

That makes `dist/Mycel.app`. Drag it to Applications and open it. After that the app needs nothing
else, not even Bun. Your notes live in `~/Mycel`, not in the app or in this folder.

## Bring your SiYuan notes over

Open **Import** in the sidebar. Either type the path to your SiYuan workspace (usually `~/SiYuan`),
or drop in an export: in SiYuan, Settings → Export → Export Data, or a notebook's `.sy.zip`.

Mycel only reads SiYuan's files. Links, images, tags, block ids and flashcard progress come across,
and each note's text is compared with the original afterwards. You can import again later: notes you
haven't touched here are updated, notes you have edited are left alone.

A few things change shape:

| In SiYuan | In Mycel |
| --- | --- |
| Databases | Plain tables. The originals are kept in `~/Mycel/siyuan-originals`. |
| Mind maps | Nested lists |
| Tabs | Collapsible sections |
| Encrypted notebooks | Not imported. Decrypt them in SiYuan first. |

## Your own LaTeX commands

Settings → Edit preamble (⌘4 in the app, Ctrl+4 on Windows and Linux). Whatever you define there works in every formula, in every
note, and formulas redraw as you type.

```latex
\newcommand{\R}{\mathbb{R}}
\newcommand{\norm}[2][2]{\left\| #2 \right\|_{#1}}   % the first argument defaults to 2
\DeclareMathOperator*{\argmin}{arg\,min}
```

`\newcommand`, `\renewcommand`, `\providecommand`, `\def`, `\let` and `\DeclareMathOperator` work.
Packages and `\newenvironment` don't, because formulas are drawn by KaTeX and not by a full LaTeX.
The page points out lines it can't use, and the rest keep working. Importing a SiYuan workspace
folder brings over the KaTeX macros you set up there. Exports include the preamble as `preamble.tex`.

## Export to Google Drive

Press **Export to Google Drive** in the sidebar. The first time, Google asks you to sign in. After
that it's one click. Google doesn't allow its sign-in screen inside apps, so that one step opens in your
browser. You get one zip in a "Mycel" folder in your Drive, holding every note as
Markdown, every file, and the whole database.

Google only shows its sign-in screen for apps it knows about, so there is one setup step that only
you can do. The export page walks you through it:

1. Turn on the Google Drive API in a Google Cloud project.
2. Fill in the sign-in screen details and press "Publish app". Otherwise Google signs you out every
   7 days.
3. Create an OAuth client of type "Desktop app" and drop the JSON file it gives you onto the page.

Mycel asks for `drive.file` access, which only lets it see files it made itself.

To restore an export, quit Mycel, rename `~/Mycel` (don't copy over it), make a new empty `~/Mycel`,
put `mycel.db` and `assets/` from the zip in it, and start Mycel again.

## Network

The Google Drive export is the only thing that connects to the internet. `server/network.ts`
enforces this: the server's `fetch` refuses every address except Google's sign-in and Drive ones, and
the page's content security policy blocks anything a note tries to load from another site. Pictures
and embeds that live on the web show up as links you can click.

The app's window can't reach any other address either: it only talks to its own server, which listens
on your computer alone and turns away anything that doesn't have the key the app makes at each start.

## Running it without the app

`bun start` runs the same thing as a web page at http://localhost:4747. Don't use it at the same time as
the app.

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `4747` | |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` inside a sandbox or container. There's no password, so don't do this on a shared network. |
| `MYCEL_DATA` | `~/Mycel` | Where notes are stored |
| `MYCEL_HOSTS` | | Extra host names you open it at, separated by commas |

To run it inside the Docker sandbox, start it with `HOST=0.0.0.0 bun start`, then on your Mac run
`sbx ports <sandbox-name> --publish 4747:4747`. Notes written there are deleted along with the
sandbox.

## Working on it

```bash
bun run dev          # rebuilds the page on every load
bun test
bun run typecheck
```

`SIYUAN_GUIDE=/path/to/siyuan/app/guide bun test` also runs the importer over SiYuan's own guide,
hundreds of notes that use every kind of block.

- `shared/` is the note format and Markdown, used on both sides
- `server/` is storage, search, links, flashcards, import and export
- `desktop/` is the app window and the script that builds the app
- `web/` is the page. The editor is in `web/editor/`, the graph in `web/Graph.tsx`
