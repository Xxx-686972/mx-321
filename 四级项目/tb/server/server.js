/* ============================================================
   微博复刻项目后端（LLM应用设计）
   作用：
     1. 托管 tb 目录下的静态页面（首页/视频/发现/消息/我/客服/搜索）
     2. 屏蔽 API Key：前端只请求本服务，Key 只存在服务端 .env
     3. 解决跨域：统一设置 CORS 响应头
     4. /api/chat  AI 客服多轮对话（消息页）
     5. /api/search 热搜内容聚合搜索（发现页）
   启动：在 tb/server 目录执行  npm install && npm start
   ============================================================ */
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const kb = require('./kb.js');

/* ---------------- 读取 .env 配置（不依赖第三方 dotenv） ---------------- */
(function loadEnv() {
    const envFile = path.join(__dirname, '.env');
    if (!fs.existsSync(envFile)) return;
    for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
        const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
})();

const SF_KEY     = process.env.SILICONFLOW_API_KEY || '';
const SF_BASE    = process.env.SILICONFLOW_BASE_URL || 'https://api.siliconflow.cn/v1';
const SF_MODEL   = process.env.SILICONFLOW_MODEL || 'Qwen/Qwen2.5-7B-Instruct';
const SF_VISION  = process.env.SILICONFLOW_VISION_MODEL || 'Qwen/Qwen3-VL-8B-Instruct';
const SF_ASR     = process.env.SILICONFLOW_ASR_MODEL || 'Qwen/Qwen3-ASR-1.7B';
const QN_KEY     = process.env.QINIU_CUSTOMER_SERVICE_API_KEY || '';
const QN_BASE    = process.env.QINIU_CUSTOMER_SERVICE_BASE_URL || 'https://api.qnaigc.com/v1';
const QN_MODEL   = process.env.QINIU_CUSTOMER_SERVICE_MODEL || 'qiniu/conatus-free';
const QN_ASR     = process.env.QINIU_ASR_MODEL || 'qwen-audio-3.0-asr-flash';
const AI_PROVIDER = (process.env.AI_PROVIDER || 'siliconflow').toLowerCase();
const PORT      = process.env.PORT || 321;    /* 按学号后三位：0321 */

const app = express();
app.use(express.json({ limit: '10mb' }));   /* 图片 base64 较大，默认100KB会 413 */
/* ---------------- 跨域设置（报告要求：注意设置跨域） ---------------- */
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});
/* ---------------- 托管前端静态页面 ---------------- */
app.use(express.static(path.join(__dirname, '..')));

/* 通用 Chat Completions 调用（OpenAI 兼容格式，硅基流动/七牛均可） */
async function callLLM(baseUrl, apiKey, model, messages) {
    const resp = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKey
        },
        body: JSON.stringify({ model, messages, stream: false })
    });
    if (!resp.ok) {
        const text = await resp.text();
        throw new Error('LLM接口错误 ' + resp.status + ': ' + text.slice(0, 300));
    }
    const data = await resp.json();
    return data.choices[0].message.content;
}

/* 客服对话按 AI_PROVIDER 选择服务商 */
function chatProvider() {
    if (AI_PROVIDER === 'qiniu') {
        if (!QN_KEY) throw new Error('未配置七牛 Key：QINIU_CUSTOMER_SERVICE_API_KEY');
        return { base: QN_BASE, key: QN_KEY, model: QN_MODEL, name: '七牛(' + QN_MODEL + ')' };
    }
    if (!SF_KEY) throw new Error('未配置 API Key：SILICONFLOW_API_KEY');
    return { base: SF_BASE, key: SF_KEY, model: SF_MODEL, name: '硅基流动(' + SF_MODEL + ')' };
}

/* ---------------- 接口1：AI 客服多轮对话 ----------------
   请求：{ messages: [{role:'user'|'assistant', content:'...'}, ...] }
   返回：{ reply: '...' }                                        */
/* ---------------- 接口1：AI 客服多轮对话（RAG 增强） ----------------
   请求：{ messages: [...], useKB: true|false }
   返回：{ reply, sources: ['知识库文件名', ...] }                   */
