# Vendored libraries (loaded only by "Import bank statement")

Self-hosted so the app needs no CDN and stays free. Fetched on first use, then cached by the service worker.

| Folder | Package | Version | License |
|---|---|---|---|
| `pdfjs/` | [pdfjs-dist](https://github.com/mozilla/pdf.js) (legacy build) | 4.10.38 | Apache-2.0 |
| `tesseract/` `tesseract.min.js`, `worker.min.js` | [tesseract.js](https://github.com/naptha/tesseract.js) | 5.1.1 | Apache-2.0 |
| `tesseract/` `tesseract-core-*.wasm.js` | [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | 5.1.1 | Apache-2.0 |
| `tesseract/eng.traineddata.gz` | [@tesseract.js-data/eng](https://github.com/naptha/tessdata) `4.0.0_best_int` (Tesseract tessdata, Apache-2.0) | 1.0.0 | MIT (package) |

Update: `npm i pdfjs-dist@4 tesseract.js@5 @tesseract.js-data/eng` in a scratch folder and copy the same files.
