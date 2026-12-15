/* ============================================================
   知识库模块（RAG）
   流程：上传文件 → 解析纯文本 → 切成分块(chunk) → 关键词检索
   支持：txt / md / doc / docx / ppt / pptx / pdf
   数据持久化：kb_store.json（文件分块），原文件存 kb_uploads/
   ============================================================ */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const UPLOAD_DIR = path.join(__dirname, 'kb_uploads');
const STORE_FILE = path.join(__dirname, 'kb_store.json');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

/* ---------- 文本解析：按扩展名分发 ---------- */
async function extractText(filePath, ext) {
    switch (ext) {
        case '.txt':
        case '.md':
            return fs.readFileSync(filePath, 'utf8');
        case '.doc':
            return await extractDoc(filePath);
        case '.docx':
            return extractOfficeXml(filePath, 'word/document.xml', '<w:p');
        case '.pptx':
            return extractPptx(filePath);
        case '.ppt':
            return extractBinaryStrings(filePath);
        case '.pdf':
            return await extractPdf(filePath);
        default:
            throw new Error('暂不支持的文件类型：' + ext);
    }
}

/* 老版 .doc：用 word-extractor 提取正文 */
function extractDoc(filePath) {
    const WordExtractor = require('word-extractor');
    return new Promise(function (resolve, reject) {
        new WordExtractor().extract(filePath, function (err, doc) {
            if (err) return reject(new Error('doc解析失败：' + err.message));
            resolve(doc.getBody() || '');
        });
    });
}

/* .docx：解压 zip，取 word/document.xml，按段落还原换行后剥标签 */
function extractOfficeXml(filePath, entryName, paraTag) {
    const zip = new AdmZip(filePath);
    const entry = zip.getEntry(entryName);
    if (!entry) throw new Error('文件内缺少 ' + entryName);
    let xml = entry.getData().toString('utf8');
    xml = xml.replace(/<w:p[ >]/g, '\n<w:p ').replace(/<\/w:p>/g, '\n');
    xml = xml.replace(/<a:p>/g, '\n');
    return stripXml(xml);
}

/* .pptx：拼接每张幻灯片 ppt/slides/slideN.xml 的文本 */
function extractPptx(filePath) {
    const zip = new AdmZip(filePath);
    const slides = zip.getEntries()
        .filter(function (e) { return /^ppt\/slides\/slide\d+\.xml$/.test(e.entryName); })
        .sort(function (a, b) {
            return Number(a.entryName.match(/(\d+)/)[1]) - Number(b.entryName.match(/(\d+)/)[1]);
        });
    if (!slides.length) throw new Error('文件内没有幻灯片');
    return slides.map(function (e, i) {
        return '【第' + (i + 1) + '页】' + stripXml(e.getData().toString('utf8'));
    }).join('\n');
}

/* 老版二进制 .ppt：兜底方案，抓取其中可读字符串（效果有限，仅作演示） */
function extractBinaryStrings(filePath) {
    const buf = fs.readFileSync(filePath);
    const out = [];
    /* UTF-16LE 连续汉字/常见字符段 */
    let cur = '';
    for (let i = 0; i < buf.length - 1; i += 2) {
        const code = buf[i] | (buf[i + 1] << 8);
        if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x20 && code <= 0x7e) || code === 0x3001 || code === 0x3002 || code === 0xff0c || code === 0xff1a) {
            cur += String.fromCharCode(code);
        } else {
            if (cur.length >= 4) out.push(cur);
            cur = '';
        }
    }
    if (cur.length >= 4) out.push(cur);
    return out.join('\n');
}

/* PDF：pdf-parse 提取文本 */
async function extractPdf(filePath) {
    const pdfParse = require('pdf-parse');
    const data = await pdfParse(fs.readFileSync(filePath));
    return data.text || '';
}

/* 剥掉 XML 标签并还原常见实体 */
function stripXml(xml) {
    return xml
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/* ---------- 分块：约 300 字一块，块间重叠 50 字 ---------- */
function chunkText(text) {
    const SIZE = 300, OVERLAP = 50;
    const chunks = [];
    let i = 0, idx = 1;
    while (i < text.length) {
        const piece = text.slice(i, i + SIZE).trim();
        if (piece) chunks.push({ id: idx++, text: piece });
        if (i + SIZE >= text.length) break;
        i += SIZE - OVERLAP;
    }
    return chunks;
}

/* ---------- 知识库存储 ---------- */
let store = { nextId: 1, files: [] };   /* files: {id,name,ext,size,chunks:[{id,text}],time} */
if (fs.existsSync(STORE_FILE)) {
    try { store = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')); } catch (e) { store = { nextId: 1, files: [] }; }
}
function saveStore() {
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
}

/* 添加一个知识库文件（解析 + 分块 + 持久化） */
async function addFile(tmpPath, originalName) {
    const ext = path.extname(originalName).toLowerCase();
    const text = await extractText(tmpPath, ext);
    if (!text || text.trim().length < 5) throw new Error('未能从文件中解析出有效文字');
    const chunks = chunkText(text);
    if (!chunks.length) throw new Error('文件内容为空');
    const id = store.nextId++;
    const savedName = 'kb' + id + ext;
    fs.copyFileSync(tmpPath, path.join(UPLOAD_DIR, savedName));
    const file = {
        id, name: originalName, savedName, ext,
        size: text.length, chunkCount: chunks.length,
        chunks,
        time: new Date().toLocaleString('zh-CN', { hour12: false })
    };
    store.files.push(file);
    saveStore();
    return { id, name: originalName, chars: text.length, chunkCount: chunks.length };
}

function removeFile(id) {
    const i = store.files.findIndex(function (f) { return f.id === id; });
    if (i === -1) return false;
    try { fs.unlinkSync(path.join(UPLOAD_DIR, store.files[i].savedName)); } catch (e) {}
    store.files.splice(i, 1);
    saveStore();
    return true;
}

function listFiles() {
    return store.files.map(function (f) {
        return { id: f.id, name: f.name, ext: f.ext, chunkCount: f.chunkCount, time: f.time };
    });
}

/* ---------- 检索：query 与各分块按 2-gram 重合度打分，取前 N 块 ---------- */
function bigrams(s) {
    const clean = s.replace(/[\s，。！？、：；""''（）,.!?;:()\[\]{}#*]/g, '');
    const set = new Set();
    for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
    return set;
}
function retrieve(query, topN) {
    const qGrams = bigrams(query);
    const scored = [];
    store.files.forEach(function (f) {
        f.chunks.forEach(function (c) {
            let hit = 0;
            qGrams.forEach(function (g) {
                if (c.text.indexOf(g) > -1) hit++;
            });
            if (hit > 0) scored.push({ score: hit / qGrams.size, file: f.name, text: c.text });
        });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, topN || 4);
}

module.exports = { addFile, removeFile, listFiles, retrieve, UPLOAD_DIR };
