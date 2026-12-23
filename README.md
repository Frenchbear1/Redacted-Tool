# Redacted Tool

**▶ Open the app: https://frenchbear1.github.io/Redacted-Tool/**

Scrub sensitive info out of photos and PDFs while keeping the layout readable, so an AI can learn the structure of a document without seeing the real data.

- **Fast, exact reading**: PP-OCRv6 runs on several workers at once and snaps every word box to the actual ink. PDFs that already contain text are read directly and spot-checked against the printed page. Tilted, sideways and light-on-dark text all work. Print that couldn't be read on a line is scrubbed, not left visible.
- **Matching documents**: copies of the same document (PNG, photo, PDF, scan, in any mix) and the same form filled in differently are recognized. Hide, show or cover something in one and the others get the same edit, including ones you add later. A value is only ever *shown* in a match if it's the same value. Turn syncing off per file or in More options.
- **Second look**: after a document is read, every value hidden anywhere in it is searched for on all pages, so an ID that has a label on page 5 is also hidden where it stands alone on page 1. It matches across spacing, dashes and common misreads (O/0, l/1).
- **Always hide / Always show**: two lists in More options for words, names, phrases or numbers. The hide list is forgotten when the tab closes unless you choose to remember it.
- **Choose your models**: four text readers (2 to 42 MB) and four detail finders (15 to 800 MB), plus any compatible Hugging Face model you add. Scrub checks your processor, memory, storage and graphics chip, recommends one, and shows the real time per page after you've used it. Download, switch, cancel and delete in the Models window.
- **Keeps going in the background**: switch tabs or minimize while it scans; the tab title shows progress. (iPhones and iPads pause web pages when you leave the browser; scanning continues when you come back.)
- **Smart filter**: every value is sorted into a type — names, companies, places, emails, phone numbers, addresses, dates, money, IDs & account numbers, other numbers, links & usernames, other text — and you pick which types get scrubbed (with live counts). Presets: Smart, Names only, Contact info, People & places, Numbers, Everything. Labels and headings (`Name:`, `Total Due:`, column headers, big titles) stay readable by default.
- **Scrambling**: numbers become `#`, letters become `a` (`A` if capital), symbols stay: `jane.doe@mail.com` → `aaaa.aaa@aaaa.aaa`, `(555) 014-2290` → `(###) ###-####`.
- **Review & edit**: tap any word to hide/show it, or draw a lasso to **Hide** words, **Show** words (also removes covers), or **Cover** any area (photos, logos, signatures). Undo, zoom, hold-to-compare, and per-file filter overrides.
- **Exports match the input**: PNG → PNG, JPG → JPG, WebP → WebP, PDF → PDF (multi-page). **Save all** saves each file separately (on phones it opens the share sheet); **.zip** bundles them. HEIC/GIF/BMP come back as JPG/PNG.

## Privacy and security

- **There is no server.** Files are opened, read, scrubbed and exported inside your browser tab.
- **The browser enforces it.** `index.html` carries a Content Security Policy that blocks the page and all of its workers from connecting to, sending to, or loading from any other site. All libraries, fonts and text readers are served from this repo.
- **Downloads are sealed off.** Detail finder models come from Hugging Face through `downloads.html`, a separate hidden frame that is only ever given a model's name.
- **Nothing is saved.** Files, text and edits live in memory and are gone when the tab closes. Only settings and downloaded models are stored (plus your Always hide list, if you ask for that).
- **PDF code execution is off** (`isEvalSupported: false`, and the policy blocks `eval`).
- **Exports are flat pictures.** Scrubbed files contain no hidden text layer, metadata or original pixels under the placeholders. The original file name is kept, so rename files whose names are sensitive.

What this can't protect against: malware or a malicious browser extension on your own computer, or someone taking over the GitHub account that hosts the site.

## Project layout

```
index.html          markup + security policy
downloads.html      sealed frame that fetches models from Hugging Face
css/app.css         styles + animations
js/main.js          app state, file list, filters, saving
js/background.js    keeps scans running in hidden tabs
js/ocr.js           opens files, reads a PDF's own text, scans pages
js/engine.js        OCR worker pool: finds lines, straightens them, reads them
js/ocr-worker.js    runs the OCR models (ONNX Runtime)
js/ink.js           exact word boxes from the ink on the page
js/sweep.js         second look across pages + always-hide list
js/match.js         finds matching pages and maps edits between them
js/edits.js         applies, syncs and undoes edits
js/models.js        model list, device check, downloads
js/model-ui.js      the Models window
js/downloader.js    code inside downloads.html
js/finder.js        detail finder client; js/finder-worker.js runs it
js/classify.js      sorts words into categories; js/vocab.js word lists
js/paint.js         draws the scrubbed page
js/viewer.js        review sheet: tap, lasso, cover, undo, zoom
js/exporter.js      same-format export, share/download, zip
js/spawn.js         starts workers that inherit the security policy
vendor/             third-party libraries and OCR models (local copies)
```

## Use it

Open `index.html` through any static host, e.g. GitHub Pages, or locally:

```
python -m http.server 8000
```

then go to http://localhost:8000. (Opening the file directly with `file://` won't work because the OCR engine runs in a web worker.)

## Limits

Reading can still miss very faint, stylized or handwritten text, and it doesn't detect photos, logos or signatures (use Cover). The readers cover Latin-script languages. Without a detail finder, names are found from labels (`Name:`, `Customer:`…), column headers, titles (Mr., Dr.) and a list of common names; anything else lands in "Other text", which is scrubbed by default. Placeholders keep the length of the original. Always review each file before sharing it.

## Third-party code (in `vendor/`)

PP-OCRv6 models (Apache-2.0, modified, see `vendor/ocr/NOTICE.txt`), ONNX Runtime Web 1.31 (MIT), Transformers.js 4.3.2 (Apache-2.0), pdf.js 3.11.174 (Apache-2.0), jsPDF 2.5.1 (MIT), JSZip 3.10.1 (MIT), Manrope and JetBrains Mono (OFL 1.1). Detail finder models keep their own licenses, shown in the Models window.
