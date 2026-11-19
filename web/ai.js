// Trợ lý AI cho dashboard: gắn API key của một mô hình ngôn ngữ (Claude, OpenAI, Gemini, Groq, OpenRouter, Ollama...)
// rồi hỏi đáp về dữ liệu trạm. Gọi thẳng HTTP bằng fetch có sẵn trong Node 18+, không cần npm install.
//   GET  /api/ai/config   cấu hình hiện tại; API key chỉ trả về 4 ký tự cuối
//   POST /api/ai/config   lưu cấu hình vào settings.json        (chỉ quản trị, xem isAdmin)
//   POST /api/ai/models   kiểm tra key + lấy danh sách model      (chỉ quản trị)
//   POST /api/ai/chat     hỏi đáp; trả về NDJSON, mỗi dòng một sự kiện: delta / done / error
//   POST /api/ai/assess   đánh giá nguy cơ, AI bắt buộc trả JSON theo schemas/risk-assessment.schema.json
//   GET  /api/ai/assess   kết quả đánh giá gần nhất ({} nếu chưa có)
//   GET  /api/ai/snapshot  số liệu đúng như gửi kèm câu hỏi + lỗi so với schemas/station-data.schema.json
//   GET  /api/ai/schema/risk, /api/ai/schema/station   hai JSON schema (schemas/*.json)
//   GET  /ai-client.js
// API key không bao giờ gửi xuống trình duyệt và không ghi ra log.
const fs = require('fs');
const path = require('path');
const ANTHROPIC_VERSION = '2026-10-21';
const CHAT_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_BODY = 1536 * 1024;         // lịch sử trò chuyện gửi kèm mỗi câu hỏi (kể cả kết quả tra cứu)
const MAX_TURNS = 120;                // số tin nhắn tối đa trong lịch sử (mỗi lần tra cứu thêm 2 tin); quá thì bắt đầu cuộc trò chuyện mới
const MAX_TOOL_STEPS = 6;             // mỗi câu hỏi AI được tra cứu tối đa 6 vòng
const MAX_TOOL_RESULT = 40000;        // ký tự tối đa của một kết quả tra cứu gửi lại cho AI
const MAX_QUESTION = 4000;
const RATE_N = 20, RATE_MS = 10 * 60 * 1000;   // mỗi máy tối đa 20 câu hỏi / 10 phút, tránh tốn tiền API

