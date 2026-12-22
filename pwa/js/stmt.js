/**
 * Read a bank statement file on the phone: PDF text (pdf.js) or, for images and PDFs made of images,
 * the text in the picture (Tesseract, on the phone, free). Nothing is uploaded except the resulting text lines.
 * Output: pages [{ ocr, lines: [[cell, cell, …], …] }]: a line is the text pieces left → right, split on wide gaps.
 */
const VENDOR = new URL('../vendor/', import.meta.url).href;

let pdfjsP = null;
function pdfjs() {
  if (!pdfjsP) {
    pdfjsP = import(VENDOR + 'pdfjs/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = VENDOR + 'pdfjs/pdf.worker.min.mjs';
      return m;
    });
  }
  return pdfjsP;
}

let ocrP = null;
function ocrWorker(onProgress) {
  if (!ocrP) {
    ocrP = (async () => {
      if (!window.Tesseract) {
        await new Promise((ok, fail) => {
          const s = document.createElement('script');
          s.src = VENDOR + 'tesseract/tesseract.min.js';
          s.onload = ok; s.onerror = () => fail(new Error('ocr_load'));
          document.head.appendChild(s);
        });
      }
      const w = await window.Tesseract.createWorker('eng', 1, {
        workerPath: VENDOR + 'tesseract/worker.min.js',
        corePath: VENDOR + 'tesseract/',
        langPath: VENDOR + 'tesseract/',
        gzip: true,
        logger: (m) => { if (m.status === 'recognizing text' && ocrProgress) ocrProgress(m.progress); }
      });
      await w.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '6' });
      return w;
    })();
    ocrP.catch(() => { ocrP = null; });
  }
  return ocrP;
}
let ocrProgress = null;

/** Close the OCR worker (frees ~100 MB on the phone). */
export async function done() {
  if (!ocrP) return;
  try { (await ocrP).terminate(); } catch { /* ignore */ }
  ocrP = null;
}

/** pdf.js text items → lines of cells (same rules as the server tests use). */
function itemsToLines(items) {
  const its = items.filter((it) => it.str && it.str.trim() && Math.abs(it.transform[1]) < 0.01) // drop rotated side text
    .map((it) => ({ x: it.transform[4], y: it.transform[5], w: it.width, s: it.str, h: Math.abs(it.transform[3]) || 8 }));
  its.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of its) {
    const r = rows.find((row) => Math.abs(row.y - it.y) <= 2.5);
    if (r) r.items.push(it); else rows.push({ y: it.y, items: [it] });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.items.sort((a, b) => a.x - b.x);
    const cells = [];
    let cur = null;
    for (const it of r.items) {
      const gap = cur ? it.x - cur.end : Infinity;
      if (cur && gap < it.h * 0.6) { cur.s += (gap > it.h * 0.15 ? ' ' : '') + it.s; cur.end = it.x + it.w; }
      else { cur = { s: it.s, end: it.x + it.w }; cells.push(cur); }
    }
    return cells.map((c) => c.s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  }).filter((l) => l.length);
}

/** Tesseract result → lines of cells: words closer than ~1 letter height stay in one cell. */
function ocrLines(data) {
  const out = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
    const cells = [];
    let cur = null;
    for (const w of l.words) {
      const h = (w.bbox.y1 - w.bbox.y0) || 20;
      if (cur && w.bbox.x0 - cur.x1 < h * 0.9) { cur.s += ' ' + w.text; cur.x1 = w.bbox.x1; }
      else { cur = { s: w.text, x1: w.bbox.x1 }; cells.push(cur); }
    }
    out.push({ y: l.bbox.y0, cells: cells.map((c) => c.s) });
  }
  out.sort((a, b) => a.y - b.y);
  return out.map((l) => l.cells).filter((l) => l.length);
}

async function ocrCanvas(canvas, onProgress) {
  const w = await ocrWorker();
  ocrProgress = onProgress;
  try {
    const { data } = await w.recognize(canvas, {}, { blocks: true });
    return ocrLines(data);
  } finally { ocrProgress = null; }
}

async function readPdf(file, { onStatus, askPassword }) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  task.onPassword = async (update, reason) => {
    const pw = await askPassword(reason === lib.PasswordResponses.INCORRECT_PASSWORD);
    if (pw === null) { task.destroy(); return; }
    update(pw);
  };
  let doc;
  try { doc = await task.promise; } catch (e) {
    if (e?.name === 'PasswordException') throw Object.assign(new Error('pdf_password'), { code: 'pdf_password' });
    throw Object.assign(new Error('pdf_unreadable'), { code: 'pdf_unreadable' });
  }
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const lines = itemsToLines(tc.items);
    if (lines.length >= 3) { pages.push({ ocr: false, lines }); onStatus(`Read page ${p} of ${doc.numPages}`); continue; }
    // a PDF made of pictures (myBCA "Mutasi Rekening"): draw the page and read the text in it
    onStatus(`Reading the picture on page ${p} of ${doc.numPages}…`);
    const vp = page.getViewport({ scale: 2.5 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    // intent 'print' draws without requestAnimationFrame, so it keeps going if the app is in the background
    await page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
    pages.push({ ocr: true, lines: await ocrCanvas(canvas, (x) => onStatus(`Reading the picture on page ${p} of ${doc.numPages}… ${Math.round(x * 100)}%`)) });
    canvas.width = canvas.height = 0;
  }
  doc.destroy();
  return pages;
}

async function readImage(file, { onStatus }) {
  onStatus(`Reading the text in ${file.name}…`);
  const bmp = await createImageBitmap(file);
  // small screenshots read better a bit larger
  const scale = bmp.width < 1400 ? Math.min(3, 1400 / bmp.width) : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const lines = await ocrCanvas(canvas, (x) => onStatus(`Reading the text in ${file.name}… ${Math.round(x * 100)}%`));
  canvas.width = canvas.height = 0;
  return [{ ocr: true, lines }];
}

/**
 * files: FileList/array. Several PDFs = several statements (each page is stamped with its file number `doc`, the
 * server reads each statement on its own); several images = the pages of one statement, in order.
 * opts: { onStatus(text), askPassword(retry) → Promise<string|null> }
 */
export async function readFiles(files, opts) {
  const pages = [];
  let doc = 0;
  for (const f of files) {
    const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    let got;
    if (isPdf) got = await readPdf(f, opts);
    else if (f.type.startsWith('image/') || /\.(png|jpe?g|heic|webp)$/i.test(f.name)) got = await readImage(f, opts);
    else throw Object.assign(new Error('file_type'), { code: 'file_type' });
    got.forEach((p) => { p.doc = doc; });
    doc++;
    pages.push(...got);
  }
  return pages;
}
