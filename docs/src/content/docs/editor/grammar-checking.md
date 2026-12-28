---
title: Spelling and grammar
description: Check spelling in the language of your document and grammar in English, all on your own machine, then fix what is found or teach it your words.
---

This guide shows you how to turn on the spelling and grammar check, get a dictionary for your language, and fix what it finds. The check runs inside the app and is off until you turn it on. For an AI rewrite of a whole selection instead of one problem at a time, see [AI assistant](/ai/overview/).

| Check | Languages | Needs |
| --- | --- | --- |
| Spelling | English | Nothing, it is built in |
| Spelling | Every other language | A dictionary, which you download or import once |
| Grammar and style | English only | Nothing, it is built in |

## Turn on the check

In **Settings → Spelling and grammar**, turn on **Check spelling and grammar**.

The status bar does the same in one step. While the check is off and a file with prose is open, it reads **Spelling off**, and selecting it turns the check on.

While it is off, the check never runs and marks nothing in the editor, and the section hides its other settings.

## Get a dictionary

When Typeward finds that your document is in a language without a dictionary, it does not mark every word as wrong. The status bar offers the dictionary with its size, for example **Get Czech dictionary, 3.8 MB**. Hover over the offer to read the license of the dictionary, then select it to download.

Some languages leave you a choice, such as Serbian in Cyrillic or in Latin script. The status bar then reads **No Serbian dictionary**.

1. In the status bar, select **No Serbian dictionary** to open the **Spelling** tab of the logs panel.
2. In the notice, compare the dictionaries, each with its size and license.
3. Select the download button of the one you want.

Typeward checks the open files again as soon as the dictionary is there. Nothing is downloaded until you select an offer, and the check itself never needs a connection.

You can also add dictionaries ahead of time. In **Settings → Spelling and grammar**, select **Add** next to **Dictionaries** for the full list. The cross next to an installed dictionary removes it. The list holds 47 dictionaries:

- **Western and Northern Europe**: Catalan, Danish, Dutch, English (American, Australian, British, Canadian), French, Galician, German (Germany, Austria, Switzerland), Icelandic, Italian, Norwegian (Bokmål and Nynorsk), Occitan, Portuguese (European and Brazilian), Spanish, and Swedish.
- **Central and Eastern Europe**: Albanian, Belarusian, Bosnian, Bulgarian, Croatian, Czech, Greek, Hungarian, Latvian, Lithuanian, Polish, Romanian, Russian, Serbian (Cyrillic and Latin script), Slovak, Slovenian, and Ukrainian.
- **Other languages**: Afrikaans, Arabic, Esperanto, Hebrew, Hindi, Indonesian, Persian, and Vietnamese.

### Import a dictionary from disk

For any other language, Typeward reads Hunspell dictionaries, the format that LibreOffice and Firefox use. Such a dictionary is a pair of files with the same name, one ending in `.aff` and one in `.dic`. The name is the language code, as in `eu.aff` and `eu.dic` for Basque.

1. Put both files in one folder.
2. In **Settings → Spelling and grammar**, select **Import from disk**.
3. Select either file of the pair.

Typeward copies the files, so you can delete the originals. A file that is not a working dictionary is refused with the reason. Import is not available on tablets.

## Choose the languages of a project

