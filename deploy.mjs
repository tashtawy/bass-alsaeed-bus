#!/usr/bin/env node
// deploy.mjs — يبني صفحة جيت هاب (index.html واحدة) من نسخة ملف files.instinct.com.
// الاستخدام:  node deploy.mjs /path/to/file-checkout
// المتطلب: مجلد فيه src/App.tsx و src/data.ts و src/style.css و src/fonts/*.ttf
// (تجيبه بـ: tools file checkout --file-id <ID> --path /tmp/bus-src)
// المخرجات: dist/index.html — ملف واحد فيه كل حاجة، من غير أي طلب على سيرفر الملفات وقت التشغيل.

import { readFile, writeFile, mkdir, cp, rm, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const KIT = `import React, { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

type Ctx = { path: string };
const RouterCtx = createContext<Ctx>({ path: '/' });

function currentPath() {
    if (typeof window === 'undefined') return '/';
    const raw = window.location.hash.replace(/^#/, '');
    return raw.startsWith('/') ? raw : '/';
}

export function RouterProvider({ children }: { children: ReactNode }) {
    const [path, setPath] = useState(currentPath);
    useEffect(() => {
        const onChange = () => setPath(currentPath());
        window.addEventListener('hashchange', onChange);
        return () => window.removeEventListener('hashchange', onChange);
    }, []);
    return <RouterCtx.Provider value={{ path }}>{children}</RouterCtx.Provider>;
}

export function FileCard({ children, lang, dir }: { children: ReactNode; lang?: string; dir?: 'rtl' | 'ltr' }) {
    return <div className="file-card" lang={lang} dir={dir}>{children}</div>;
}

export function TextLink({ href, children }: { href?: string; children: ReactNode }) {
    return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
}

export function Link({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
    return <a className={className} href={\`#\${to}\`}>{children}</a>;
}

export function NavLink({ to, children, end }: { to: string; children: ReactNode; end?: boolean }) {
    const { path } = useContext(RouterCtx);
    const active = end ? path === to : path === to || path.startsWith(\`\${to}/\`);
    return <a href={\`#\${to}\`} aria-current={active ? 'page' : undefined}>{children}</a>;
}

export function Routes({ children }: { children: ReactNode }) {
    const { path } = useContext(RouterCtx);
    const routes = React.Children.toArray(children) as React.ReactElement<{ path: string }>[];
    const hit = routes.find((r) => r.props.path === path) ?? routes[0];
    return <>{hit ?? null}</>;
}

export function Route({ element }: { path: string; element: ReactNode }) {
    return <>{element}</>;
}
`;
const MAIN = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from './kit';
import { App } from './App';
import './style.css';

createRoot(document.getElementById('root')!).render(<RouterProvider><App /></RouterProvider>);
`;

const SRC = process.argv[2];
if (!SRC) {
    console.error('usage: node deploy.mjs <file-checkout-dir>');
    process.exit(1);
}
for (const f of ['src/App.tsx', 'src/data.ts', 'src/style.css']) {
    if (!existsSync(path.join(SRC, f))) {
        console.error('missing ' + path.join(SRC, f));
        process.exit(1);
    }
}

// ١) اعتماديات: بنعمل package.json لو مش موجود وبنثبّت لو node_modules ناقصة
const pkgPath = path.join(HERE, 'package.json');
if (!existsSync(pkgPath)) {
    await writeFile(pkgPath, JSON.stringify({
        name: 'bus-site', private: true, version: '1.0.0', type: 'module',
        scripts: { build: 'node deploy.mjs' },
        dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
        devDependencies: { esbuild: '^0.24.0' },
    }, null, 2) + '\n', 'utf8');
}
if (!existsSync(path.join(HERE, 'node_modules', 'esbuild'))) {
    console.log('installing deps…');
    execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: HERE, stdio: 'inherit' });
}

// ٢) نجمع الشجرة في مجلد بناء مؤقت
const WORK = path.join(HERE, '.build');
await rm(WORK, { recursive: true, force: true });
await mkdir(path.join(WORK, 'src', 'fonts'), { recursive: true });

let app = await readFile(path.join(SRC, 'src/App.tsx'), 'utf8');
app = app.split("from '@instinct/files'").join("from './kit'");
await writeFile(path.join(WORK, 'src/App.tsx'), app, 'utf8');

const data = await readFile(path.join(SRC, 'src/data.ts'), 'utf8');
await writeFile(path.join(WORK, 'src/data.ts'), data, 'utf8');

let css = await readFile(path.join(SRC, 'src/style.css'), 'utf8');
if (!css.includes('--ds-page')) css += '\n:root { --ds-page: #efe7db; }\n';
await writeFile(path.join(WORK, 'src/style.css'), css, 'utf8');

await writeFile(path.join(WORK, 'src/kit.tsx'), KIT, 'utf8');
await writeFile(path.join(WORK, 'src/main.tsx'), MAIN, 'utf8');

const fontsDir = path.join(SRC, 'src/fonts');
if (existsSync(fontsDir)) {
    for (const f of await readdir(fontsDir)) {
        await cp(path.join(fontsDir, f), path.join(WORK, 'src/fonts', f));
    }
}

// ٣) البندلة: كل حاجة (الخطوط كـ data URL) جوه index.html
const { build } = await import('esbuild');
const result = await build({
    entryPoints: [path.join(WORK, 'src/main.tsx')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2019'],
    jsx: 'automatic',
    loader: { '.ttf': 'dataurl' },
    write: false,
    outfile: path.join(WORK, 'dist/bundle.js'),
});

let js = '';
let cssOut = '';
for (const file of result.outputFiles) {
    if (file.path.endsWith('.css')) cssOut += file.text;
    else js += file.text;
}

const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>باص الصعيد — مواعيد وأسعار أتوبيسات الصعيد وحجز التذاكر</title>
<meta name="description" content="مواعيد وأسعار أتوبيسات الصعيد بين القاهرة وقنا وسوهاج وأسيوط والأقصر وأسوان والغردقة، من جو باص وحورس، مع حجز التذكرة أونلاين." />
<meta name="robots" content="index, follow" />
<meta property="og:title" content="باص الصعيد — مواعيد وأسعار أتوبيسات الصعيد وحجز التذاكر" />
<meta property="og:description" content="مواعيد وأسعار أتوبيسات الصعيد بين القاهرة ومدن الصعيد والبحر الأحمر، مع حجز التذكرة أونلاين." />
<meta property="og:type" content="website" />
<style>${cssOut}</style>
</head>
<body>
<div id="root"></div>
<script>${js}</script>
</body>
</html>
`;

await mkdir(path.join(HERE, 'dist'), { recursive: true });
await writeFile(path.join(HERE, 'dist/index.html'), html, 'utf8');

// ٤) تقرير: الحجم والبصمة وتواريخ الرصد اللي جوه البيانات
const buf = Buffer.from(html, 'utf8');
const sha = createHash('sha256').update(buf).digest('hex');
const dates = [...new Set((data.match(/رصد\s+[٠-٩0-9]+\s+\S+\s+[٠-٩0-9]{4}/g) || []).map((s) => s.trim()))];
const foot = [...new Set(((data + app).match(/مرصودة\s+[٠-٩0-9]+\s+\S+\s+[٠-٩0-9]{4}/g) || []).map((s) => s.trim()))];
const trips = (data.match(/^\{"id"/gm) || []).length;

console.log('dist/index.html  ' + buf.length + ' bytes  sha256 ' + sha);
console.log('رحلات في البيانات: ' + trips);
console.log('تواريخ الرصد: ' + (dates.join(' · ') || '(مفيش)'));
console.log('تاريخ الفوتر: ' + (foot.join(' · ') || '(مفيش)'));