app.post('/api/chat', async (req, res) => {
    try {
        const p = chatProvider();
        const history = Array.isArray(req.body.messages) ? req.body.messages : [];
        const useKB = req.body.useKB !== false;
        if (!history.length) return res.status(400).json({ error: '消息不能为空' });

        /* RAG：按最后一条用户提问在知识库里检索相关片段 */
        const lastUser = [...history].reverse().find(function (m) { return m.role === 'user'; });
        let kbBlock = '', sources = [];
        if (useKB && lastUser) {
            const hits = kb.retrieve(lastUser.content, 4);
            if (hits.length) {
                kbBlock = '以下是知识库中与问题相关的参考资料，请优先依据它回答；' +
                    '若资料不足以回答，再结合常识，并明确说明“知识库中未提到”：\n\n' +
                    hits.map(function (h, i) {
                        return '【资料' + (i + 1) + '·来自《' + h.file + '】】\n' + h.text;
                    }).join('\n\n');
                sources = [...new Set(hits.map(function (h) { return h.file; }))];
                console.log('【客服·RAG】召回 ' + hits.length + ' 个知识库片段：', sources);
            }
        }
        /* 系统提示词 + 可选知识库资料 + 最近 12 条历史（压缩上下文） */
        const messages = [
            { role: 'system', content: '你是微博官方客服小助手"围围"，语气亲切专业，用简短中文回答用户关于微博使用的问题（如账号、会员、热搜、评论、私信等），单次回复不超过120字。' }
        ];
        if (kbBlock) messages.push({ role: 'system', content: kbBlock });
        messages.push(...history.slice(-12));

        console.log('【客服】服务商：', p.name);
        console.log('【客服】发送给LLM的数据：', JSON.stringify(messages, null, 2));
        const reply = await callLLM(p.base, p.key, p.model, messages);
        console.log('【客服】接收自LLM的数据：', reply);
        res.json({ reply, sources, provider: AI_PROVIDER });
    } catch (err) {
        console.error('【客服】出错：', err.message);
        res.status(502).json({ error: '客服暂时开小差了，请稍后再试' });
    }
});

/* ---------------- 接口2：热搜内容聚合搜索 ----------------
   请求：{ query: '关键词' }
   返回：{ data: { summary, hotPoints:[{title,brief}], relatedTopics:[] } }
   （对应报告"Harness Engineering"方向：自然语言→结构化 JSON）   */
