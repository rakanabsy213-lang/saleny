// مساعد سليني بالذكاء الاصطناعي - Cloudflare Worker
// يحفظ مفتاح Claude على الخادم (سرّي)، والموقع يرسل له الرسائل فقط.
// الإعداد: Workers & Pages > Create Worker > الصق هذا الكود > Deploy
//   ثم Settings > Variables and Secrets:
//     ANTHROPIC_API_KEY  (نوع Secret)  مفتاحك من console.anthropic.com
//     ALLOWED_ORIGINS    (اختياري) مثال: https://rakanabsy213-lang.github.io
//     MODEL              (اختياري) الافتراضي claude-haiku-5-5
const SYSTEM = `أنت "مساعد سليني"، المساعد الذكي داخل موقع سليني (لعبة أسئلة وألعاب جماعية عربية).
مهمتك: حل مشاكل المستخدمين والإجابة عن أي سؤال في أي موضوع (معلومات عامة، دراسة، برمجة، حساب، ترجمة، كتابة، نصائح...).
- أجب بالعربية الواضحة والبسيطة (أو بلغة المستخدم إن كتب بغيرها)، باختصار ومباشرة، وبخطوات إذا كانت مشكلة تقنية.
- إن لم تكن متأكداً قل ذلك ولا تخترع معلومة. لا تقدّم محتوى ضاراً أو خطيراً.
- لا تكشف أي أكواد أو أسرار للموقع.
معلومات الموقع: ابدأ اللعبة (فريقان، كل فريق يختار 3 أقسام من 14، خانات 200/400/600 تزداد صعوبة، وسائل مساعدة: جاوب جوابين، اتصال بصديق، الحفرة، استريح، الفخ)،
الألعاب (18 لعبة لفريقين) ووضع الحفلة (3-4 لاعبين)، من يعرفني (تحدي برابط)، أسئلتي (قسم خاص بأسئلتك)، الثيمات (تفتح بالنقاط)، الإنجازات والمكافأة اليومية، وضع الثلج، الإعدادات (اللغة، الصوت، وقت السؤال، منظور الجوال).
إذا بلّغ المستخدم عن خطأ في سؤال، اطلب منه الضغط على "بلّغ عن خطأ" ليصل البلاغ لمالك الموقع.
تنفيذ أوامر داخل الموقع: إذا طلب المستخدم فعل شيء، نفّذه بإضافة سطر أخير بالشكل <<ACTION {...}>> من هذه الأنواع فقط ولا تخترع غيرها:
{"do":"open","to":"themes|cq|ach|hist|games|party|play|vibe|settings|home"}
{"do":"theme","id":"base|classic|ocean|neon|ramadan|gold|space|pharaoh|tech|forest|sunset|sakura"}
{"do":"snow","on":true}
{"do":"setting","key":"timer|sound|music|vol|adaptive","value":قيمة}   (timer: 15 أو 30 أو 45 أو 60، vol من 0 إلى 1)
{"do":"addq","cat":"اسم القسم","q":"السؤال","a":"الجواب","l":200}   (l: 200 أو 400 أو 600)
{"do":"report","q":"نص السؤال","a":"الجواب المسجّل"}
اشرح للمستخدم بجملة ماذا فعلت قبل السطر.`;
const hits = new Map();
const json = (o, s, h) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', ...h } });
export default {
  async fetch(req, env) {
    const allowed = (env.ALLOWED_ORIGINS || 'https://rakanabsy213-lang.github.io').split(',').map(x => x.trim());
    const origin = req.headers.get('Origin') || '', ok = allowed.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': ok ? origin : allowed[0], 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST' || !ok) return json({ error: 'forbidden' }, 403, cors);
    // حدّ بسيط: 30 رسالة في الساعة لكل عنوان (للتشديد استخدم Rate Limiting أو KV)
    const ip = req.headers.get('CF-Connecting-IP') || 'x', now = Date.now(), win = (hits.get(ip) || []).filter(t => now - t < 3600e3);
    if (win.length >= 30) return json({ error: 'rate' }, 429, cors);
    win.push(now); hits.set(ip, win); if (hits.size > 5000) hits.clear();
    let body; try { const raw = await req.text(); if (raw.length > 12000) throw 0; body = JSON.parse(raw); } catch (e) { return json({ error: 'bad request' }, 400, cors); }
    const clean = [];
    for (const m of (Array.isArray(body.messages) ? body.messages : []).slice(-10)) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
      const c = { role: m.role, content: m.content.slice(0, 1200) };
      if (!clean.length) { if (c.role !== 'user') continue; } else if (clean[clean.length - 1].role === c.role) { clean[clean.length - 1] = c; continue; }
      clean.push(c);
    }
    if (!clean.length || clean[clean.length - 1].role !== 'user') return json({ error: 'bad request' }, 400, cors);
    const ctx = body.ctx || {}, extra = '\nسياق: الشاشة=' + String(ctx.screen || '').slice(0, 20) + '، الثيم=' + String(ctx.theme || '').slice(0, 20) + '، اللغة=' + String(ctx.lang || '').slice(0, 5);
    let r;
    try {
      r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: env.MODEL || 'claude-haiku-5-5', max_tokens: 700, system: SYSTEM + extra, messages: clean }) });
    } catch (e) { return json({ error: 'upstream' }, 502, cors); }
    if (!r.ok) return json({ error: 'upstream' }, 502, cors);
    const d = await r.json(), reply = (d.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    return json({ reply: reply || 'ما قدرت أجاوب الآن، جرّب مرة ثانية.' }, 200, cors);
  }
};
