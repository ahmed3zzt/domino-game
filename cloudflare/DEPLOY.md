# نشر الدومينو على Cloudflare Workers (مجاني، بلا كارت)

النسخة دي Worker + Durable Object واحد (`Lobby`) يدير كل الغرف، والعميل
الحالي في `public/` كما هو يتصل بـ`/ws`. الحالة تُحفظ في تخزين الـDO،
فالغرف تنجو من إعادة تشغيل الـDO. `src/engine.ts` و`public/` نسخ من
الأصل في جذر المشروع — عند تعديل الأصل، انسخ الملفات المعدّلة هنا أيضًا.

## الطريقة الأولى: Workers Builds من GitHub (الأسهل، نشر تلقائي)

1. ارفع مجلد `cloudflare/` إلى repo ‏`ahmed3zzt/domino-game` (كمجلد فرعي
   باسم `cloudflare/`، أو اجعل محتوياته جذر الـrepo).
2. ادخل [dash.cloudflare.com](https://dash.cloudflare.com) بحساب Cloudflare
   (إنشاء الحساب بالإيميل فقط، لا يطلب كارت للخطة المجانية).
3. من القائمة: **Workers & Pages ← Create ← Workers ← Import a repository**
   واربط GitHub واختر repo ‏`domino-game`.
4. إعدادات البناء:
   - **Root directory**: ‏`cloudflare` (اتركه فارغًا لو الملفات في جذر الـrepo)
   - **Build command**: اتركه فارغًا (لا توجد خطوة بناء؛ wrangler يجمّع TypeScript)
   - **Deploy command**: ‏`npx wrangler deploy`
5. اضغط **Save and Deploy**. أول نشر ينشئ الـDurable Object تلقائيًا من
   `[[migrations]]` في `wrangler.toml` ‏(`new_sqlite_classes` للخطة المجانية)
   — لا إعداد يدوي إضافي.
6. الرابط يظهر في صفحة الـWorker بصيغة:
   `https://ahmed-domino.<subdomain>.workers.dev`
   حيث `<subdomain>` هو اسم حسابك على workers.dev (يُختار عند أول نشر).
7. تحقق: افتح الرابط (شاشة اللعبة) و`‎/health` يجب أن يرد `{"ok":true,...}`.
   بعدها كل push إلى الـrepo ينشر تلقائيًا.

## الطريقة الثانية: wrangler من التيرمنال

```bash
cd cloudflare
bun install        # أو npm install
bunx wrangler login   # يفتح المتصفح لتسجيل دخول Cloudflare مرة واحدة
bunx wrangler deploy
```

> ملحوظة لأحمد: تيرمنال جهازه لا يصل للإنترنت إلا عبر البروكسي
> `192.168.1.8:8050` — اضبط `HTTP_PROXY`/`HTTPS_PROXY` قبل أوامر wrangler.

## ملحوظات

- الخطة المجانية تكفي لعب الأصدقاء: Workers ‏100 ألف طلب/يوم، وDurable
  Objects بنسخة SQLite مجانًا.
- الغرف في DO واحد؛ لو كبر الاستخدام جدًا يمكن لاحقًا تقسيم DO لكل غرفة.
- التطوير المحلي: `bun run dev` ثم افتح `http://127.0.0.1:8787`.