app.post('/api/search', async (req, res) => {
    try {
        if (!SF_KEY) return res.status(500).json({ error: '未配置 API Key：请在 server/.env 里填写 SILICONFLOW_API_KEY' });
        const query = String(req.body.query || '').trim();
        if (!query) return res.status(400).json({ error: '搜索词不能为空' });
        const messages = [
            { role: 'system', content:
                '你是微博热搜内容聚合助手。用户给出一个热搜关键词，请只返回一个 JSON 对象（不要 markdown 代码块、不要多余文字），结构为：' +
                '{"summary":"100字以内的事件梗概","hotPoints":[{"title":"要点标题","brief":"一句话说明"}],"relatedTopics":["相关话题1","相关话题2","相关话题3"]}。' +
                'hotPoints 给 3 条；内容不确定时基于常识合理概述，不要编造具体细节。' },
            { role: 'user', content: '热搜关键词：' + query }
        ];
        console.log('【搜索】服务商：硅基流动(' + SF_MODEL + ')');
        console.log('【搜索】发送给LLM的提示词：', JSON.stringify(messages, null, 2));
        let reply = await callLLM(SF_BASE, SF_KEY, SF_MODEL, messages);
        console.log('【搜索】LLM返回信息：', reply);
        /* 容错：剥掉可能的 ```json 代码块围栏后再解析；解析失败就把原文当摘要展示 */
        reply = reply.replace(/```(json)?/gi, '').trim();
        const start = reply.indexOf('{'), end = reply.lastIndexOf('}');
        try {
            if (start === -1 || end === -1) throw new Error('not json');
            res.json({ data: JSON.parse(reply.slice(start, end + 1)) });
        } catch (e) {
            console.error('【搜索】JSON解析失败，降级为纯文本摘要：', e.message);
            res.json({ data: { summary: reply.slice(0, 300), hotPoints: [], relatedTopics: [] } });
        }
    } catch (err) {
        console.error('【搜索】出错：', err.message);
        res.status(502).json({ error: '内容聚合失败，请稍后再试' });
    }
});

/* ---------------- 接口3：知识库管理（RAG） ---------------- */
const upload = multer({ dest: kb.UPLOAD_DIR });   /* 上传暂存目录 */

/* 上传知识库文件（支持 txt/md/doc/docx/ppt/pptx/pdf，可多选） */
app.post('/api/kb/upload', upload.array('files', 10), async (req, res) => {
    const results = [], errors = [];
    for (const f of req.files || []) {
        try {
            results.push(await kb.addFile(f.path, Buffer.from(f.originalname, 'latin1').toString('utf8')));
        } catch (err) {
            errors.push(f.originalname + '：' + err.message);
        } finally {
            try { fs.unlinkSync(f.path); } catch (e) {}   /* 删除暂存文件 */
        }
    }
    console.log('【知识库】上传完成：成功', results.length, '个；失败', errors.length, '个', errors.length ? errors : '');
    if (!results.length) return res.status(400).json({ error: errors.join('；') || '没有收到文件' });
    res.json({ ok: true, added: results, errors });
});

/* 知识库文件列表 */
app.get('/api/kb/list', (req, res) => {
    res.json({ files: kb.listFiles() });
});

/* 删除知识库文件 */
app.post('/api/kb/delete', (req, res) => {
    const ok = kb.removeFile(Number(req.body.id));
    console.log('【知识库】删除文件 id=', req.body.id, ok ? '成功' : '失败（不存在）');
    ok ? res.json({ ok: true }) : res.status(404).json({ error: '文件不存在' });
});

/* ---------------- 接口4：图像识别（视觉大模型） ----------------
   请求：{ image: "data:image/jpeg;base64,..." }
   返回：{ text: "图片描述" }                                       */
app.post('/api/vision', async (req, res) => {
    try {
        if (!SF_KEY) return res.status(500).json({ error: '未配置 API Key' });
        const image = String(req.body.image || '');
        if (image.indexOf('data:image') !== 0) return res.status(400).json({ error: '请上传图片文件' });
        if (image.length > 6 * 1024 * 1024) return res.status(400).json({ error: '图片过大，请小于4MB' });
        /* OpenAI 兼容的多模态消息格式：文本 + image_url（支持 base64 dataURL） */
        const messages = [{
            role: 'user',
            content: [
                { type: 'text', text: '你是微博客服小助手。请用中文简要描述这张图片的内容，如果是截图请说明页面里有什么，60字以内。' },
                { type: 'image_url', image_url: { url: image } }
            ]
        }];
        console.log('【视觉】模型：', SF_VISION, '| 图片大小：', Math.round(image.length / 1024), 'KB(base64)');
        console.log('【视觉】发送给LLM的数据：', JSON.stringify(messages).slice(0, 200) + '...');
        const text = await callLLM(SF_BASE, SF_KEY, SF_VISION, messages);
        console.log('【视觉】接收自LLM的数据：', text);
        res.json({ text });
    } catch (err) {
        console.error('【视觉】出错：', err.message);
        res.status(502).json({ error: '图片识别失败，请稍后再试' });
    }
});

/* ---------------- 接口5：语音识别（主通道七牛，失败自动降级硅基流动） ----------------
   请求：multipart/form-data 字段 audio（wav/mp3/m4a等）
   返回：{ text: "转写文字", provider: "通道描述" }                  */
app.post('/api/asr', upload.single('audio'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: '没有收到音频文件' });
        const audioBuf = fs.readFileSync(req.file.path);
        fs.unlinkSync(req.file.path);   /* 删除暂存音频 */
        /* 主通道：七牛 qwen-audio-3.0-asr-flash；降级通道：硅基流动 Qwen3-ASR-1.7B */
        const targets = [
            { name: '七牛(' + QN_ASR + ')', base: QN_BASE, key: QN_KEY, model: QN_ASR },
            { name: '硅基流动(' + SF_ASR + ')', base: SF_BASE, key: SF_KEY, model: SF_ASR }
        ];
        let lastErr = '';
        for (const t of targets) {
            if (!t.key) { lastErr = t.name + ' 未配置Key'; continue; }
            try {
                const form = new FormData();
                form.append('file', new Blob([audioBuf]), req.file.originalname || 'audio.wav');
                form.append('model', t.model);
                console.log('【语音】发送给LLM的数据：POST ' + t.base + '/audio/transcriptions | model=' + t.model);
                const resp = await fetch(t.base + '/audio/transcriptions', {
                    method: 'POST',
                    headers: { 'Authorization': 'Bearer ' + t.key },
                    body: form
                });
                if (!resp.ok) {
                    lastErr = t.name + ' HTTP' + resp.status;
                    console.error('【语音】通道失败：', lastErr, '，尝试下一通道');
                    continue;
                }
                const data = await resp.json();
                console.log('【语音】接收自LLM的数据（' + t.name + '）：', JSON.stringify(data));
                return res.json({ text: data.text || '', provider: t.name });
            } catch (e) {
                lastErr = t.name + ' ' + e.message;
                console.error('【语音】通道失败：', lastErr);
            }
        }
        res.status(502).json({ error: '语音识别失败：' + lastErr });
    } catch (err) {
        console.error('【语音】出错：', err.message);
        res.status(502).json({ error: '语音识别失败，请稍后再试' });
    }
});

app.listen(PORT, () => {
    console.log('微博复刻项目服务已启动： http://localhost:' + PORT);
    console.log('客服服务商：', AI_PROVIDER, '| 搜索服务商：硅基流动(' + SF_MODEL + ')');
    console.log('Key 状态：硅基流动', SF_KEY ? '已配置' : '未配置', '| 七牛', QN_KEY ? '已配置' : '未配置');
});