Typeward reads the language from the main file of the project. When that file names none, Typeward looks in the files that it loads. A project you create with a **Document language** names it from the start, as [Your first project](/getting-started/first-project/#create-a-project) shows.

| Format | Where the language comes from |
| --- | --- |
| LaTeX | The options of `babel`, the language commands of `polyglossia`, or a language among the options of `\documentclass` |
| Typst | `#set text(lang: "cs")` |

A document that names no language counts as English. When most of its words are not English, the status bar reads **Language not clear** and nothing is marked.

To choose the languages yourself, do the following.

1. In the sidebar footer, next to **Project**, select the gear button to open **Project settings**.
2. Under **Languages**, select one language or several.

With several languages, a word is right if any of them knows it. That suits a thesis with an English abstract, or one that quotes in another language. Select **Automatic** to go back to the language of the main file. The choice is saved with the project, so it travels with the project folder.

### English varieties

A document that names its variety is checked in that one, for example with the `british` option of `babel`. For every other English document, set **English variety** in **Settings → Spelling and grammar** to American, British, Canadian, Australian, or Indian. American is the default.

## Know what is checked

The check reads your prose and leaves the markup out.

- **Checked**: paragraphs, headings, captions, footnotes, list items, table cells, and the text inside commands such as `\emph` and `\textbf`.
- **Left out**: commands, labels, references, citation keys, file names, math, code, comments, and web addresses.
- **Left out among words**: abbreviations in capitals and words with digits.

Typeward checks `.tex`, `.typ`, `.md`, `.markdown`, and `.txt` files. A paragraph in which most words are unknown counts as text in another language and is left alone. The grammar rules look only at paragraphs in English.

The check runs about 400 ms after you stop typing, in the files you have open. A long English document takes a few seconds the first time, and the results appear bit by bit.

## Read the results

Problems show in three places:

- **Source pane.** An underline marks each problem, in the color and line style of its family.
- **Status bar.** The count of problems, for example **3 problems**. Select it to open the list.
- **Spelling** tab of the logs panel. Every problem in the files you have opened, as a list of cards.

The line style repeats what the color says, so the families stay distinguishable without relying on hue.

| Family | Color | Underline | Covers |
| --- | --- | --- | --- |
| **Spelling** | Red | Wavy | Misspellings, typos, malapropisms |
| **Grammar** | Amber | Double | Agreement, punctuation, capitalization, word boundaries |
| **Style** | Green | Dashed | Advisory polish: redundancy, repetition, readability |
| **Miscellaneous** | Blue | Dotted | Word choice, usage, regionalisms |

In the **Spelling** tab, select a card to jump to its problem. Select one of the family chips to see only that family, and select it again to see all of them.

These underlines are separate from the ones your language server draws. See [Autocomplete, snippets, and formatting](/editor/autocomplete-and-snippets/).

## Fix a problem

Hover over an underline, or right-click it. Both offer the same actions, and so does an expanded card in the **Spelling** tab.

| Action | Offered on | What it does |
| --- | --- | --- |
| A correction | Most problems | Replaces the underlined text. **Remove** takes it out. |
| **Add to dictionary** | Unknown words | Adds the word to your personal dictionary. It is right everywhere from then on. |
| **Ignore** | Every problem | Hides this problem wherever the same words occur around it |

With the keyboard, place the cursor in the underlined text and open the [context menu](/editor/context-menu/).

A correction changes the text, so a card offers it only for the file open in the source pane. **Add to dictionary** and **Ignore** work for every file.

## Manage your words and ignored problems

Both lists are under **Settings → Spelling and grammar** and apply to all projects and all languages.

- To see the words you added, or to remove one, select **Manage** next to **Personal dictionary**.
- To see the problems you dismissed with **Ignore** again, select **Restore** next to **Ignored problems**.

The personal dictionary is a text file with one word per line, which you can edit or back up while the app is closed. See [Data locations, credentials, and uninstall](/reference/data-locations/).

## Tell the check from the AI action

With the AI assistant turned on, Typeward also offers a **Fix grammar & style** action for a selection. It is a different tool.

- The check is local and predictable. It marks one problem at a time, and nothing is sent anywhere.
- **Fix grammar & style** sends the selected text to the AI provider you set up. It proposes a rewrite, which you review before anything changes in the file.

Each one works without the other.

## Solve problems with the check

| What you see | What to do |
| --- | --- |
| No underlines at all | Turn on **Check spelling and grammar**, and make sure that the file is a `.tex`, `.typ`, `.md`, `.markdown`, or `.txt` file. |
| **Get Czech dictionary** or **No Serbian dictionary** in the status bar | Select it, then download the dictionary. |
| Some words are never marked | The check leaves out words with more than 40 letters. |
| **Language not clear** in the status bar | Select it, then select **Choose the language**. |
| Right words of a second language are marked | Add that language under **Languages** in **Project settings**. |
| A known problem is no longer marked | Look for the word in your personal dictionary, or restore the ignored problems. |

## See also

- [Editor overview](/editor/overview/)
- [Privacy and network behavior](/reference/privacy-and-network/)
- [License and third-party components](/reference/license/)