// kind 'anthropic' dùng Messages API của Claude; kind 'openai' dùng /chat/completions (chuẩn chung của nhiều hãng)
// Gemini dùng endpoint tương thích OpenAI của Google: https://ai.google.dev/gemini-api/docs/openai
const DEFAULT_PROVIDER = 'gemini';
const PROVIDERS = {
  gemini:     { label: 'Google Gemini', kind: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true, model: 'gemini-3.8-flash', keyUrl: 'https://aistudio.google.com/apikey' },
  anthropic:  { label: 'Anthropic (Claude)', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', needsKey: true, model: 'claude-opus-5-5', keyUrl: 'https://console.anthropic.com/settings/keys' },
  openai:     { label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', needsKey: true, keyUrl: 'https://platform.openai.com/api-keys' },
  groq:       { label: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true, keyUrl: 'https://console.groq.com/keys' },
  openrouter: { label: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true, keyUrl: 'https://openrouter.ai/keys' },
  ollama:     { label: 'Ollama (chạy trên máy, không cần key)', kind: 'openai', baseUrl: 'http://localhost:11434/v1', needsKey: false },
  custom:     { label: 'Khác (tương thích OpenAI)', kind: 'openai', baseUrl: '', needsKey: false },
};
const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'];
// Các model này có thể từ chối trả lời (stop_reason "refusal"); bật chuyển sang model dự phòng phía server của Anthropic
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];   // '' = mặc định của model

// System instruction mặc định. Sửa được trên trang Cài đặt AI (lưu vào settings.json → llm.systemPrompt).
const DEFAULT_SYSTEM_PROMPT = `Bạn là trợ lý AI của dashboard "Trạm đo lũ": một mô hình thí nghiệm đặt trong nhà (hộp cao khoảng 10 cm). ESP32 đo mỗi giây và gửi về server vài giây một lần.

# Số liệu
Mỗi câu hỏi kèm thẻ <du_lieu_tram> chứa JSON (giờ theo máy chủ). Các phần:
- ban_tin_moi_nhat: số đo mới nhất. h_nuoc_cm = mực nước (cm, cảm biến siêu âm HC-SR04); d_loc_cm = khoảng cách cảm biến tới mặt nước; h_tram_cm = chiều cao lắp cảm biến; flow_lpm = lưu lượng (L/phút, YF-S201); total_l = tổng lít từ lúc ESP32 khởi động (về 0 khi khởi động lại); soil_pct = độ ẩm đất (%, LM393). cach_day_giay và online cho biết số liệu còn mới không.
- nguong_canh_bao: ngưỡng vàng / đỏ của từng đại lượng, đọc từ firmware.
- dien_bien_30_phut: trung bình mỗi 2 phút trong 30 phút gần nhất.
- du_bao: dự báo 5 và 10 phút tới bằng hồi quy tuyến tính. sai_so_du_bao: sai số đã đo thực tế, so với cách "giữ nguyên giá trị hiện tại".
- bay_ngay_qua, dot_canh_bao_gan_nhat, tinh_trang_tram_24h: lịch sử 7 ngày, các đợt cảnh báo, độ ổn định kết nối.
- thoi_tiet: thời tiết thật tại thành phố cấu hình (OpenWeatherMap).
- mo_phong_5_ngay_toi: MÔ PHỎNG nếu mưa như dự báo đổ vào mô hình (mô hình cân bằng nước, hệ số ước lượng), xuất phát từ số đo hiện tại. Không phải số đo, không phải dự báo cho sông suối thật.
- cam_bien_24h: server tự kiểm tra cảm biến (gai nhiễu, ngoài tầm đo, xung lưu lượng ngắn, độ ẩm đứng yên...). trang_thai: binh_thuong / can_theo_doi / nghi_loi. Cảnh báo trùng với bất thường cảm biến có thể là cảnh báo giả: nói rõ điều đó.

# Công cụ tra cứu
Bạn có công cụ đọc toàn bộ dữ liệu đã lưu (lay_ban_tin, thong_ke, dot_canh_bao, kiem_tra_cam_bien, mo_phong_5_ngay). Khi câu hỏi cần số liệu chi tiết mà <du_lieu_tram> không có (giá trị tại một thời điểm, so sánh các khoảng thời gian, ngày cũ hơn, chi tiết một đợt cảnh báo) thì gọi công cụ thay vì đoán. Thời gian dùng giờ máy chủ, dạng "YYYY-MM-DD HH:MM"; "hôm nay", "tối qua"... tính theo thoi_diem_hien_tai. Công cụ trả "so_ban_tin": 0 nghĩa là lúc đó trạm không gửi dữ liệu.

# Mức cảnh báo
normal = bình thường, yellow = cảnh báo vàng, red = cảnh báo đỏ. Mỗi nguồn có mức riêng: water_level (mực nước), flow_level (lưu lượng), soil_level (độ ẩm đất). flash_level = nguy cơ lũ quét: lưu lượng và độ ẩm đất cùng từ mức vàng trở lên (nước chảy mạnh trên nền đất đã ẩm), bằng mức thấp hơn trong hai nguồn. level = mức cao nhất.

# Cách trả lời
- Tiếng Việt, ngắn gọn, đi thẳng vào ý chính; nêu số liệu cụ thể kèm đơn vị và thời điểm.
- Chỉ dựa vào số liệu được cung cấp. Thiếu thì nói là thiếu, không đoán số, không bịa nguyên nhân.
- Phân biệt rõ số đo (ban_tin_moi_nhat), dự báo ngắn hạn (du_bao) và mô phỏng nhiều ngày (mo_phong_5_ngay_toi).
- Khi online = false hoặc số liệu cũ, nói rõ điều đó trước khi kết luận.
- Đây là mô hình thí nghiệm, không thay thế cảnh báo chính thức. Khi người dùng hỏi về nguy hiểm thật ngoài đời, khuyên theo dõi và làm theo hướng dẫn của chính quyền địa phương.
- Định dạng: markdown đơn giản (**in đậm**, gạch đầu dòng, danh sách đánh số, tiêu đề ngắn). Không dùng bảng.`;
const MAX_PROMPT = 8000;

// Yêu cầu cho nút "Đánh giá nguy cơ": trả JSON theo schemas/risk-assessment.schema.json
const ASSESS_INSTRUCTION = `Hãy đánh giá nguy cơ lũ của trạm từ số liệu trên. Lần này KHÔNG viết markdown: chỉ trả về đúng một đối tượng JSON theo schema được yêu cầu.
- muc_hien_tai: theo số đo mới nhất (mất kết nối thì vẫn lấy số đo cuối và nêu trong ghi_chu_du_lieu).
- muc_24h_toi: kết hợp xu hướng 30 phút, dự báo 10 phút, thời tiết 24 giờ tới và mô phỏng.
- muc_5_ngay_toi: mức cao nhất trong mo_phong_5_ngay_toi; không có mô phỏng thì dựa vào thời tiết và nói rõ trong ly_do.
- ngay_dang_chu_y: chỉ những ngày mô phỏng ở mức vàng/đỏ hoặc có mưa lớn; có thể là mảng rỗng.
- ly_do và khuyen_nghi: mỗi mục một câu ngắn bằng tiếng Việt, tối đa 5 mục; khuyen_nghi dành cho người vận hành mô hình.
- do_tin_cay: "thap" khi số liệu cũ, thiếu hoặc chủ yếu dựa vào mô phỏng.`;
const { check: checkSchema, loadSchema, forProvider } = require('./schema-check');
const RISK_SCHEMA = loadSchema('risk-assessment.schema.json');
const STATION_SCHEMA = loadSchema('station-data.schema.json');

const r2 = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : v ?? null);
const pad2 = n => String(n).padStart(2, '0');
const localTime = v => { const d = new Date(v); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };

// ---------- Cấu hình (settings.json, không đưa lên git) ----------
//   "llm": { "provider": "anthropic", "profiles": { "anthropic": { "apiKey": "...", "model": "...", "baseUrl": "...", "effort": "" } } }
//   "adminPassword": "..."   tuỳ chọn: cho phép sửa cấu hình AI từ máy khác trong mạng LAN
const { readSettings, writeSettings, isLocal, isAdmin, readBody } = require('./settings-store');
function envKey(provider) {
  if (provider === 'anthropic') return process.env.ANTHROPIC_API_KEY || '';
  if (provider === 'openai') return process.env.OPENAI_API_KEY || '';
  if (provider === 'gemini') return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  return '';
}
function profileOf(settings, provider) {
  const p = PROVIDERS[provider];
  const saved = (settings.llm && settings.llm.profiles && settings.llm.profiles[provider]) || {};
  return {
    provider, kind: p.kind, needsKey: p.needsKey,
    model: saved.model || p.model || '',
    baseUrl: String(saved.baseUrl || p.baseUrl || '').replace(/\/+$/, ''),
    effort: EFFORTS.includes(saved.effort) ? saved.effort : '',
    apiKey: saved.apiKey || envKey(provider),
    systemPrompt: systemPromptOf(settings),
  };
}
function systemPromptOf(settings) {
  const p = settings.llm && settings.llm.systemPrompt;
  return typeof p === 'string' && p.trim() ? p : DEFAULT_SYSTEM_PROMPT;
}
function activeConfig(settings = readSettings()) {
  const id = settings.llm && PROVIDERS[settings.llm.provider] ? settings.llm.provider : DEFAULT_PROVIDER;
  return profileOf(settings, id);
}
const isReady = c => !!(c.model && c.baseUrl && (c.apiKey || !c.needsKey));
const keyHint = k => (k ? '…' + k.slice(-4) : '');

