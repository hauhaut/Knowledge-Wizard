# Bundled libraries

The extension loads every file here from its own package; no runtime CDN is used. Each library below is the published file, unmodified, with the SHA256 of its bytes (LF line endings) and its license.

## Markdown and sanitizing (loaded with the panel)

micromark reads every Markdown export, copy and vault note back as CommonMark and as GitHub does before it leaves the panel (`src/answers/visuals.js`). Marked and DOMPurify are pinned in package-lock.json: `npm ci --ignore-scripts` retrieves the same files as `node_modules/marked/lib/marked.umd.js` and `node_modules/dompurify/dist/purify.min.js`.

| File | Package, version and source | License | SHA256 |
|---|---|---|---|
| `marked.umd.js` | [marked 18.0.12](https://registry.npmjs.org/marked/-/marked-18.0.12.tgz) (`npm pack marked@18.0.12`, registry integrity `sha512-LEm4ga2YeI2T3GVHj9b0BaDPPk93LLTHMFeMyQbNIzPxc8vCI0y/scy0ZA6z6lXKyT9j9Nhl/OC6ZYKYGuFScA==`), `package/lib/marked.umd.js` | MIT, `marked-LICENSE` | `FA0CFBF0181339312EAA3709B577AD698FC21A9BAA42D580A3FD1F267B19B4A8` |
| `marked-LICENSE` | the same tarball, `package/LICENSE` | | `8E3A3F82F59A60958F56CA08F445647C32A4733DC7CA6C2C46F6EB898471AB9C` |
| `purify.min.js` | [dompurify 3.5.1](https://registry.npmjs.org/dompurify/-/dompurify-3.5.1.tgz) (`npm pack dompurify@3.5.1`, registry integrity `sha512-9fRTM0QJhaSDzR2y4Ym59AW3J3wvNIsQrFQmDilCsExEA/Daks2t5UXh75tE38PB7v8S2/3+JP1UT89Zo9YvEg==`), `package/dist/purify.min.js` | MPL-2.0 OR Apache-2.0; the Apache-2.0 text is `purify-LICENSE` | `A13BE6D8A4A810F42894A3112B219D642E403146100AFEE22D923A0AE9476D64` |
| `purify-LICENSE` | the same tarball, `package/LICENSE` | | `CFC7749B96F63BD31C3C42B5C471BF756814053E847C10F3EB003417BC523D30` |
| `micromark.min.js` | micromark 4.0.2 and micromark-extension-gfm 3.0.0 with the 25 packages they import, all pinned in package-lock.json and named in `micromark-LICENSE`, made into one script by esbuild 0.28.2. No package publishes this file: `tests/unit/vendor.test.cjs` builds it again from `node_modules` and compares, and writes it with `KW_VENDOR_WRITE=1` | MIT, `micromark-LICENSE` | `C09B3738FC73D06F1CC09AF667254186EE0FC1B10618546085D0F12276442193` |
| `micromark-LICENSE` | the list of the bundled packages with their versions, then `package/license` of the micromark tarball, which each of them carries | | `AD67B935385ADB5973A67D4F6A892CF28E61EE601BE0BBED06325D8443A65033` |

## PDF reading (loaded when a PDF is read)

PDF.js 4.6.82, Apache-2.0 (`pdf-LICENSE`; each file also carries Mozilla's notice in its header). `extract.js`, `pdf-vision.js` and `pdf-reader.js` in `src/sources/` import `pdf.min.mjs` and give `pdf.worker.min.mjs` to it as its worker. Source: the npm tarball [pdfjs-dist-4.6.82.tgz](https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-4.6.82.tgz) (`npm pack pdfjs-dist@4.6.82`, registry integrity `sha512-BUOryeRFwvbLe0lOU6NhkJNuVQUp06WxlJVVCsxdmJ4y5cU3O3s3/0DunVdK1PMm7v2MUw52qKYaidhDH1Z9+w==`). Both files are byte-identical to the tarball's legacy build in `package/legacy/build/`. The modern build in `package/build/` has other bytes (`pdf.min.mjs` `CD6133C9C669B5D44C13873EE59A4E402E956CD61D21CF01EC19F25DE70937DD`, `pdf.worker.min.mjs` `CFFB06ED20994B301366DCE45327902440E6669E667B2F765EB54C55CAFAE8D4`), so those are not what ships.

| File | Package, version and source | License | SHA256 |
|---|---|---|---|
| `pdf.min.mjs` | [pdfjs-dist 4.6.82](https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-4.6.82.tgz), `package/legacy/build/pdf.min.mjs` | Apache-2.0, `pdf-LICENSE` | `3702C629A40386D9911B55BD9498A5661875B5304C439E727DC43C3396B54628` |
| `pdf.worker.min.mjs` | the same tarball, `package/legacy/build/pdf.worker.min.mjs` | Apache-2.0, `pdf-LICENSE` | `8DF5694B2F6385FED14D8362A98F967FEB1BFF98532518F72300A252D78D0DF7` |
| `pdf-LICENSE` | the same tarball, `package/LICENSE` | | `0D542E0C8804E39AA7F37EB00DA5A762149DC682D7829451287E11B938E94594` |

## Page extraction

Unmodified files from the npm tarballs. Page extraction injects them into the tab with `chrome.scripting.executeScript({ files })`; the panel loads the same files to read fetched pages without a tab. Hashes are of the published bytes (LF line endings).

| File | Package, version and source | License | SHA256 |
|---|---|---|---|
| `Readability.js` | [@mozilla/readability 0.6.0](https://registry.npmjs.org/@mozilla/readability/-/readability-0.6.0.tgz), `package/Readability.js` | Apache-2.0, notice in `readability-LICENSE` | `34DCAB3D0832D0019F02990EED6B6124E029E8C32B9F0C6F2550544FF8DFF174` |
| `turndown.js` | [turndown 7.2.5](https://registry.npmjs.org/turndown/-/turndown-7.2.5.tgz), `package/dist/turndown.js` | MIT, `turndown-LICENSE` | `F46330E27D6009ECC3B001237E735CF58293772D2A465436A61DE6F536B59A81` |
| `turndown-plugin-gfm.js` | [turndown-plugin-gfm 1.0.2](https://registry.npmjs.org/turndown-plugin-gfm/-/turndown-plugin-gfm-1.0.2.tgz), `package/dist/turndown-plugin-gfm.js` | MIT, `turndown-plugin-gfm-LICENSE` | `CF744CC1B7580F06D64CE236A4FF2630A53D389ECCF2133A09D71CA443511912` |

For reviewers: Readability assigns `innerHTML` on the cloned document it is given, to restore the page between its retries and to unwrap images inside `noscript`. The clone is inert, its scripts do not run, and what comes out is read as DOM by Turndown to write Markdown; neither is inserted into a live page or the panel. Turndown parses strings with `DOMParser`; its `document.write` branch belongs to a fallback parser that runs only where `DOMParser` cannot parse HTML. Neither library uses `eval` or `new Function`.

## Library search (loaded when the library is first used)

Unmodified file from the npm tarball. `src/library/library.js` loads it with `loadScript` the first time the library is searched or updated; it defines `MiniSearch` and uses neither `eval` nor `new Function`. The hash is of the published bytes (LF line endings).

| File | Package, version and source | License | SHA256 |
|---|---|---|---|
| `minisearch.js` | [minisearch 7.2.0](https://registry.npmjs.org/minisearch/-/minisearch-7.2.0.tgz) (`npm pack minisearch@7.2.0`, registry integrity `sha512-dqT2XBYUOZOiC5t2HRnwADjhNS2cecp9u+TJRiJ1Qp/f5qjkeT5APcGPjHw+bz89Ms8Jp+cG4AlE+QZ/QnDglg==`), `package/dist/umd/index.js` | MIT, `minisearch-LICENSE` | `03C27931EB603AF1D3358579E9885EAFDB6A2F5FA9929557B3E77D7E99D06D03` |

## Redline (loaded when two versions are first compared)

Unmodified file from the npm tarball. `src/evidence/redline.js` loads it with `loadScript` the first time two versions are compared; it defines `Diff` and uses neither `eval` nor `new Function`. The hash is of the published bytes (LF line endings).

| File | Package, version and source | License | SHA256 |
|---|---|---|---|
| `diff.min.js` | [diff 9.0.0](https://registry.npmjs.org/diff/-/diff-9.0.0.tgz) (`npm pack diff@9.0.0`, registry integrity `sha512-svtcdpS8CgJyqAjEQIXdb3OjhFVVYjzGAPO8WGCmRbrml64SPw/jJD4GoE98aR7r25A0XcgrK3F02yw9R/vhQw==`), `package/dist/diff.min.js` | BSD-3-Clause, `diff-LICENSE` | `B51A9D2885F2C090DC97B981027395F7E7E6558A46C75AE3747DB267913A89AB` |
| `diff-LICENSE` | the same tarball, `package/LICENSE` | | `EDA81A415869E67809F6A9F3FD6056062CB83A462118E07EEC5E92B2E0C40CE9` |

## Card icons (drawn in visual cards)

Lucide 1.85.0, ISC licence; the icons Lucide took from Feather carry Feather's MIT licence, and `lucide/LICENSE` holds both. Source: the npm tarball [lucide-static-1.85.0.tgz](https://registry.npmjs.org/lucide-static/-/lucide-static-1.85.0.tgz) (`npm pack lucide-static@1.85.0`, registry integrity `sha512-xDHdPDFEPWlgdMyA0molkUwcqZQMo5mTO0TTAMa1gymr3VeGs7LMZjwrsIDwP4yUAqYuImaOyN0t1Ek54+HusQ==`). The 200 icons named in `VISUAL_ICONS` (`src/answers/visuals.js`) are `package/icons/<name>.svg` and `lucide/LICENSE` is `package/LICENSE`, byte-identical to the tarball. A card draws an icon as a CSS mask of its file (an exported page as a data URL of it), so no SVG is inserted into an answer.

`lucide/SHA256SUMS` lists the SHA256 of every file in the directory (`cd vendor/lucide && sha256sum -c SHA256SUMS`, which `tests/unit/vendor.test.cjs` also checks; `.gitattributes` keeps the files' LF bytes on every checkout); the list itself hashes to:

| File | SHA256 |
|---|---|
| `lucide/SHA256SUMS` | `7D64E85BDB94F7FBDABF177DD44B3852390F7C285089A3B8DA54B7B1604A302F` |

## UI icons (`icons/ui/`, drawn by `src/panel/chat.css`)

Seven line icons: `copy`, `edit`, `page`, `pin`, `refresh`, `speaker` and `trash`. Their path data was compared, as absolute segments with coordinate rounding ignored, with every icon of feather-icons 4.29.0 and of lucide-static 0.16.29, 0.100.0, 0.200.0, 0.263.0, 0.300.0, 0.400.0, 0.468.0, 0.544.0, 1.0.0 and 1.85.0 (the vendored release):

- `edit.svg` matches Feather's `edit-3` (Lucide's `edit-3` up to 0.200.0, its `pen-line` in 0.263.0 and 0.300.0): all six segments within 0.025, the arc radius 2.121 written 2.1.
- `pin.svg` matches Lucide's `pin` of 0.100.0 to 0.300.0 (the icon differs from 0.400.0 on): all 17 segments within 0.055, coordinates rounded to one decimal.
- `speaker.svg`: the speaker body and the inner wave match `volume-1` of Feather and Lucide, rounded; the outer wave (`a9 9 0 0 1 0 13`) is not `volume-2`'s (`a10 10 0 0 1 0 14.14`).
- `copy.svg`, `page.svg`, `refresh.svg` and `trash.svg` match no icon of these sets (with any one icon at most three of their four to eleven segments coincide, such as `refresh`'s arrowhead): they are simplified line icons drawn in the style of Lucide and Feather.

Lucide is ISC licensed and the icons it took from Feather are MIT licensed; both notices are in `lucide/LICENSE`. They apply to `edit`, `pin` and `speaker`, and to any other of the seven that is held to derive from those sets.

## Fonts

Unmodified Adobe font distributions, bundled under the SIL Open Font License 1.1. Licenses are in `source-sans-LICENSE.md` and `source-serif-LICENSE.md`.

- Source Sans 3 upright/italic variable WOFF2: [source-sans at 87b37a2](https://github.com/adobe-fonts/source-sans/tree/87b37a2daaed80fcb8e8ccb0085c4d72ddade12e/WOFF2/VF), `SourceSans3VF-Upright.ttf.woff2` and `SourceSans3VF-Italic.ttf.woff2`, renamed `source-sans-3.woff2` and `source-sans-3-italic.woff2`.
- Source Serif 4 semibold WOFF2: [source-serif at 5f220b1](https://github.com/adobe-fonts/source-serif/blob/5f220b17d27ed64873f22cde0dd593685387bd19/WOFF2/TTF/SourceSerif4-Semibold.ttf.woff2), renamed `source-serif-4.woff2`.

Fonts load from the extension package, with no network request or tracking.

SHA256 of the bundled files:

| File | SHA256 |
|---|---|
| `source-sans-3.woff2` | `5F16566F7A40D39B339AD26BE151FA5A1AB1F0C2574C7A2E619765584A1ACBD8` |
| `source-sans-3-italic.woff2` | `B4959ABC0569392F87C6C6AC612F90E3FE0104D283724189B7D8B6F61AF347D3` |
| `source-serif-4.woff2` | `457A13AC92E977D82E376038A2DAAC7FDB5433610910BF5787BDF6C1C3781865` |

## Math (loaded when the first formula appears)

KaTeX 0.19.1, MIT licence (`katex/LICENSE`); its fonts are under the SIL Open Font License 1.1 (`katex/fonts-LICENSE`). Source: the npm tarball [katex-0.19.1.tgz](https://registry.npmjs.org/katex/-/katex-0.19.1.tgz) (`npm pack katex@0.19.1`, registry integrity `sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA==`). Files are byte-identical to the tarball, except `katex/fonts-LICENSE`:

- `katex/katex.min.js` and `katex/katex.min.css` from `package/dist/`.
- `katex/mhchem.min.js` from `package/dist/contrib/mhchem.min.js`: the `\ce` and `\pu` chemistry macros, loaded right after KaTeX.
- `katex/fonts/*.woff2` from `package/dist/fonts/`. The font files carry the SIL Open Font License notice in their own name tables (Design Science, Inc. and Khan Academy, reserved names KaTeX_*). Only WOFF2 ships: `katex.min.css` also names WOFF and TTF files, which browsers that read WOFF2 never request.
- `katex/fonts-LICENSE` is not in the tarball, which carries only the MIT text. Its first lines are the copyright and Reserved Font Name lines of the fonts' own name tables (name ID 13; the twenty files share one notice, with the reserved name of their family), and the SIL OFL 1.1 text below them is `source-sans-LICENSE.md` from its line 8 on, unchanged: the same licence as Adobe's fonts.

| File | SHA256 |
|---|---|
| `katex/katex.min.js` | `FA140498B8CFC8302CBE5E7CB1BDBC1F952BC38B3FA258EDE09E73EDBF9A74BC` |
| `katex/katex.min.css` | `00E0B094171B07F58422075F469B4FEAC2B2F7BCE1AEEC943C08DA4D697F4DCF` |
| `katex/mhchem.min.js` | `AAF20145C0B8ECD450CCF6EB0CEBECE2F77D8E6A02C30D291F28C1167B57B2DF` |
| `katex/LICENSE` | `766CCC1F306C885AA45542A9846BBD0A505B27A0374F146778171C2254CE18E3` |
| `katex/fonts-LICENSE` | `CD9A50157C33DCED2AB167BB99C446E1A6061850678CB87FF5103D1779575873` |
| `katex/fonts/KaTeX_AMS-Regular.woff2` | `0CDD387C9590A1A9F9794560022DBB59654A7D86F187AA0C81495AD42D3A7308` |
| `katex/fonts/KaTeX_Caligraphic-Bold.woff2` | `DE7701E42CF1F4CF0B766C03FB27977207EEE2F4FD5D76FA82188406DA43EA4C` |
| `katex/fonts/KaTeX_Caligraphic-Regular.woff2` | `5D53E70AD607C2352162DEC9E0923FB54ECDAFACCBF604CD8DCF7D00FACB989B` |
| `katex/fonts/KaTeX_Fraktur-Bold.woff2` | `74444EFD593C005E3F4573B44524704C0AF0A937FE911CCA9E94068D0D140D3F` |
| `katex/fonts/KaTeX_Fraktur-Regular.woff2` | `51814D270D06FF0255DBA0799994FA4D8C84D11F09951D47595F4ABB1F3602DC` |
| `katex/fonts/KaTeX_Main-Bold.woff2` | `0F60D1B897938EC918C8CE073092411BAF9438F6739465693FF18B0F9D20B021` |
| `katex/fonts/KaTeX_Main-BoldItalic.woff2` | `99CD42A3C072D918F2F44984A807CF7AA16E13545FD0875FC07C6C65F99E715B` |
| `katex/fonts/KaTeX_Main-Italic.woff2` | `97479CA6CCE906ABC961ECAC96FAA5F9CA2E61B8E7670D475826BCDEE9A7C267` |
| `katex/fonts/KaTeX_Main-Regular.woff2` | `C2342CD8B869E01752A9321DC17213FC40D4D04C79688C1D43F2CF316ABD7866` |
| `katex/fonts/KaTeX_Math-BoldItalic.woff2` | `DC47344DBB6CB5B655C8460D561F4DF5F501B90C804AD3C6CEC65FE322351AB1` |
| `katex/fonts/KaTeX_Math-Italic.woff2` | `7AF58C5EC8F132A2DDDE9027C6D7814DECCE4D3B822A11192A42A20E2E973264` |
| `katex/fonts/KaTeX_SansSerif-Bold.woff2` | `E99AE51144BF1232EFCC1BFE5ADD36262C6866B0FAAB24FA75740E1B98577A62` |
| `katex/fonts/KaTeX_SansSerif-Italic.woff2` | `00B26AC825E2095056396E0553B8AC26D3F8AD158C3826E28B4C45B385C4714A` |
| `katex/fonts/KaTeX_SansSerif-Regular.woff2` | `68E8C73EF42AFD3CCEC58BF0FBA302CCE448938E7FC020A5E31F8A952EEE1342` |
| `katex/fonts/KaTeX_Script-Regular.woff2` | `036D4E95149B69FF9BCC0CD55771EFEB25FFA3947293E69ACD78D5AC328C684B` |
| `katex/fonts/KaTeX_Size1-Regular.woff2` | `6B47C40166B6DBE21A5DFCA7718413F2147FD2399BE1BA605D8AD39CEDF25DFE` |
| `katex/fonts/KaTeX_Size2-Regular.woff2` | `D04C54219F9EAEC6D4D4FD42DFB28785975A4794D6B2FC71E566B9CD6DB842DD` |
| `katex/fonts/KaTeX_Size3-Regular.woff2` | `73D591271B1604960CB10BB90FEE021670AF7297017E0E98480B332D11F51995` |
| `katex/fonts/KaTeX_Size4-Regular.woff2` | `A4AF7D414440A1C1790825CFB700CF9CF43B0F2C4B04F0EBC523011AD9853EC0` |
| `katex/fonts/KaTeX_Typewriter-Regular.woff2` | `71D517D67827787CFABDF186914CC3358EDA539E37931941F2B2FD4A21F68C0B` |

## Syntax highlighting (loaded when the first labelled code block appears)

highlight.js 11.12.0, BSD-3-Clause licence (`highlight-LICENSE`). Source: the npm tarball [@highlightjs/cdn-assets-11.12.0](https://registry.npmjs.org/@highlightjs/cdn-assets/-/cdn-assets-11.12.0.tgz) (`npm pack @highlightjs/cdn-assets@11.12.0`, registry integrity `sha512-KvOKXODaiFmId9xaq3xc5xCL66wVLUuOngDbO9B/kewbFTqdGbn2nJxNhN3H5R1cgDTVj6R8vH0zgiNDEGjpDw==`). Files are byte-identical to the tarball:

- `highlight.min.js` is `package/highlight.min.js`, the 37-language common build (with aliases such as `js`, `ts`, `sh`, `yml`, `toml`, `html`).
- `languages/{dockerfile,latex,nginx,powershell}.min.js` are `package/languages/*.min.js`. Each is fetched only when a block uses that language.

The token colors live in `src/answers/render.css`; the stock highlight.js themes are not bundled.

| File | SHA256 |
|---|---|
| `highlight.min.js` | `8AB71EB09C51F501E5E25157D9CFF100E46CC29BCBFC744D0B746D451FCA7F53` |
| `highlight-LICENSE` | `6C081431591D9DF696C82DC598FE1423765B8A299B200ED00B281AFD0F64C490` |
| `languages/dockerfile.min.js` | `D96F73B077D654D776795097CF49AFAE5DCE3CE453106AF022EAE013AD2EC8B1` |
| `languages/latex.min.js` | `12C8743607535B327BCEBD954B0228CF39B7844704123319A7FB594A7DB94CE7` |
| `languages/nginx.min.js` | `8C53CC63CE0CF4EC0AD80B77273DE23DEC6974AB069D46D14D5C75FEBE880E1F` |
| `languages/powershell.min.js` | `FC298B3E0DB362E531E6D58988B7A78F83DA19DF6B5D74DB75BC961B2BFBFD3D` |

## Diagrams (loaded when the first diagram appears)

Mermaid 12.4.0, MIT licence (`mermaid/LICENSE`, bundled third-party notices in `mermaid/THIRD_PARTY_NOTICES`). Source: the npm tarball [mermaid-12.4.0.tgz](https://registry.npmjs.org/mermaid/-/mermaid-12.4.0.tgz) (`npm pack mermaid@12.4.0`, registry integrity `sha512-j2gvsGUFeS/53WdYLl9H5G2YtMZX9G/PlCvV3E5Pf4j5XSnK19DwazU6wki7OTcKeYKed7+qujRDLhy8NV2zBg==`). `mermaid/mermaid.esm.min.mjs` and `mermaid/chunks/mermaid.esm.min/*.mjs` are `package/dist/mermaid.esm.min.mjs` and the minified chunks beside it, byte-identical to the tarball. `src/answers/diagrams.js` imports the entry module on the first diagram and the browser then fetches only the chunks that diagram type needs. The single-file `mermaid.min.js` build is not used: at 5.7 MB it is over the 4 MB file limit of addons.mozilla.org (`web-ext lint` reports FILE_TOO_LARGE), and the largest chunk here is 1.6 MB.

Hashes are of the published files, which use LF line endings; `.gitattributes` (`vendor/** -text`) keeps those bytes on every checkout.

Its eval-like code, which `web-ext lint` reports as five DANGEROUS_EVAL warnings, is `Function("return this")` (a global-object fallback that a browser page never reaches) and an indirect `eval` placed after an unconditional `return` in `toFastProperties`, which never runs. `tests/extension/render.test.cjs` draws every supported diagram type in the real extension under its content security policy, and `tests/extension/firefox-render-smoke.py` does the same in Firefox. Diagrams are drawn with `securityLevel: "strict"`, config blocks and style urls are removed from the source before drawing, and the SVG is sanitized again in `src/answers/diagrams.js`.

ELK layout code: `mermaid/chunks/mermaid.esm.min/elk-QQWTBHY4.mjs`, the chunk Mermaid loads for its `elk` layout, is Mermaid's own ELK adapter (MIT) around [elkjs](https://github.com/kieler/elkjs) 0.12.0, the Eclipse Layout Kernel compiled to JavaScript (`lib/elk.bundled.js` of [elkjs-0.12.0.tgz](https://registry.npmjs.org/elkjs/-/elkjs-0.12.0.tgz), `npm pack elkjs@0.12.0`, registry integrity `sha512-YZcKynxVxYoKIOEpywEPwCFdg+BTbxQRNf3pbwdDCvc8O3kQD8bmIwSxKU1eOTVc4Xo+VG9Te+575mlfvOrhEQ==`). Mermaid 12.4.0 depends on `elkjs ^0.12.0` (0.12.2 was the newest 0.12.x when it was published), but its build used 0.12.0: the `sources` of the chunk's source map in the Mermaid tarball name `node_modules/.pnpm/elkjs@0.12.0/`, and the chunk has the string literals of 0.12.0 and none of the ones 0.12.1 added. elkjs is licensed `EPL-2.0 OR GPL-3.0-or-later`; this extension uses it under the Eclipse Public License 2.0, whose text is `mermaid/elk-LICENSE.md` (`package/LICENSE.md` of that tarball; 0.12.0, 0.12.1 and 0.12.2 ship the same file). The source of elkjs is at https://github.com/kieler/elkjs (the `repository` of its package.json) and the Eclipse Layout Kernel it is built from is at https://www.eclipse.org/elk/.

`mermaid/SHA256SUMS` lists the SHA256 of every file of the Mermaid tarball in the directory (`cd vendor/mermaid && sha256sum -c SHA256SUMS`); the list itself hashes to the first row below. `mermaid/elk-LICENSE.md` is from the elkjs tarball, so it is hashed here instead:

| File | SHA256 |
|---|---|
| `mermaid/SHA256SUMS` | `8C01C3C709551F93EEA5F6B848EFA446D741A72ADD732D50D224B8C013B403BC` |
| `mermaid/elk-LICENSE.md` | `637E81F4A1B6B4079535C499FCA05E238CF7605C1FF5B76D60D7DA7CE96700C9` |

## What the bundles carry

Besides elkjs, the Mermaid chunks bundle code of 58 other npm packages, for which Mermaid's tarball ships no licence text. `mermaid/BUNDLED-LICENSES` holds the licence file of each, from its npm tarball at the bundled version, with the NOTICE of the chevrotain repository and the notices of code that cytoscape and layout-base carry inside their own builds; its header says how each package was found. The `.map` files in Mermaid's tarball list the packages with their versions (`node_modules/.pnpm/<name>@<version>/` in `sources`), and the pre-built bundle of `@mermaid-js/parser` they include names the ones inside it the same way in its code: Langium 4.4.0, chevrotain-allstar, vscode-jsonrpc, vscode-uri and the vscode-languageserver packages. Found by name in the chunks here: d3 and its modules (ISC; BSD-3-Clause for d3-sankey, d3-ease and the older d3-array, d3-path and d3-shape that d3-sankey uses), dagre-d3-es, cytoscape with the fcose and cose-bilkent layouts, KaTeX 0.18.11 (a second copy, beside `katex/`), marked 16.3.0, dayjs, lodash-es, js-yaml, roughjs, Langium and the vscode-languageserver packages (all MIT), khroma (MIT; the minified chunks no longer carry its name, but `chunk-OI4SXON4.mjs` holds its colour code: the channel helpers `hue2rgb`, `hsl2rgb`, `rgb2hsl` and `toLinear`, and the table of named colors as hex strings), chevrotain (Apache-2.0) and DOMPurify 3.4.17 (MPL-2.0 OR Apache-2.0; its header stays in `chunk-OI4SXON4.mjs`, and its LICENSE is `purify-LICENSE`, byte for byte). `pdf.min.mjs` and `pdf.worker.min.mjs` bundle core-js 3.38.1 (MIT; the license link is inside both files), and the worker also bundles OpenJPEG 2.5.2 (BSD-2-Clause; no notice inside the file), compiled to WebAssembly by Mozilla's pdf.js.openjpeg (BSD-2-Clause) with Emscripten, whose runtime and musl libc come with it (MIT). `pdf-BUNDLED-LICENSES` holds the licence files of these five, and its headers say where each was taken from.

Both files are put together from those tarballs and repositories, so they are hashed here:

| File | SHA256 |
|---|---|
| `mermaid/BUNDLED-LICENSES` | `EBECFE4F1C3C52C44A83BFC06EB014A19D9851A55AEA6B0A29447DB89D6A3273` |
| `pdf-BUNDLED-LICENSES` | `7B35A6A2AA898560487988654038176571E5844210EDEEA1430C408449680458` |
