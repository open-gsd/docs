// Checks the generated GSD Core pages before they are published. It shares no code with the exporter.
// usage: node check-core-pages.mjs <site folder> [base commit]
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkMdx from 'remark-mdx';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const HAND_WRITTEN = ['core/introduction', 'core/quickstart'];
const DATA_FILES = ['core/navigation.json', 'core/redirects.json'];
const MIN_PAGES = 50;
// A written page is longer than its source, which the exporter limits to 400,000.
const MAX_PAGE = 1_000_000;

// Anything not listed here is refused.
const NODES = new Set(('root paragraph text heading thematicBreak blockquote list listItem code inlineCode emphasis strong delete '
  + 'link image linkReference imageReference definition break table tableRow tableCell footnoteReference footnoteDefinition '
  + 'mdxJsxFlowElement mdxJsxTextElement mdxFlowExpression mdxTextExpression').split(' '));
const ELEMENTS = new Set(('a b br code details div em hr i img input kbd li ol p picture source span strong sub summary sup table '
  + 'tbody td th thead tr ul wbr Note Tip Info Warning Danger').split(' '));
const ATTRIBUTES = new Set('id name href src alt title width height align colspan rowspan open type checked disabled'.split(' '));
const SCHEMES = new Set(['http', 'https', 'mailto']);

