import { mdToDoc } from "../shared/md";

export const welcome = () => mdToDoc(String.raw`
This is a note. Click anywhere and type. What you see is what's saved.

## Try these

- Type **/** for headings, tables, maths, callouts, columns, code and everything else
- Type **[[** to link to another note, or to make one that doesn't exist yet
- Type **#** and a word to tag, like #getting-started
- Select text for formatting, or drag a block by the dots on its left
- Press **⌘K** (or Ctrl K) to jump anywhere

## Maths

Write it inline between dollar signs, like $e^{i\pi} + 1 = 0$, or as its own block:

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

Click either one to edit it.

> [!TIP] Coming from SiYuan?
> Open **Import** in the sidebar and drop in your export. Notes, links, images, tags and flashcard progress come across, and links keep working.

## The good part

Open **Graph** to see how your notes connect. Press play and watch it grow from your first note to today. Dashed lines are notes that talk about the same things but aren't linked yet.
`);
