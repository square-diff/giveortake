// Puts the page together: src + web -> docs/index.html, one file with nothing to download.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const read = f => readFileSync(new URL(f, import.meta.url), 'utf8');

// Each module becomes a function, so names private to one file cannot meet names in another.
const all = [];
const modules = ['linear', 'camera', 'detect', 'cut', 'trace', 'outline', 'measure', 'file'].map(name => {
  const names = [];
  const code = read(`src/${name}.js`)
    .replace(/^import (\{[^}]*\}) from '\.\/(\w+)\.js';$/gm, (_, what, from) => `const ${what} = $${from};`)
    .replace(/^export (const|function|class) (\w+)/gm, (_, kind, n) => { names.push(n); return `${kind} ${n}`; });
  if (/^(import|export) /m.test(code)) throw new Error(`src/${name}.js uses an import or export this build does not know`);
  all.push(...names);
  return `const $${name} = (() => {\n${code}\nreturn { ${names.join(', ')} };\n})();`;
});
const engine = `function () {\n${modules.join('\n')}\nreturn { ...$${['linear', 'camera', 'detect', 'cut', 'trace', 'outline', 'measure', 'file'].join(', ...$')} };\n}`;
const app = read('web/app.js'), work = read('web/worker.js');
const used = code => all.filter(n => new RegExp(`\\b${n}\\b`).test(code)).join(', ');
const sample = { photo: `data:image/jpeg;base64,${readFileSync(new URL('web/sample.jpg', import.meta.url)).toString('base64')}`, state: JSON.parse(read('web/sample.json')) };
const script = `'use strict';
const ENGINE = ${engine};
const { ${used(app)} } = ENGINE();
const WORKER = \`const { ${used(work)} } = (\${ENGINE})();\\n\` + ${JSON.stringify(work)};
const SAMPLE = ${JSON.stringify(sample)};
${app}`.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

const html = read('web/index.html').replace('/*STYLE*/', () => read('web/style.css')).replace('/*SCRIPT*/', () => script);
mkdirSync(new URL('docs/', import.meta.url), { recursive: true });
writeFileSync(new URL('docs/index.html', import.meta.url), html);
console.log(`docs/index.html, ${Math.round(html.length / 1024)} kB`);