const MARKER = /^\/\* Generated from docs\/[A-Za-z0-9._/-]+ in open-gsd\/gsd-core\. Edit it there\. \*\/$/;
const HEADING_WITH_ID = /^(#{1,6}) (.*) \{#([\p{L}\p{M}\p{N}_-]+)\}[ \t]*$/u;

const parser = unified().use(remarkParse).use(remarkMdx).use(remarkGfm).use(remarkMath);

/**
 * The text of a line the site rewrites as a heading, or null. It gives the same answer as the site's pattern,
 * /^(\s*)(#{1,6})\s+(.+?)\s*\{\s*#([^}]+?)\s*\}\s*$/, which takes too long on a long line.
 */
function siteHeading(line) {
  const marks = /^\s*#{1,6}(?=\s)/.exec(line);
  const rest = line.trimEnd();
  if (!marks || !rest.endsWith('}')) return null;
  const closed = rest.lastIndexOf('}', rest.length - 2);
  // The pattern takes all the space after the "#" marks first, and gives one back only if it must.
  const start = rest.length - rest.slice(marks[0].length).trimStart().length;
  const opens = [...rest.matchAll(/\{\s*#/g)].filter((open) => {
    const hash = open.index + open[0].length - 1;
    return open.index >= marks[0].length + 2 && hash > closed && hash < rest.length - 2;
  });
  const open = opens.find(({ index }) => index > start) ?? opens[0];
  return open ? rest.slice(start, open.index).trim() : null;
}

function walk(node, visit, line = 1) {
  const here = node.position?.start.line ?? line;
  visit(node, here);
  for (const child of node.children ?? []) walk(child, visit, here);
}

function badScheme(url) {
  // Browsers skip these characters when they read a scheme.
  const clean = url.replace(/[\t\n\r]/g, '').replace(/^[\0- ]+/, '');
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(clean);
  return scheme !== null && !SCHEMES.has(scheme[1].toLowerCase());
}

/** Problems of one parsed form. `inserted` holds the lines of the <hN> tags that stand for headings. */
function inspect(tree, marker, inserted, report) {
  walk(tree, (node, line) => {
    if (!NODES.has(node.type)) {
      if (node.type === 'mdxjsEsm') report(line, 'import or export');
      else if (/math/i.test(node.type)) report(line, 'math');
      else report(line, `${node.type} is not allowed`);
    } else if (node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression') {
      if (node !== marker) report(line, MARKER.test(node.value) ? 'second marker' : 'expression');
    } else if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
      const heading = /^h[1-6]$/.test(node.name) && inserted.has(line);
      if (!heading && !ELEMENTS.has(node.name)) report(line, `element ${node.name ?? '<>'}`);
      for (const { type, name, value } of node.attributes) {
        if (type !== 'mdxJsxAttribute') report(line, 'attribute spread or expression');
        else if (!ATTRIBUTES.has(name)) report(line, `attribute ${name}`);
        else if (value !== null && typeof value !== 'string') report(line, `attribute ${name} is an expression`);
        else if ((name === 'href' || name === 'src') && value !== null && badScheme(value)) report(line, `address scheme in ${name}`);
        else if ((name === 'id' || name === 'name') && value?.startsWith('__')) report(line, `attribute ${name} starts with "__"`);
      }
    }
    if (typeof node.url === 'string' && badScheme(node.url)) report(line, 'address scheme in link');
  });
}

/** Problems of one generated page, as [line, what] pairs. */
function checkPage(page) {
  if (page.length > MAX_PAGE) return [[1, `page is over ${MAX_PAGE} characters`]];
  const lineAt = (i) => page.slice(0, i).split('\n').length;
  // A parser replaces NUL, and readers split lines differently at the others.
  const odd = /[\0\r\u2028\u2029]/.exec(page);
  if (odd) return [[lineAt(odd.index), 'NUL, carriage return or line separator']];

  const head = /^---\n((?:.*\n)*?)---\n/.exec(page);
  if (!head) return [[1, 'no frontmatter']];
  const problems = [];
  const keys = new Set();
  head[1].split('\n').slice(0, -1).forEach((line, i) => {
    const field = /^(title|description): (".*")$/.exec(line);
    let value = null;
    try {
      value = JSON.parse(field?.[2] ?? 'null');
    } catch {
      // Reported below.
    }
    if (typeof value !== 'string' || keys.has(field[1])) {
      problems.push([i + 2, 'frontmatter may hold only title and description, as JSON strings']);
    } else keys.add(field[1]);
  });
  if (!keys.has('title')) problems.push([1, 'frontmatter has no title']);

  const offset = lineAt(head[0].length) - 1;
  const body = page.slice(head[0].length);
  const mdx = /<\/?MDX/.exec(page);
  if (mdx) problems.push([lineAt(mdx.index),'the site edits a page holding "<MDX" in a second way']);

  const lines = body.split('\n');
  const headings = lines.map((line) => HEADING_WITH_ID.exec(line));
  const plain = lines.map((line, i) => (headings[i] ? `${headings[i][1]} ${headings[i][2]}` : line)).join('\n');

  const read = (source, lineOf) => {
    try {
      return parser.parse(source);
    } catch (error) {
      // Some errors carry the position only in their text.
      const line = error.line ?? Number(/\((\d+):\d+/.exec(error.reason)?.[1] ?? 1);
      problems.push([lineOf(line), `does not parse: ${error.reason ?? error.message}`]);
      return null;
    }
  };
  const plainLine = (line) => line + offset;
  const tree = read(plain, plainLine);
  if (!tree) return problems;

  const markerOf = ({ children: [first] }) => (first?.type === 'mdxFlowExpression' && MARKER.test(first.value) ? first : null);
  if (!markerOf(tree)) problems.push([offset + 1, 'no marker right after the frontmatter']);
  const topHeadings = new Set(tree.children
    .filter((node) => node.type === 'heading' && node.position.start.column === 1)
    .map((node) => node.position.start.line));

  // The heading form: the page as the site rewrites it when it takes every top-level heading for one.
  const tagged = [];
  const origin = [];
  const inserted = new Map();
  const others = [];
  lines.forEach((line, i) => {
    const heading = headings[i];
    let out = [line];
    if (heading && topHeadings.has(i + 1)) {
      const [, marks, text, id] = heading;
      // The site may read these differently from the parser used here.
      if (/\{\s*#/.test(text) || text.includes('{/*')) problems.push([plainLine(i + 1), 'heading text holds "{#" or "{/*"']);
      if (id.startsWith('__')) problems.push([plainLine(i + 1), 'heading id starts with "__"']);
      inserted.set(tagged.length + 1, `h${marks.length}`);
      out = [`<h${marks.length} id="${id}">`, text.trim(), `</h${marks.length}>`];
    } else {
      const text = siteHeading(line);
      if (text !== null) others.push([tagged.length + 1, text]);
    }
    for (const part of out) {
      tagged.push(part);
      origin.push(plainLine(i + 1));
    }
  });

  inspect(tree, markerOf(tree), new Map(), (line, what) => problems.push([plainLine(line), what]));
  if (problems.length > 0) return problems;

  const taggedLine = (line) => origin[line - 1] ?? origin.at(-1);
  const form = read(tagged.join('\n'), taggedLine);
  if (!form) return problems;
  inspect(form, markerOf(form), inserted, (line, what) => problems.push([taggedLine(line), `in the heading form: ${what}`]));

  // With the two checks below, a page reads as its heading form, or does not build, whichever lines the site rewrites.
  for (const [line, name] of inserted) {
    const whole = form.children.some((node) => node.type === 'mdxJsxFlowElement' && node.name === name
      && node.position.start.line === line && node.position.end.line === line + 2);
    if (!whole) problems.push([taggedLine(line), 'the heading form does not keep this heading by itself']);
  }
  const code = [];
  walk(form, (node) => {
    if (node.type === 'code') code.push(node.position);
  });
  for (const [line, text] of others) {
    // A rewrite inside a code block stays inside it, unless the text can close a fence.
    const fenced = code.some(({ start, end }) => start.line <= line && (line < end.line || (line === end.line && end.column > 1)));
    if (!fenced || /^(```|~~~)/.test(text)) problems.push([taggedLine(line), 'the site would rewrite this line as a heading']);
  }
  return problems;
}

const HEAD = '---\ntitle: "T"\ndescription: "D"\n---\n\n';
const NOTE = '{/* Generated from docs/how-to/a.md in open-gsd/gsd-core. Edit it there. */}';
const GOOD = `${HEAD}${NOTE}

## A heading {#a-heading}

| a | b |
| - | - |
| 1 | \`{x}\` |

\`\`\`js
const a = { b: 1 };
## not a heading {#x}
##\u00a0not a heading either {#x}
\`\`\`

<Note>
  See [the site](https://example.com) and <a href="mailto:a@example.com">mail</a>.
</Note>
`;

const BAD = [
  ['{process.env.HOME}', 'expression'],
  [NOTE, 'second marker'],
  ['import a from "b"', 'import or export'],
  ['export const a = 1', 'import or export'],
  ['$x$', 'math'],
  ['$$\nx\n$$', 'math'],
  ['<script>a</script>', 'element script'],
  ['<Widget />', 'element Widget'],
  ['<div onclick="a()">b</div>', 'attribute onclick'],
  ['<div style="color: red">b</div>', 'attribute style'],
  ['<a href={x}>b</a>', 'attribute href is an expression'],
  ['[a](javascript:alert)', 'address scheme in link'],
  ['<a href="java&#115;cript:alert">b</a>', 'address scheme in href'],
  ['## [a]: javascript:alert {#b}', 'in the heading form: address scheme'],
  // The site rewrites these inside a code span, which then ends early.
  ['x `\n##\u00a0<script></script> {#a}\n`', 'the site would rewrite'],
  ['x `\n##\u3000{alert(1)} {#a}\n`', 'the site would rewrite'],
  ['x `\n ## y \\{#a}\n`', 'the site would rewrite'],
  ['```\n## ``` {#x}\n```', 'the site would rewrite'],
  // Read as the site rewrites them, these open and close fences elsewhere than in the plain form.
  ['## ``` {#a}\n\\{/*\n```\n*/}\n</h2>\n\nx `\n##\u00a0<script></script> {#b}\n`', 'the heading form does not keep'],
  ['## ``` {#a}\n\\{/*\n```\n*/}\n</h2>\n\nx `\n##\u00a0{alert(1)} {#b}\n`', 'the heading form does not keep'],
  ['## ~~~ {#a}\n\\{/*\n~~~\n*/}\n</h2>\n\nx `\n ## {alert(1)} \\{#b}\n`', 'the heading form does not keep'],
  ['## ``` {#a}\n\u00a0```\n```\n</h2>\n\nx `\n##\u00a0<script></script> {#b}\n`', 'the heading form does not keep'],
  ['## ``` {#a}\n\u00a0```\n```\n</h2>\n\nx `\n##\u00a0{alert(1)} {#b}\n`', 'the heading form does not keep'],
  ['\\<MDX>\n\nt \\`<a title="\\` {alert(1)} \\`">u</a>\\`', 'the site edits'],
  ['\\<MDX>\n\nt \\`<a title="\\` <img src="x" onerror="alert(1)" /> \\`">u</a>\\`', 'the site edits'],
  ['<a title="<MDX>"></a>\n\nt \\`<a title="\\` {alert(1)} \\`">u</a>\\`', 'the site edits'],
].map(([added, reason]) => [`${GOOD}\n${added}\n`, reason]);
BAD.push([GOOD.replace('title: "T"', 'title: "T"\nicon: "x"'), 'frontmatter']);
BAD.push([GOOD.replace('"D"', '"<MDX>"'), 'the site edits']);

/** A checker that lets a known bad page pass, or refuses the good one, must not be trusted. */
function selfTest() {
  const failed = BAD.filter(([page, reason]) => !checkPage(page).some(([, what]) => what.startsWith(reason)))
    .map(([, reason]) => `bad page was not refused for: ${reason}`);
  failed.push(...checkPage(GOOD).map(([, what]) => `good page was refused: ${what}`));
  return failed;
}

/** The generated pages under core/, by route. Any file that is no page and no data file is refused. */
function listCore(site, report) {
  const pages = new Map();
  const visit = (folder) => {
    for (const name of readdirSync(path.join(site, folder)).sort()) {
      const file = `${folder}/${name}`;
      const stats = lstatSync(path.join(site, file));
      if (stats.isDirectory()) visit(file);
      else if (!stats.isFile()) report(file, 1, 'not a regular file');
      else if (name.endsWith('.mdx')) pages.set(file.slice(0, -4), file);
      else if (!DATA_FILES.includes(file)) report(file, 1, 'neither a page, navigation.json nor redirects.json');
    }
  };
  if (lstatSync(path.join(site, 'core')).isDirectory()) visit('core');
  else report('core', 1, 'not a folder');
  return pages;
}

function readList(site, file, report) {
  try {
    if (!lstatSync(path.join(site, file)).isFile()) throw new Error('not a regular file');
    const list = JSON.parse(readFileSync(path.join(site, file), 'utf8'));
    if (!Array.isArray(list)) throw new Error('not a list');
    return list;
  } catch (error) {
    report(file, 1, `cannot be read: ${error.message}`);
    return null;
  }
}

const hasOnly = (value, keys) => value !== null && typeof value === 'object'
  && Object.keys(value).sort().join() === [...keys].sort().join();

function checkNavigation(site, pages, report) {
  const file = 'core/navigation.json';
  const groups = readList(site, file, report);
  if (!groups) return;
  const listed = new Set();
  for (const entry of groups) {
    if (!hasOnly(entry, ['group', 'pages']) || typeof entry.group !== 'string' || !Array.isArray(entry.pages)) {
      report(file, 1, 'an entry is not {group, pages}');
      continue;
    }
    for (const page of entry.pages) {
      if (!pages.has(page)) report(file, 1, `page does not exist: ${JSON.stringify(page)}`);
      else if (listed.has(page)) report(file, 1, `page is listed twice: ${page}`);
      listed.add(page);
    }
  }
  for (const page of new Set([...HAND_WRITTEN, ...pages.keys()])) {
    if (!listed.has(page)) report(file, 1, `page is missing: ${page}`);
  }
}

function checkRedirects(site, pages, report) {
  const file = 'core/redirects.json';
  const redirects = readList(site, file, report);
  if (!redirects) return;
  const sources = new Set();
  const address = (value) => typeof value === 'string' && /^\/core(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/.test(value);
  for (const entry of redirects) {
    if (!hasOnly(entry, ['source', 'destination']) || !address(entry.source) || !address(entry.destination)) {
      report(file, 1, `not {source, destination} with /core/ addresses: ${JSON.stringify(entry)}`);
      continue;
    }
    if (!pages.has(entry.destination.slice(1))) report(file, 1, `destination does not exist: ${entry.destination}`);
    if (pages.has(entry.source.slice(1))) report(file, 1, `source is a page: ${entry.source}`);
    if (sources.has(entry.source)) report(file, 1, `source appears twice: ${entry.source}`);
    sources.add(entry.source);
  }
}

/** What changed since `base` may only be plain files under core/. */
function checkChanges(site, base, report) {
  const git = (...args) => execFileSync('git', ['-C', site, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean);
  const changed = git('diff', '--name-only', '-z', '--no-renames', '--end-of-options', base, '--');
  for (const file of [...changed, ...git('ls-files', '-z', '--others', '--exclude-standard')]) {
    if (!file.startsWith('core/')) report(file, 1, 'changed outside core/');
    else if (HAND_WRITTEN.includes(file.replace(/\.mdx$/, ''))) report(file, 1, 'hand-written page was changed');
    const stats = lstatSync(path.join(site, file), { throwIfNoEntry: false });
    if (stats && !stats.isFile()) report(file, 1, 'added or changed a symlink or other non-regular file');
    else if (stats && stats.mode & 0o111) report(file, 1, 'added or changed an executable file');
  }
}

/** A page must not be able to write lines or workflow commands into the log. */
const printable = (text) => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]|::|##\[/gu,
  (found) => [...found].map((c) => `\\u{${c.codePointAt(0).toString(16)}}`).join(''));

function main([site, base, ...rest]) {
  if (!site || rest.length > 0) throw new Error('usage: check-core-pages.mjs <site folder> [base commit]');
  const failed = selfTest();
  if (failed.length > 0) throw new Error(`self-test failed: ${failed.join('; ')}`);

  let problems = 0;
  const report = (file, line, what) => {
    problems++;
    console.log(printable(`${file}:${line}: ${what}`));
  };
  if (base !== undefined) checkChanges(site, base, report);
  const pages = listCore(site, report);
  const generated = [...pages].filter(([route]) => !HAND_WRITTEN.includes(route));
  for (const [, file] of generated) {
    for (const [line, what] of checkPage(readFileSync(path.join(site, file), 'utf8'))) report(file, line, what);
  }
  if (generated.length < MIN_PAGES) report('core', 1, `only ${generated.length} generated pages, at least ${MIN_PAGES} expected`);
  checkNavigation(site, pages, report);
  checkRedirects(site, pages, report);
  console.log(`check-core-pages: ${generated.length} generated pages, ${problems} problems`);
  return problems > 0 ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.log(printable(`check-core-pages: ${error.message}`));
  process.exitCode = 1;
}