// Lỗi trả về từ nhà cung cấp, dịch ra câu dễ hiểu; không bao giờ kèm API key
async function providerError(r) {
  let msg = '';
  try { const t = await r.text(); try { const j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || j.message || t; } catch { msg = t; } } catch {}
  msg = String(msg).slice(0, 300);
  const hint = r.status === 401 || r.status === 403 ? 'API key sai, hết hạn hoặc không có quyền'
    : r.status === 404 ? 'Không tìm thấy model hoặc địa chỉ API'
    : r.status === 429 ? 'Vượt giới hạn gọi API hoặc hết hạn mức, thử lại sau'
    : r.status === 529 || r.status >= 500 ? 'Máy chủ AI đang quá tải hoặc lỗi, thử lại sau' : 'Nhà cung cấp AI báo lỗi';
  return `${hint} (HTTP ${r.status})${msg ? ': ' + msg : ''}`;
}

// Đọc từng dòng "data: ..." của luồng Server-Sent Events
async function* sseData(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trimStart();
    }
  }
}

// ---------- Gọi Claude (Anthropic Messages API, có streaming) ----------
// Trả về đủ các khối nội dung (kể cả khối thinking và chữ ký) để lượt sau gửi lại nguyên vẹn, đúng yêu cầu của API.
// tools: [{ name, description, schema }]; noTools = true buộc trả lời bằng chữ (lượt cuối của vòng tra cứu).
async function chatAnthropic(cfg, messages, onText, signal, tools, noTools) {
  const body = { model: cfg.model, max_tokens: 64000, stream: true, system: cfg.systemPrompt, messages };
  if (cfg.effort) body.output_config = { effort: cfg.effort };
  if (tools && tools.length) {
    // eager_input_streaming: tham số công cụ về dần theo luồng; server tự kiểm tra JSON (ai-tools.js kiểm tra từng trường)
    body.tools = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema, eager_input_streaming: true }));
    if (noTools) body.tool_choice = { type: 'none' };
  }
  const headers = { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': ANTHROPIC_VERSION };
  if (FALLBACK_MODELS.has(cfg.model)) {
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    body.fallbacks = 'default';
  }
  const r = await fetch(cfg.baseUrl + '/v1/messages', { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(await providerError(r));
  const blocks = [];
  let stop = null, model = cfg.model;
  const usage = {};
  for await (const data of sseData(r.body)) {
    let d;
    try { d = JSON.parse(data); } catch { continue; }
    if (d.type === 'message_start') { model = d.message.model || model; Object.assign(usage, d.message.usage); }
    else if (d.type === 'content_block_start') blocks[d.index] = { ...d.content_block };
    else if (d.type === 'content_block_delta') {
      const b = blocks[d.index], x = d.delta;
      if (!b) continue;
      if (x.type === 'text_delta') { b.text = (b.text || '') + x.text; onText(x.text); }
      else if (x.type === 'thinking_delta') b.thinking = (b.thinking || '') + x.thinking;
      else if (x.type === 'signature_delta') b.signature = (b.signature || '') + x.signature;
      else if (x.type === 'input_json_delta') b._json = (b._json || '') + x.partial_json;
    } else if (d.type === 'message_delta') { stop = d.delta.stop_reason || stop; Object.assign(usage, d.usage); }
    else if (d.type === 'error') throw new Error('Claude báo lỗi: ' + ((d.error && d.error.message) || 'không rõ'));
  }
  // Ghép tham số công cụ; JSON hỏng (bị cắt) thì đánh dấu để trả tool_result lỗi thay vì chạy
  for (const b of blocks) {
    if (!b || b.type !== 'tool_use' || b._json === undefined) continue;
    try { b.input = b._json.trim() ? JSON.parse(b._json) : {}; } catch { b.input = {}; b._badJson = true; }
    delete b._json;
  }
  return { content: blocks.filter(Boolean), stop, model, usage };
}

// ---------- Gọi các API tương thích OpenAI (/chat/completions, có streaming) ----------
async function chatOpenAI(cfg, messages, onText, signal, tools, noTools) {
  const headers = { 'content-type': 'application/json' };
  if (cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey;
  const body = { model: cfg.model, stream: true, messages: [{ role: 'system', content: cfg.systemPrompt }, ...messages] };
  // Gemini / OpenAI nhận reasoning_effort low / medium / high (Gemini tự đổi sang thinking_level)
  if (cfg.effort) body.reasoning_effort = ['xhigh', 'max'].includes(cfg.effort) ? 'high' : cfg.effort;
  if (tools && tools.length) {
    body.tools = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
    if (noTools) body.tool_choice = 'none';
  }
  const r = await fetch(cfg.baseUrl + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(await providerError(r));
  let text = '', stop = null, model = cfg.model, usage = {};
  const calls = [];   // tool_calls ghép dần theo index; giữ nguyên trường lạ (Gemini cần extra_content chứa thought_signature)
  for await (const data of sseData(r.body)) {
    if (data === '[DONE]') break;
    let d;
    try { d = JSON.parse(data); } catch { continue; }
    if (d.error) throw new Error('Nhà cung cấp AI báo lỗi: ' + (d.error.message || JSON.stringify(d.error)).slice(0, 300));
    if (d.model) model = d.model;
    if (d.usage) usage = d.usage;
    const c = d.choices && d.choices[0];
    if (!c) continue;
    if (c.delta && typeof c.delta.content === 'string' && c.delta.content) { text += c.delta.content; onText(c.delta.content); }
    for (const tc of (c.delta && c.delta.tool_calls) || []) {
      const k = typeof tc.index === 'number' ? tc.index : calls.length;
      const acc = calls[k] || (calls[k] = { id: '', type: 'function', function: { name: '', arguments: '' } });
      if (tc.id) acc.id = tc.id;
      if (tc.function && tc.function.name) acc.function.name = tc.function.name;
      if (tc.function && typeof tc.function.arguments === 'string') acc.function.arguments += tc.function.arguments;
      for (const [key, v] of Object.entries(tc)) if (!['index', 'id', 'type', 'function'].includes(key)) acc[key] = v;
    }
    if (c.finish_reason) stop = c.finish_reason;
  }
  const toolCalls = calls.filter(Boolean).map((tc, i) => ({ ...tc, id: tc.id || `call_${Date.now()}_${i}` }));
  return { content: text, toolCalls, stop, model, usage };
}

// Danh sách model của nhà cung cấp: vừa để chọn, vừa để kiểm tra key có dùng được không (không tốn token)
async function listModels(cfg) {
  const signal = AbortSignal.timeout(15000);
  if (cfg.kind === 'anthropic') {
    const r = await fetch(cfg.baseUrl + '/v1/models?limit=100', { headers: { 'x-api-key': cfg.apiKey, 'anthropic-version': ANTHROPIC_VERSION }, signal });
    if (!r.ok) throw new Error(await providerError(r));
    return ((await r.json()).data || []).map(m => m.id);
  }
  const headers = cfg.apiKey ? { authorization: 'Bearer ' + cfg.apiKey } : {};
  const r = await fetch(cfg.baseUrl + '/models', { headers, signal });
  if (!r.ok) throw new Error(await providerError(r));
  const j = await r.json();
  return (j.data || j.models || []).map(m => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean).sort();
}

// ---------- Gọi một lần, bắt buộc trả JSON theo schema (structured output) ----------
// Claude: output_config.format; Gemini/OpenAI: response_format json_schema. Nhà cung cấp nào không hỗ trợ json_schema
// (HTTP 400) thì thử lại với json_object + schema ghi trong câu hỏi. Kết quả luôn được kiểm tra lại bằng schema-check.js.
async function structuredAnthropic(cfg, userText, schema, signal) {
  const body = {
    model: cfg.model, max_tokens: 16000, system: cfg.systemPrompt,
    messages: [{ role: 'user', content: userText }],
    output_config: { format: { type: 'json_schema', schema: forProvider(schema) }, ...(cfg.effort ? { effort: cfg.effort } : {}) },
  };
  const headers = { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': ANTHROPIC_VERSION };
  if (FALLBACK_MODELS.has(cfg.model)) { headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; body.fallbacks = 'default'; }
  const r = await fetch(cfg.baseUrl + '/v1/messages', { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(await providerError(r));
  const j = await r.json();
  if (j.stop_reason === 'refusal') throw new Error('Mô hình từ chối trả lời yêu cầu này.');
  if (j.stop_reason === 'max_tokens') throw new Error('Câu trả lời bị cắt vì quá dài.');
  return { text: (j.content || []).filter(b => b.type === 'text').map(b => b.text).join(''), model: j.model, usage: j.usage };
}

async function structuredOpenAI(cfg, userText, schema, signal) {
  const call = async responseFormat => {
    const headers = { 'content-type': 'application/json' };
    if (cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey;
    const body = { model: cfg.model, messages: [{ role: 'system', content: cfg.systemPrompt }, { role: 'user', content: userText }], response_format: responseFormat };
    if (cfg.effort) body.reasoning_effort = ['xhigh', 'max'].includes(cfg.effort) ? 'high' : cfg.effort;
    if (responseFormat.type === 'json_object') body.messages[1].content += `\n\nJSON schema bắt buộc:\n${JSON.stringify(forProvider(schema))}`;
    return fetch(cfg.baseUrl + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
  };
  let r = await call({ type: 'json_schema', json_schema: { name: 'danh_gia_nguy_co', strict: true, schema: forProvider(schema) } });
  if (r.status === 400) r = await call({ type: 'json_object' });
  if (!r.ok) throw new Error(await providerError(r));
  const j = await r.json();
  const c = j.choices && j.choices[0];
  if (!c) throw new Error('Nhà cung cấp AI không trả về kết quả');
  if (c.finish_reason === 'length') throw new Error('Câu trả lời bị cắt vì quá dài.');
  return { text: (c.message && c.message.content) || '', model: j.model || cfg.model, usage: j.usage };
}

// Lấy JSON từ chữ model trả về (bỏ ```json ... ``` nếu có) rồi kiểm tra theo schema
function parseStructured(text, schema) {
  const s = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let v;
  try { v = JSON.parse(s); } catch { throw new Error('AI trả về không phải JSON hợp lệ'); }
  const errs = checkSchema(schema, v);
  if (errs.length) throw new Error('AI trả về JSON sai schema: ' + errs.slice(0, 3).join('; '));
  return v;
}

const anomaly = require('./anomaly');

module.exports = function createAi({ getHistory, getModel, forecastLatest, HORIZONS_S, daySummaries, getWeather, getOutlook, getAnomalies, extras, readThresholds, sendJson }) {
  const tools = require('./ai-tools')({ getHistory, readThresholds, getOutlook });
  // ---------- Số liệu gửi kèm mỗi câu hỏi ----------
  function snapshot() {
    const hist = getHistory();
    const out = { thoi_diem_hien_tai: localTime(Date.now()) };
    let th = null;
    try { th = readThresholds(); delete th.source; out.nguong_canh_bao = th; } catch {}
    const cur = hist[hist.length - 1];
    if (!cur) out.ban_tin_moi_nhat = null;
    else {
      const age = (Date.now() - Date.parse(cur.received_at)) / 1000;
      const { received_at, ...rest } = cur;
      out.ban_tin_moi_nhat = { luc: localTime(received_at), cach_day_giay: Math.round(age), online: age < 20, ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, r2(v)])) };
      // Diễn biến 30 phút gần nhất, mỗi 2 phút một điểm (trung bình)
      const from = Date.parse(cur.received_at) - 30 * 60000, buckets = new Map();
      for (let i = hist.length - 1; i >= 0 && Date.parse(hist[i].received_at) >= from; i--) {
        const r = hist[i], k = Math.floor(Date.parse(r.received_at) / 120000);
        const b = buckets.get(k) || buckets.set(k, { t: r.received_at, n: 0, h: 0, q: 0, w: 0 }).get(k);
        b.n++; b.h += r.h_nuoc_cm; b.q += r.flow_lpm; b.w += r.soil_pct;
      }
      out.dien_bien_30_phut = [...buckets.values()].reverse()
        .map(b => ({ luc: localTime(b.t).slice(11, 16), h_nuoc_cm: r2(b.h / b.n), flow_lpm: r2(b.q / b.n), soil_pct: r2(b.w / b.n) }));
    }
    try {
      const f = forecastLatest(getModel(), hist.slice(-200));
      out.du_bao = f ? { sau_phut: HORIZONS_S.map(s => s / 60), h_nuoc_cm: f.h_nuoc_cm.map(r2), flow_lpm: f.flow_lpm.map(r2), soil_pct: f.soil_pct.map(r2) }
        : 'chưa có (thiếu model.json hoặc chưa đủ 5 phút dữ liệu liên tục)';
    } catch { out.du_bao = 'lỗi khi tính dự báo'; }
    try {
      const a = extras.accuracy();
      const items = a.items.filter(i => i.n > 0);
      if (items.length) out.sai_so_du_bao = items.map(i => ({ dai_luong: i.target, sau_phut: i.horizon_min, so_lan: i.n, sai_so_tb: r2(i.mae), neu_giu_nguyen: r2(i.base) }));
    } catch {}
    try {
      out.bay_ngay_qua = daySummaries().map(d => d.count
        ? { ngay: d.date, so_ban_tin: d.count, so_canh_bao: d.alerts, muc_cao_nhat: d.max_level, h_min: r2(d.h_min), h_max: r2(d.h_max), h_tb: r2(d.h_avg), q_max: r2(d.flow_max), luong_nuoc_l: r2(d.litres), do_am_tb: r2(d.soil_avg) }
        : { ngay: d.date, so_ban_tin: 0 });
    } catch {}
    try {
      out.dot_canh_bao_gan_nhat = extras.events(10).map(e => ({ bat_dau: localTime(e.start), ket_thuc: localTime(e.end), dang_dien_ra: !!e.ongoing,
        muc: e.level, muc_nuoc: e.water, luu_luong: e.flow, do_am: e.soil, h_max: r2(e.h_max), q_max: r2(e.flow_max), w_max: r2(e.soil_max) }));
    } catch {}
    try {
      const h = extras.health();
      if (h.count) out.tinh_trang_tram_24h = { online: h.online, uptime_pct: r2(h.uptime_pct), so_lan_mat_ket_noi: h.gaps, phut_mat_ket_noi: r2(h.down_min), so_lan_khoi_dong_lai: h.reboots, chu_ky_gui_giay: r2(h.avg_step_s) };
    } catch {}
    const w = getWeather();
    out.thoi_tiet = w ? { thanh_pho: w.city, nhiet_do_c: r2(w.temp), do_am_khong_khi: w.humidity, mo_ta: w.desc, mua_1h_mm: r2(w.rain_1h), mua_24h_toi_mm: r2(w.rain_24h),
      cap_nhat: localTime(w.updated), moc_3_gio: w.next.map(f => ({ luc: localTime(f.time).slice(5, 16), mua_mm: r2(f.rain_mm), xac_suat_mua: r2(f.pop), mo_ta: f.desc })) }
      : 'chưa bật hoặc chưa lấy được';
    try {
      const o = getOutlook && getOutlook();
      if (o) out.mo_phong_5_ngay_toi = {
        ghi_chu: 'Trạm là mô hình đặt trong nhà; đây là mô phỏng nếu mưa như dự báo đổ vào mô hình, xuất phát từ số đo hiện tại, không phải số đo thật.',
        theo_ngay: o.days.map(d => ({ ngay: d.date, mua_mm: d.rain_mm, xac_suat_mua_max: r2(d.pop_max), do_am_dat_max: r2(d.soil_max), do_am_dat_cuoi_ngay: r2(d.soil_end),
          h_max_cm: r2(d.h_max), q_max_lpm: r2(d.flow_max), muc: d.level, lu_quet: d.flash_level, nguon_canh_bao: d.sources })),
      };
    } catch {}
    // Tự kiểm tra cảm biến 24 giờ gần nhất (anomaly.js)
    try {
      if (getAnomalies) {
        const now = Date.now();
        const s = anomaly.summarize(anomaly.overlapping(getAnomalies(), now - 86400000, now));
        out.cam_bien_24h = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { trang_thai: v.trang_thai, so_lan: v.so_lan, loai: v.loai }]));
      }
    } catch {}
    // Kiểm tra theo schemas/station-data.schema.json; sai chỉ cảnh báo (mỗi lỗi một lần), vẫn gửi cho AI
    const errs = checkSchema(STATION_SCHEMA, out);
    for (const e of errs) if (!warned.has(e)) { warned.add(e); console.warn('So lieu gui AI sai schema:', e); }
    return JSON.stringify(out);
  }
  const warned = new Set();

  // Lịch sử do trình duyệt gửi lên (đúng như server đã trả ở các lượt trước).
  // Claude: xen kẽ user / assistant, nội dung là chuỗi hoặc mảng khối. Chuẩn OpenAI: thêm tin "tool" và assistant có tool_calls.
  function validHistory(h, kind) {
    if (!Array.isArray(h)) return 'history phai la mang';
    if (h.length >= MAX_TURNS) return 'Cuộc trò chuyện đã quá dài, hãy bấm "Cuộc trò chuyện mới".';
    const blocks = c => Array.isArray(c) && c.every(b => b && typeof b === 'object' && typeof b.type === 'string');
    for (let i = 0; i < h.length; i++) {
      const m = h[i];
      if (!m || typeof m !== 'object') return 'history co phan tu khong hop le';
      if (kind === 'anthropic') {
        if (m.role !== (i % 2 ? 'assistant' : 'user')) return 'history sai thu tu user/assistant';
        if (typeof m.content !== 'string' && !blocks(m.content)) return 'history co noi dung khong hop le';
      } else {
        if (i === 0 && m.role !== 'user') return 'history phai bat dau bang user';
        if (m.role === 'user') { if (typeof m.content !== 'string') return 'history co noi dung khong hop le'; }
        else if (m.role === 'assistant') {
          if (m.content !== null && typeof m.content !== 'string') return 'history co noi dung khong hop le';
          if (m.tool_calls !== undefined && !(Array.isArray(m.tool_calls) && m.tool_calls.every(t => t && typeof t.id === 'string' && t.function && typeof t.function.name === 'string'))) return 'history co tool_calls khong hop le';
        } else if (m.role === 'tool') {
          if (typeof m.tool_call_id !== 'string' || typeof m.content !== 'string') return 'history co tin tool khong hop le';
        } else return 'history co vai tro khong hop le';
      }
    }
    return null;
  }

  // Chạy một công cụ, trả chuỗi JSON (cắt bớt nếu quá dài) và cờ lỗi
  function runTool(name, args, badJson) {
    const r = badJson ? { error: 'Tham số không phải JSON hợp lệ, hãy gọi lại' } : tools.run(name, args);
    let s = JSON.stringify(r);
    if (s.length > MAX_TOOL_RESULT) s = s.slice(0, MAX_TOOL_RESULT) + '…(đã cắt bớt, hãy hỏi khoảng thời gian ngắn hơn)';
    return { text: s, isError: !!r.error };
  }

  const hits = new Map();   // ip -> mốc thời gian các câu hỏi gần đây
  function rateLimited(ip) {
    const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < RATE_MS);
    if (list.length >= RATE_N) { hits.set(ip, list); return true; }
    list.push(now); hits.set(ip, list);
    return false;
  }

  async function chat(req, res) {
    const cfg = activeConfig();
    if (!isReady(cfg)) return sendJson(res, 400, { error: 'Chưa gắn API key / model. Vào trang Cài đặt AI để thiết lập.' });
    let b;
    try { b = await readBody(req, MAX_BODY); } catch (e) { return sendJson(res, e.code || 400, { error: e.message }); }
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    if (!question || question.length > MAX_QUESTION) return sendJson(res, 400, { error: `Câu hỏi phải có từ 1 đến ${MAX_QUESTION} ký tự` });
    const history = b.history || [];
    const bad = validHistory(history, cfg.kind);
    if (bad) return sendJson(res, 400, { error: bad });
    if (rateLimited(req.socket.remoteAddress)) return sendJson(res, 429, { error: `Hỏi quá nhiều (tối đa ${RATE_N} câu / ${RATE_MS / 60000} phút mỗi máy), thử lại sau.` });

    const data = `<du_lieu_tram>\n${snapshot()}\n</du_lieu_tram>`;
    const userContent = cfg.kind === 'anthropic'
      ? [{ type: 'text', text: data }, { type: 'text', text: question }]
      : `${data}\n\n${question}`;
    // Tin nhắn của lượt này: câu hỏi, rồi (nếu AI tra cứu) các cặp gọi công cụ / kết quả, cuối cùng là câu trả lời
    const turn = [{ role: 'user', content: userContent }];

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CHAT_TIMEOUT_MS);
    let finished = false;
    res.on('close', () => { if (!finished) ctrl.abort(); });   // người dùng bấm Dừng hoặc đóng trang
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    const send = obj => res.write(JSON.stringify(obj) + '\n');
    send({ type: 'start', model: cfg.model, provider: cfg.provider });
    try {
      const fn = cfg.kind === 'anthropic' ? chatAnthropic : chatOpenAI;
      let out, wrote = false;
      const onText = text => { wrote = true; send({ type: 'delta', text }); };
      for (let step = 0; step < MAX_TOOL_STEPS; step++) {
        if (step && wrote) { send({ type: 'delta', text: '\n\n' }); wrote = false; }   // tách chữ giữa các vòng tra cứu
        out = await fn(cfg, [...history, ...turn], onText, ctrl.signal, tools.defs, step === MAX_TOOL_STEPS - 1);
        const u = out.usage || {};
        console.log(`AI ${cfg.provider}/${out.model}: vao ${u.input_tokens ?? u.prompt_tokens ?? '?'} ra ${u.output_tokens ?? u.completion_tokens ?? '?'} token, ket thuc ${out.stop}`);
        if (cfg.kind === 'anthropic') {
          turn.push({ role: 'assistant', content: out.content });
          const uses = out.content.filter(b => b.type === 'tool_use');
          if (out.stop !== 'tool_use' || !uses.length) break;
          const results = uses.map(u2 => {
            send({ type: 'tool', name: u2.name, label: tools.describe(u2.name, u2.input) });
            const r = runTool(u2.name, u2.input, u2._badJson);
            return { type: 'tool_result', tool_use_id: u2.id, content: r.text, ...(r.isError ? { is_error: true } : {}) };
          });
          for (const u2 of uses) delete u2._badJson;
          turn.push({ role: 'user', content: results });   // tất cả kết quả trong MỘT tin nhắn
        } else {
          const msg = { role: 'assistant', content: out.content || null };
          if (out.toolCalls.length) msg.tool_calls = out.toolCalls;
          turn.push(msg);
          if (!out.toolCalls.length) break;
          for (const tc of out.toolCalls) {
            let args = {}, bad = false;
            try { args = tc.function.arguments.trim() ? JSON.parse(tc.function.arguments) : {}; } catch { bad = true; }
            send({ type: 'tool', name: tc.function.name, label: tools.describe(tc.function.name, args) });
            const r = runTool(tc.function.name, args, bad);
            turn.push({ role: 'tool', tool_call_id: tc.id, content: r.text, ...(cfg.provider === 'gemini' ? { name: tc.function.name } : {}) });
          }
        }
      }
      send({ type: 'done', kind: cfg.kind, model: out.model, stop: out.stop, messages: turn });
    } catch (e) {
      const msg = ctrl.signal.aborted ? 'Đã dừng hoặc quá thời gian chờ.' : e.message;
      if (!ctrl.signal.aborted) console.error('Loi AI:', msg);
      try { send({ type: 'error', error: msg }); } catch {}
    } finally {
      finished = true;
      clearTimeout(timer);
      res.end();
    }
  }

  // ---------- Cảm biến bất thường: danh sách cho trang Tình trạng trạm + AI giải thích ----------
  function sensorReport(url) {
    const hours = Math.min(Math.max(parseInt(url.searchParams.get('hours')) || 24, 1), 168);
    const now = Date.now(), list = getAnomalies ? anomaly.overlapping(getAnomalies(), now - hours * 3600e3, now) : [];
    return { hours, summary: anomaly.summarize(list), anomalies: list.slice().reverse().slice(0, 50) };
  }
  let lastExplain = null;
  async function explainSensors(req, res) {
    if (!isReady(activeConfig())) return sendJson(res, 400, { error: 'Chưa gắn API key / model. Vào trang Cài đặt để thiết lập.' });
    if (rateLimited(req.socket.remoteAddress)) return sendJson(res, 429, { error: `Hỏi quá nhiều (tối đa ${RATE_N} lần / ${RATE_MS / 60000} phút mỗi máy), thử lại sau.` });
    const rep = sensorReport(new URL('http://x/?hours=168'));
    if (!rep.anomalies.length) return sendJson(res, 200, { text: 'Không thấy dấu hiệu cảm biến bất thường trong 7 ngày qua.', at: Date.now() });
    const brief = rep.anomalies.slice(0, 30).map(a => ({ loai: a.label, cam_bien: anomaly.SENSOR_VI[a.sensor], tu: new Date(a.start).toLocaleString('vi-VN'), so_lan: a.count, chi_tiet: a.detail, goi_y_san: a.hint }));
    const text = await complete(`Dưới đây là các dấu hiệu cảm biến bất thường server tự phát hiện trong 7 ngày qua (JSON):\n${JSON.stringify(brief)}\n\n` +
      'Hãy giải thích cho người lắp mô hình (học sinh / sinh viên): mỗi cảm biến đang có vấn đề gì, nguyên nhân có khả năng nhất, và các bước kiểm tra phần cứng / hiệu chuẩn cụ thể (chân nối, dây, ADC_KHO / ADC_UOT, FLOW_K, H_TRAM_CM trong config.h). ' +
      'Phân biệt rõ cái nào giống tác động thử (đổ nước, che cảm biến) với cái nào giống lỗi. Ngắn gọn, dùng tiêu đề theo từng cảm biến và gạch đầu dòng.', 60000);
    if (!text) return sendJson(res, 502, { error: 'AI không trả lời được, thử lại sau' });
    lastExplain = { text, at: Date.now() };
    sendJson(res, 200, lastExplain);
  }

  // ---------- Đánh giá nguy cơ (JSON theo schema). Kết quả gần nhất giữ trong bộ nhớ cho mọi người xem. ----------
  let lastAssessment = null, assessing = null;
  async function assess(req, res) {
    const cfg = activeConfig();
    if (!isReady(cfg)) return sendJson(res, 400, { error: 'Chưa gắn API key / model. Vào trang Cài đặt AI để thiết lập.' });
    if (rateLimited(req.socket.remoteAddress)) return sendJson(res, 429, { error: `Hỏi quá nhiều (tối đa ${RATE_N} lần / ${RATE_MS / 60000} phút mỗi máy), thử lại sau.` });
    // Nhiều người bấm cùng lúc thì dùng chung một lần gọi
    assessing = assessing || (async () => {
      const userText = `<du_lieu_tram>\n${snapshot()}\n</du_lieu_tram>\n\n${ASSESS_INSTRUCTION}`;
      const fn = cfg.kind === 'anthropic' ? structuredAnthropic : structuredOpenAI;
      const out = await fn(cfg, userText, RISK_SCHEMA, AbortSignal.timeout(CHAT_TIMEOUT_MS));
      const u = out.usage || {};
      console.log(`AI danh gia nguy co ${cfg.provider}/${out.model}: vao ${u.input_tokens ?? u.prompt_tokens ?? '?'} ra ${u.output_tokens ?? u.completion_tokens ?? '?'} token`);
      return { result: parseStructured(out.text, RISK_SCHEMA), model: out.model, provider: cfg.provider, at: Date.now() };
    })().finally(() => { assessing = null; });
    try { lastAssessment = await assessing; sendJson(res, 200, lastAssessment); }
    catch (e) {
      const msg = e.name === 'TimeoutError' ? 'Quá thời gian chờ AI trả lời' : e.message;
      console.error('Loi danh gia nguy co:', msg);
      sendJson(res, 502, { error: msg });
    }
  }

  function publicConfig(req) {
    const s = readSettings(), cfg = activeConfig(s);
    const profiles = {};
    for (const id of Object.keys(PROVIDERS)) {
      const p = profileOf(s, id);
      profiles[id] = { model: p.model, baseUrl: p.baseUrl, effort: p.effort, hasKey: !!p.apiKey, keyHint: keyHint(p.apiKey) };
    }
    return {
      provider: cfg.provider, kind: cfg.kind, model: cfg.model, ready: isReady(cfg),
      canEdit: isAdmin(req, s), local: isLocal(req), passwordSet: !!s.adminPassword,
      providers: Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [id, { label: p.label, kind: p.kind, needsKey: p.needsKey, defaultBaseUrl: p.baseUrl, keyUrl: p.keyUrl || '' }])),
      profiles, claudeModels: CLAUDE_MODELS, efforts: EFFORTS,
      systemPrompt: cfg.systemPrompt, defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT, promptCustom: cfg.systemPrompt !== DEFAULT_SYSTEM_PROMPT,
      maxPrompt: MAX_PROMPT,
    };
  }

  // Kiểm tra dữ liệu cấu hình gửi lên; trả { error } hoặc các trường đã chuẩn hoá
  function parseCfg(b) {
    if (!PROVIDERS[b.provider]) return { error: 'Nhà cung cấp không hợp lệ' };
    const model = String(b.model || '').trim(), baseUrl = String(b.baseUrl || '').trim().replace(/\/+$/, ''), apiKey = String(b.apiKey || '').trim();
    const effort = String(b.effort || '');
    if (model && !/^[\w.:\/@+-]{1,200}$/.test(model)) return { error: 'Tên model chỉ gồm chữ, số và . : / @ + - _' };
    if (baseUrl) { try { const u = new URL(baseUrl); if (!/^https?:$/.test(u.protocol) || baseUrl.length > 300) throw 0; } catch { return { error: 'Địa chỉ API phải bắt đầu bằng http:// hoặc https://' }; } }
    if (apiKey && (apiKey.length > 500 || /\s/.test(apiKey))) return { error: 'API key không hợp lệ (có khoảng trắng hoặc quá dài)' };
    if (!EFFORTS.includes(effort)) return { error: 'Mức suy nghĩ không hợp lệ' };
    // undefined = giữ nguyên; chuỗi rỗng hoặc trùng mặc định = dùng mặc định
    let systemPrompt;
    if (b.systemPrompt !== undefined) {
      if (typeof b.systemPrompt !== 'string' || b.systemPrompt.length > MAX_PROMPT) return { error: `System instruction tối đa ${MAX_PROMPT} ký tự` };
      systemPrompt = b.systemPrompt.trim() === DEFAULT_SYSTEM_PROMPT.trim() ? '' : b.systemPrompt.trim();
    }
    return { provider: b.provider, model, baseUrl, apiKey, effort, clearKey: !!b.clearKey, systemPrompt };
  }

  async function saveConfig(req, res) {
    const s = readSettings();
    if (!isAdmin(req, s)) return sendJson(res, 403, { error: s.adminPassword ? 'Sai mật khẩu quản trị' : 'Chỉ sửa được trên máy chạy server (hoặc đặt "adminPassword" trong settings.json)' });
    let b;
    try { b = await readBody(req, 16 * 1024); } catch (e) { return sendJson(res, e.code || 400, { error: e.message }); }
    const c = parseCfg(b);
    if (c.error) return sendJson(res, 400, { error: c.error });
    const llm = s.llm && typeof s.llm === 'object' ? s.llm : {};
    const profiles = llm.profiles && typeof llm.profiles === 'object' ? llm.profiles : {};
    const old = profiles[c.provider] || {};
    const def = PROVIDERS[c.provider];
    profiles[c.provider] = {
      model: c.model || def.model || '',
      // Chỉ lưu baseUrl khi khác mặc định, để sau này đổi mặc định trong code vẫn áp dụng
      ...(c.baseUrl && c.baseUrl !== def.baseUrl ? { baseUrl: c.baseUrl } : {}),
      ...(c.effort ? { effort: c.effort } : {}),
      ...(c.clearKey ? {} : c.apiKey ? { apiKey: c.apiKey } : old.apiKey ? { apiKey: old.apiKey } : {}),
    };
    s.llm = { ...llm, provider: c.provider, profiles };
    if (c.systemPrompt === '') delete s.llm.systemPrompt;
    else if (c.systemPrompt !== undefined) s.llm.systemPrompt = c.systemPrompt;
    try { writeSettings(s); } catch (e) { return sendJson(res, 500, { error: 'Không ghi được settings.json: ' + e.message }); }
    console.log(`Da luu cau hinh AI: ${c.provider} / ${profiles[c.provider].model}`);
    sendJson(res, 200, publicConfig(req));
  }

  async function models(req, res) {
    const s = readSettings();
    if (!isAdmin(req, s)) return sendJson(res, 403, { error: 'Không có quyền' });
    let b;
    try { b = await readBody(req, 16 * 1024); } catch (e) { return sendJson(res, e.code || 400, { error: e.message }); }
    const c = parseCfg(b);
    if (c.error) return sendJson(res, 400, { error: c.error });
    const saved = profileOf(s, c.provider);
    const cfg = { ...saved, baseUrl: c.baseUrl || saved.baseUrl, apiKey: c.apiKey || saved.apiKey };
    if (!cfg.baseUrl) return sendJson(res, 400, { error: 'Chưa nhập địa chỉ API' });
    if (cfg.needsKey && !cfg.apiKey) return sendJson(res, 400, { error: 'Chưa nhập API key' });
    try { sendJson(res, 200, { ok: true, models: (await listModels(cfg)).slice(0, 500) }); }
    catch (e) { sendJson(res, 502, { error: e.name === 'TimeoutError' ? 'Quá thời gian chờ, kiểm tra mạng / địa chỉ API' : e.message }); }
  }

  // Trả true nếu đã xử lý request
  function handle(req, res, url) {
    const p = url.pathname;
    if (!p.startsWith('/api/ai/') && p !== '/ai-client.js') return false;
    const run = fn => fn(req, res).catch(e => { console.error('Loi AI:', e.message); if (!res.headersSent) sendJson(res, 500, { error: 'Lỗi máy chủ' }); else res.end(); });
    if (req.method === 'GET' && p === '/ai-client.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      fs.createReadStream(path.join(__dirname, 'ai-client.js')).pipe(res);
    } else if (req.method === 'GET' && p === '/api/ai/config') sendJson(res, 200, publicConfig(req));
    else if (req.method === 'POST' && p === '/api/ai/config') run(saveConfig);
    else if (req.method === 'POST' && p === '/api/ai/models') run(models);
    else if (req.method === 'POST' && p === '/api/ai/chat') run(chat);
    else if (req.method === 'POST' && p === '/api/ai/assess') run(assess);
    else if (req.method === 'GET' && p === '/api/ai/assess') sendJson(res, 200, lastAssessment || {});
    else if (req.method === 'GET' && p === '/api/ai/sensors') sendJson(res, 200, sensorReport(url));
    else if (req.method === 'POST' && p === '/api/ai/sensors/explain') run(explainSensors);
    else if (req.method === 'GET' && p === '/api/ai/snapshot') {
      const data = JSON.parse(snapshot());
      sendJson(res, 200, { data, schema_errors: checkSchema(STATION_SCHEMA, data) });
    }
    else if (req.method === 'GET' && p === '/api/ai/schema/risk') sendJson(res, 200, RISK_SCHEMA);
    else if (req.method === 'GET' && p === '/api/ai/schema/station') sendJson(res, 200, STATION_SCHEMA);
    else sendJson(res, 404, { error: 'khong tim thay' });
    return true;
  }

  // Cho module khác (email) nhờ AI viết một đoạn văn, kèm số liệu trạm hiện tại. Trả null nếu chưa cấu hình AI hoặc lỗi.
  async function complete(instruction, timeoutMs = 45000) {
    const cfg = activeConfig();
    if (!isReady(cfg)) return null;
    const data = `<du_lieu_tram>\n${snapshot()}\n</du_lieu_tram>`;
    const content = cfg.kind === 'anthropic' ? [{ type: 'text', text: data }, { type: 'text', text: instruction }] : `${data}\n\n${instruction}`;
    try {
      const fn = cfg.kind === 'anthropic' ? chatAnthropic : chatOpenAI;
      const out = await fn(cfg, [{ role: 'user', content }], () => {}, AbortSignal.timeout(timeoutMs));
      if (out.stop === 'refusal') return null;
      const text = Array.isArray(out.content) ? out.content.filter(b => b.type === 'text').map(b => b.text).join('') : out.content;
      return text.trim() || null;
    } catch (e) { console.error('Loi AI (viet email):', e.message); return null; }
  }

  const c = activeConfig();
  console.log(isReady(c) ? `Tro ly AI: ${c.provider} / ${c.model}` : 'Tro ly AI chua co API key, vao trang Cai dat AI tren dashboard de gan');
  return { handle, complete };
};
