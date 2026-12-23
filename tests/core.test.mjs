// node tests/core.test.mjs
import assert from 'node:assert/strict';
import {
    CHIPS, buildNote, cutToTokens, excerpt, normalizeCustomChips, topChips,
    getMeta, setMeta, META_KEY, blindRun, offerReached, renumberFrom,
    splitParagraphs, joinPieces, tokenize, diffWords, readableRuns, similarity, countWords, clampInt,
    segments, proseOf, previewOf,
} from '../src/core.js';

let passed = 0;
const test = (name, fn) => {
    try { fn(); passed++; } catch (e) { console.error('FAIL', name); throw e; }
};

/* ---------- notes ---------- */

test('no chips, no words, no rejected → empty note', () => {
    assert.equal(buildNote({}), '');
    assert.equal(buildNote({ chips: ['nope'], free: '   ' }), '');
});

test('nonce alone still varies the prompt', () => {
    assert.equal(buildNote({ nonce: 'ab12' }), '[take ab12]');
});

test('chips fill in the names and keep order, no duplicates', () => {
    const n = buildNote({ chips: ['godmod', 'cliche', 'godmod'], names: { user: 'Ann', char: 'Rex' } });
    assert.match(n, /^\[OOC: a note from Ann for this reply only\]/);
    assert.match(n, /Ann rejected the previous version of Rex's reply/);
    assert.match(n, /- Do not write Ann's actions/);
    assert.equal((n.match(/Do not write Ann/g) || []).length, 1);
    assert.ok(n.indexOf('Do not write') < n.indexOf('Avoid cliches'));
    assert.ok(!n.includes('{user}') && !n.includes('{char}'));
});

test('own words are quoted safely', () => {
    const n = buildNote({ free: 'пусть он "молчит"', names: { user: 'U', char: 'C' } });
    assert.match(n, /U's own words: "пусть он 'молчит'"/);
});

test('rejected takes: only the latest N, cut at a word', () => {
    const long = 'слово '.repeat(100);
    const n = buildNote({ rejected: ['один', 'два', 'три', long], maxRejected: 2, excerptLen: 50 });
    assert.match(n, /clearly different from the rejected ones/);
    assert.ok(!n.includes('"один"') && !n.includes('"два"'));
    assert.match(n, /1\. "три"/);
    assert.match(n, /2\. "слово( слово)*…"/);
    assert.equal(buildNote({ rejected: ['x'], maxRejected: 0 }), '');
});

test('custom chips work and are validated', () => {
    const custom = normalizeCustomChips([
        { id: 'cmine', label: 'Мой', text: 'Write in present tense.' },
        { id: 'godmod', label: 'Clash', text: 'x' },
        { label: '', text: 'no label' },
        null,
        { id: 'cmine', label: 'Dup', text: 'y' },
    ]);
    assert.equal(custom.length, 3);
    assert.equal(custom[0].id, 'cmine');
    assert.notEqual(custom[1].id, 'godmod');
    assert.notEqual(custom[2].id, 'cmine');
    const n = buildNote({ chips: ['cmine'], custom });
    assert.match(n, /- Write in present tense\./);
});

test('every built-in chip has text and a known group', () => {
    for (const c of CHIPS) {
        assert.ok(c.text.length > 10, c.id);
        assert.ok(['fix', 'want'].includes(c.group), c.id);
    }
    assert.equal(new Set(CHIPS.map(c => c.id)).size, CHIPS.length);
});

test('excerpt keeps short text and flattens whitespace', () => {
    assert.equal(excerpt('  a\n\n b  '), 'a b');
    assert.equal(excerpt(''), '');
    assert.ok(excerpt('abc '.repeat(200), 30).endsWith('…'));
    assert.ok(excerpt('abc '.repeat(200), 30).length <= 31);
});

test('topChips: by count, then name, only known ids', () => {
    assert.deepEqual(topChips({ a: 1, b: 5, c: 5, d: 0 }, 2), ['b', 'c']);
    assert.deepEqual(topChips({ a: 3, z: 9 }, 3, new Set(['a'])), ['a']);
    assert.deepEqual(topChips(null), []);
});

/* ---------- per-take marks ---------- */

const message = () => ({
    mes: 'B', swipe_id: 1, swipes: ['A', 'B', 'C'],
    extra: { model: 'x' },
    swipe_info: [{ extra: {} }, { extra: { model: 'x' } }, { extra: {} }],
});

test('meta on the shown take goes to extra and swipe_info', () => {
    const m = message();
    setMeta(m, 1, { star: true });
    assert.deepEqual(m.extra[META_KEY], { star: true });
    assert.deepEqual(m.swipe_info[1].extra[META_KEY], { star: true });
    assert.equal(m.extra.model, 'x');
    assert.deepEqual(getMeta(m, 1), { star: true });
});

test('meta on another take stays in its swipe_info only', () => {
    const m = message();
    setMeta(m, 2, { note: 'хорошая концовка' });
    assert.equal(m.extra[META_KEY], undefined);
    assert.equal(getMeta(m, 2).note, 'хорошая концовка');
});

test('clearing all fields removes the key; patch keeps other fields', () => {
    const m = message();
    setMeta(m, 0, { star: true, note: 'n' });
    setMeta(m, 0, { star: false });
    assert.deepEqual(getMeta(m, 0), { note: 'n' });
    setMeta(m, 0, { note: '' });
    assert.equal(m.swipe_info[0].extra[META_KEY], undefined);
});

test('setMeta refuses a missing take and backfills swipe_info', () => {
    const m = { swipe_id: 0, swipes: ['A', 'B'], extra: {} };
    assert.equal(setMeta(m, 5, { star: true }), false);
    assert.equal(setMeta(m, 1, { star: true }), true);
    assert.equal(getMeta(m, 1).star, true);
    assert.deepEqual(getMeta(null, 0), {});
});

test('meta objects are copies, not shared', () => {
    const m = message();
    setMeta(m, 1, { from: [0, 2] });
    m.extra[META_KEY].from.push(9);
    assert.deepEqual(m.swipe_info[1].extra[META_KEY].from, [0, 2]);
});

/* ---------- splicing ---------- */

const ps = (t) => { const r = splitParagraphs(t); return { parts: r.parts, sep: r.sep }; };

test('paragraphs by blank lines, else by lines', () => {
    assert.deepEqual(ps('a\n\nb\n \n\nc'), { parts: ['a', 'b', 'c'], sep: '\n\n' });
    assert.deepEqual(ps('a\r\nb\n\nc'), { parts: ['a\nb', 'c'], sep: '\n\n' });
    assert.deepEqual(ps('a\nb\n\n'), { parts: ['a', 'b'], sep: '\n' });
    assert.deepEqual(ps('   '), { parts: [], sep: '\n\n' });
    assert.deepEqual(splitParagraphs(null).parts, []);
});

/* ---------- replies with markup (status blocks, styles, widgets) ---------- */

const RICH = [
    '<time>Вечер, 21:40</time>',
    '<prologue>Пролог без пустых строк</prologue>',
    '<style>',
    '.card { color: red; }',
    '',
    '.card > p { margin: 0; }',
    '</style>',
    '<div class="card">',
    '<div class="row">Статус</div>',
    '',
    '<div class="row"><b>Пульс</b> 90</div>',
    '</div>',
    '',
    'Первый абзац сцены, <b>жирное</b> слово.',
    '',
    '*Второй* абзац &laquo;с цитатой&raquo;.',
    '<details><summary>Мысли</summary>Скрыто</details>',
].join('\n');

test('segments keep a markup block whole, blank lines inside included', () => {
    const blocks = segments(RICH).filter(s => s.kind === 'block');
    assert.deepEqual(blocks.map(b => b.tag), ['time', 'prologue', 'style', 'div', 'details']);
    assert.ok(blocks[3].text.startsWith('<div class="card">') && blocks[3].text.endsWith('</div>'));
    assert.equal(segments(RICH).map(s => s.text).join(''), RICH);
});

test('prose drops blocks, keeps text formatting and decodes entities', () => {
    assert.equal(proseOf(RICH), 'Первый абзац сцены, жирное слово.\n\n*Второй* абзац «с цитатой».');
});

test('a tag that is never closed does not swallow the reply', () => {
    assert.equal(proseOf('<time> 21:40\nОн молчит.\n\nДождь.'), '21:40\nОн молчит.\n\nДождь.');
    assert.deepEqual(segments('<time> 21:40\nОн молчит.').map(s => s.kind), ['text']);
});

test('nested and sloppy blocks end at their own closing tag', () => {
    const t = '<div>a<div>b</div>c</div>\nпроза\n<section><p>x</section>\nещё';
    assert.deepEqual(segments(t).map(s => s.kind + (s.tag ? ':' + s.tag : '')), ['block:div', 'text', 'block:section', 'text']);
    assert.equal(proseOf(t), 'проза\n\nещё');
});

test('style and code fences may hold "<" without breaking the parse', () => {
    const t = '<style>a:not(<b>){x:1}</style>\nТекст\n```\n<div>\n```\nКонец';
    assert.equal(proseOf(t), 'Текст\n\nКонец');
});

test('bracket-marked status regions are blocks, a lone bracket line is not', () => {
    const t = 'Сцена.\n\n[CHAT_HUD_START]\n[世界资讯]\nновость\n\n[CHAT_HUD_END]\n[HUD]\n{"a":1}\n[/HUD]\n[OBS_START]\nне закрыто\nКонец.';
    assert.deepEqual(segments(t).filter(s => s.kind === 'block').map(s => s.tag), ['[CHAT_HUD]', '[HUD]']);
    // an unclosed marker stays, but as a whole bracket line it is a service note, so prose leaves it out
    assert.equal(proseOf(t), 'Сцена.\n\nне закрыто\nКонец.');
    assert.deepEqual(segments('[CAT_HUD]\nмяу\n[CAT_HUD_END]\nтекст').map(s => s.tag ?? s.kind), ['[CAT_HUD]', 'text']);
    // markers inside an HTML block don't break its nesting
    assert.deepEqual(segments('<div>\n[X_START]\n</div>\n[X_END]\nтекст').map(s => s.kind), ['block', 'text']);
});

test('a status block without its closing mark ends with its data, like the HUD reads it', () => {
    const t = 'Сцена.\n\n[HUD]\n```json\n{"a": {"b": "x } y", "c": [1, 2]}}\n\nПосле.';
    const segs = segments(t);
    assert.deepEqual(segs.map(s => s.tag ?? s.kind), ['text', '[HUD]', 'text']);
    assert.ok(segs[1].text.endsWith('}}'));
    assert.equal(proseOf(t), 'Сцена.\n\nПосле.');
    // closed fence, no [/HUD]
    assert.equal(proseOf('А.\n[HUD]\n```json\n{"a":1}\n```\nБ.'), 'А.\n\nБ.');
    // a bare unclosed json fence
    assert.equal(proseOf('А.\n```json\n{"a":1}\nБ.'), 'А.\n\nБ.');
    // a marker with no data after it stays as an ordinary bracket line
    assert.deepEqual(segments('[HUD]\nпросто текст').map(s => s.kind), ['text']);
    // broken JSON that never closes does not swallow the reply
    assert.equal(proseOf('[HUD]\n{"a": 1\nКонец.'), '{"a": 1\nКонец.');
});

test('whole bracket lines are service notes: out of prose and preview, kept in the take', () => {
    const t = '[prologue hide]\n\nОн вошёл. [тихо] Сел.\n\n[Комментатор: классика]\n\nТишина.';
    assert.equal(proseOf(t), 'Он вошёл. [тихо] Сел.\n\nТишина.');
    assert.equal(previewOf(t).text, 'Он вошёл. [тихо] Сел.\n\nТишина.');
    assert.equal(splitParagraphs(t).parts.length, 4);
});

test('a reply made only of markup still has some text', () => {
    assert.equal(proseOf('<div class="sms"><p>Ты где?</p></div>'), 'Ты где?');
    assert.equal(proseOf('<style>.a{}</style>'), '');
});

test('splice keeps every block as one piece, the story split by paragraphs', () => {
    const r = splitParagraphs(RICH);
    assert.equal(r.sep, '\n\n');
    assert.deepEqual(r.pieces.map(p => p.kind === 'block' ? `<${p.tag}>` : p.text), [
        '<time>', '<prologue>', '<style>', '<div>',
        'Первый абзац сцены, <b>жирное</b> слово.', '*Второй* абзац &laquo;с цитатой&raquo;.', '<details>',
    ]);
    // joining every piece back loses nothing but blank-line layout
    assert.equal(joinPieces(r.parts, r.sep).replace(/\s+/g, ''), RICH.replace(/\s+/g, ''));
});

test('splice: comment markers stick to their widget, never stand alone', () => {
    const t = 'Абзац один.\n\n<!-- HTML_START -->\n<div class="w">виджет</div>\n<!-- HTML_END -->\n\nАбзац два.\n<!-- конец -->';
    const r = splitParagraphs(t);
    assert.deepEqual(r.pieces.map(p => p.kind), ['text', 'block', 'text']);
    assert.equal(r.pieces[1].text, '<!-- HTML_START -->\n<div class="w">виджет</div>\n<!-- HTML_END -->');
    assert.equal(r.pieces[2].text, 'Абзац два.\n<!-- конец -->');
    assert.equal(joinPieces(r.parts, r.sep).replace(/\s+/g, ''), t.replace(/\s+/g, ''));
    assert.deepEqual(splitParagraphs('<!-- только -->').pieces.map(p => p.tag), ['comment']);
});

test('preview: the opening paragraphs of the story, flagged as cut when blocks were left out', () => {
    const p = previewOf(RICH, 900);
    assert.equal(p.text, 'Первый абзац сцены, <b>жирное</b> слово.\n\n*Второй* абзац &laquo;с цитатой&raquo;.');
    assert.equal(p.blocks, 5);
    assert.equal(p.cut, true);
    const plain = previewOf('Один.\n\nДва.', 900);
    assert.deepEqual(plain, { text: 'Один.\n\nДва.', cut: false, blocks: 0 });
    const long = previewOf('А'.repeat(50) + '\n\n' + 'Б'.repeat(50), 60);
    assert.equal(long.text, 'А'.repeat(50));
    assert.equal(long.cut, true);
    // a one-line opening (and a bare wrapper tag) does not leave the preview at a single sentence
    const short = previewOf('<content>\n\nКоротко.\n\n' + 'В'.repeat(80) + '\n\n' + 'Г'.repeat(80), 60);
    assert.equal(short.text, '<content>\n\nКоротко.\n\n' + 'В'.repeat(80));
});

test('a stray unclosed block tag does not swallow the story up to a later widget', () => {
    const t = 'She smiled. <div class="aside">stray\n\nPara one.\n\nPara two.\n\n<div class="w">widget</div>';
    const p = proseOf(t);
    assert.match(p, /Para one\./);
    assert.match(p, /Para two\./);
    const segs = segments(t);
    assert.equal(segs.at(-1).kind, 'block');
    assert.equal(segs.at(-1).text, '<div class="w">widget</div>');
    // a missing inner close is still forgiven when the outer one closes
    assert.deepEqual(segments('A.\n<details><summary>s</summary><div>x</details>\nB.').map(s => s.kind), ['text', 'block', 'text']);
    // a made-up tag that names itself inside still runs to its own close
    const plan = '<plan>Step one. I will open with a <plan> recap.\n\nStep two.</plan>\n\nStory.';
    assert.deepEqual(segments(plan).map(s => s.tag ?? s.kind), ['plan', 'text']);
    assert.equal(proseOf(plan), 'Story.');
});

test('degenerate replies stay fast: long space runs, thousands of unclosed tags and [Label] lines', () => {
    const cases = [
        ' '.repeat(100000) + 'x',
        '\t'.repeat(30000) + 'x\n',
        '<foo> word '.repeat(20000),
        '[Label]\n['.repeat(10000),
        '<div>'.repeat(20000) + '</div>',
        '[HUD]\n{"a":'.repeat(5000),
    ];
    for (const t of cases) {
        const t0 = performance.now();
        proseOf(t); previewOf(t); splitParagraphs(t);
        const ms = performance.now() - t0;
        assert.ok(ms < 1500, `took ${Math.round(ms)} ms on ${JSON.stringify(t.slice(0, 12))}`);
    }
});

test('custom chips with a broken or repeated id keep the same id on every call', () => {
    const list = [{ id: 'bad id', label: 'A', text: 'a' }, { id: 'cdup', label: 'B', text: 'b' }, { id: 'cdup', label: 'C', text: 'c' }];
    assert.deepEqual(normalizeCustomChips(list).map(c => c.id), normalizeCustomChips(list).map(c => c.id));
    assert.equal(new Set(normalizeCustomChips(list).map(c => c.id)).size, 3);
});

test('meta on a message without swipe_info leaves no holes before the take', () => {
    const msg = { mes: 'b', swipes: ['a', 'b', 'c'], swipe_id: 1, send_date: 'd', extra: {} };
    assert.ok(setMeta(msg, 2, { star: true }));
    assert.equal(msg.swipe_info.length, 3);
    assert.ok(msg.swipe_info.every(x => x && typeof x === 'object' && x.extra));
    assert.deepEqual(getMeta(msg, 2), { star: true });
    assert.deepEqual(getMeta(msg, 0), {});
});

test('names in the note are tidied: no double spaces from card titles', () => {
    const note = buildNote({ chips: ['godmod'], names: { user: ' Вера ', char: '  PLUMWICK   Марк Грей' } });
    assert.match(note, /^\[OOC: a note from Вера for/);
    assert.match(note, /PLUMWICK Марк Грей's reply/);
    assert.doesNotMatch(note, / {2}/);
});

test('rejected quotes start with the story, not with status blocks', () => {
    const note = buildNote({ chips: ['cliche'], rejected: [RICH], excerptLen: 60, maxRejected: 1, names: { user: 'U', char: 'C' } });
    assert.match(note, /1\. "Первый абзац сцены, жирное слово\./);
    assert.doesNotMatch(note, /time|21:40|color: red/);
});

test('long replies with heavy markup parse fast', () => {
    const big = Array.from({ length: 60 }, (_, k) => `<div class="w${k}"><style>.w${k}{a:b}</style><span>${'x '.repeat(80)}</span>\n\n<div>${k}</div></div>\n\nАбзац ${k} ${'слово '.repeat(60)}`).join('\n\n');
    const t0 = performance.now();
    for (let k = 0; k < 5; k++) { proseOf(big); splitParagraphs(big); previewOf(big); }
    const ms = (performance.now() - t0) / 5;
    assert.ok(big.length > 30000, 'sample is big');
    assert.ok(ms < 60, `took ${ms.toFixed(1)} ms`);
});

test('join drops empty pieces', () => {
    assert.equal(joinPieces([' a ', '', 'b'], '\n'), 'a\nb');
    assert.equal(joinPieces([]), '');
});

/* ---------- diff ---------- */

const rebuild = (runs, side) => runs.filter(r => r.op === 'eq' || r.op === side).map(r => r.text).join('');

test('tokenize keeps every character', () => {
    for (const s of ['', ' x', 'a  b\n\nc ', '\n*тихо* — сказал он.']) assert.equal(tokenize(s).join(''), s);
});

test('diff rebuilds both sides (B exactly, A word for word)', () => {
    const a = 'Он медленно открыл дверь и вошёл в тёмную комнату.';
    const b = 'Он резко открыл дверь и вошёл в комнату, полную дыма.';
    const runs = diffWords(a, b);
    assert.equal(rebuild(runs, 'add'), b);
    assert.deepEqual(tokenize(rebuild(runs, 'del')).map(s => s.trim()), tokenize(a).map(s => s.trim()));
    assert.ok(runs.some(r => r.op === 'del' && r.text.includes('медленно')));
    assert.ok(runs.some(r => r.op === 'add' && r.text.includes('резко')));
});

test('diff ignores case and ё/е', () => {
    const runs = diffWords('Ещё раз', 'еще раз');
    assert.deepEqual(runs.map(r => r.op), ['eq']);
});

test('identical, empty and disjoint texts', () => {
    assert.equal(similarity(diffWords('a b c', 'a b c')), 100);
    assert.equal(similarity(diffWords('', '')), 100);
    assert.equal(similarity(diffWords('a b', 'c d')), 0);
    const half = similarity(diffWords('a b c d', 'a b x y'));
    assert.equal(half, 50);
});

test('very long takes fall back without blowing memory', () => {
    const a = Array.from({ length: 2600 }, (_, i) => `w${i}${i % 15 === 0 ? '.' : ''}`).join(' ');
    const b = Array.from({ length: 2600 }, (_, i) => `v${i}${i % 15 === 0 ? '.' : ''}`).join(' ');
    const t = Date.now();
    const runs = diffWords(a, b);
    assert.ok(Date.now() - t < 3000);
    assert.equal(rebuild(runs, 'add'), b);
});

test('readable runs fold lone common words and keep both sides', () => {
    const a = 'Марк закрывает ставни и в комнате тихо. Конец.';
    const b = 'Марк садится у печки и подкидывает полено. Конец.';
    const raw = diffWords(a, b);
    assert.ok(raw.some(r => r.op === 'eq' && r.text.trim() === 'и'));
    const runs = readableRuns(raw);
    assert.deepEqual(runs.map(r => r.op), ['eq', 'del', 'add', 'eq']);
    assert.equal(rebuild(runs, 'add'), b);
    assert.equal(rebuild(runs, 'del').replace(/\s+/g, ' '), a.replace(/\s+/g, ' '));
});

test('readable runs keep a common word that ends a paragraph or starts the text', () => {
    const runs = readableRuns(diffWords('а б\nв г', 'x б\ny г'));
    assert.equal(rebuild(runs, 'add'), 'x б\ny г');
    assert.ok(runs.some(r => r.op === 'eq' && r.text.includes('\n')));
});

test('countWords counts words in any script', () => {
    assert.equal(countWords('Привет, мир! it\'s 2 o’clock — ну-ка'), 6);
    assert.equal(countWords(''), 0);
});

test('blind swipes are counted from the stored takes, so a reload does not start over', () => {
    const msg = (...made) => ({
        swipe_id: made.length - 1, extra: {}, swipes: made.map((_, i) => `take ${i}`),
        swipe_info: made.map(m => ({ extra: m ? { [META_KEY]: { made: m } } : {} })),
    });
    assert.equal(blindRun(msg('')), 0); // the first reply is not a swipe
    assert.equal(blindRun(msg('', '', '')), 2);
    assert.equal(blindRun(msg('', '', 'note', '')), 1); // a note ends the run
    assert.equal(blindRun(msg('', '', 'splice', '')), 2); // a splice is not a swipe
    const viaExtra = msg('', '', 'note');
    viaExtra.extra = { [META_KEY]: { made: 'note' } };
    assert.equal(blindRun(viaExtra), 0); // the mark of the shown take lives in msg.extra
    // the same after the chat went to disk and back, with no swipe_info, and on broken messages
    const back = JSON.parse(JSON.stringify(msg('', '', '', '')));
    assert.equal(blindRun(back), 3);
    assert.equal(blindRun({ swipes: ['a', 'b', 'c'], swipe_id: 0 }), 2);
    for (const bad of [null, undefined, {}, { swipes: null }, { swipes: [] }]) assert.equal(blindRun(bad), 0);
});

test('a note is offered every N blind swipes, also when a request brings several takes at once', () => {
    const offers = (every, steps) => steps.filter(([a, b]) => offerReached(a, b, every)).map(([, b]) => b);
    const one = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]];
    assert.deepEqual(offers(2, one), [2, 4]);
    assert.deepEqual(offers(1, one), [1, 2, 3, 4, 5]);
    assert.deepEqual(offers(0, one), []);
    assert.deepEqual(offers(2, [[1, 4]]), [4]);
    assert.deepEqual(offers(2, [[2, 2]]), []); // nothing landed
});

test('names go into a note as they are, whatever signs and spelling are used', () => {
    const custom = [{ id: 'cx', label: 'x', text: 'Let {{char}} and {user} talk, {{ User }} first' }];
    const note = buildNote({ chips: ['cx', 'ooc'], custom, names: { user: 'Vera', char: 'A$&B' } });
    assert.ok(note.includes('- Let A$&B and Vera talk, Vera first'));
    assert.ok(note.includes('true to A$&B\'s personality'));
});

test('a macro standing in a rejected take is not run from the quote', () => {
    const note = buildNote({ rejected: ['He wrote {{setvar::mood::bad}} and {{{left}}}.'] });
    assert.ok(!note.includes('{{'));
    assert.ok(note.includes('setvar::mood::bad'));
});

test('marks of the shown take reach msg.extra also when swipe_id is missing or a string', () => {
    for (const [swipe_id, i] of [[undefined, 0], [null, 0], ['1', 1], [1, 1]]) {
        const msg = { mes: 'x', extra: {}, swipe_id, swipes: ['a', 'b'] };
        assert.equal(setMeta(msg, i, { star: true }), true);
        assert.equal(msg.extra[META_KEY].star, true);
        assert.equal(getMeta(msg, i).star, true);
        assert.equal(getMeta(msg, 1 - i).star, undefined);
    }
});

test('"spliced from" follows the numbers after a take is deleted', () => {
    const take = (from) => ({ extra: { [META_KEY]: { made: 'splice', from } } });
    const msg = { swipes: ['a', 'b', 'c', 'd'], swipe_id: 3, ...take([0, 2]), swipe_info: [{ extra: {} }, null, {}, take([0, 2])] };
    renumberFrom(msg, 1);
    assert.deepEqual(msg.extra[META_KEY].from, [0, 1]);
    assert.deepEqual(msg.swipe_info[3].extra[META_KEY].from, [0, 1]);
    renumberFrom(msg, 0);
    assert.deepEqual(msg.extra[META_KEY].from, [0]);
    for (const bad of [null, undefined, {}, { swipe_info: 'x' }]) renumberFrom(bad, 0);
});

test('no character limits: player text and quotes go whole', () => {
    const long = 'слово '.repeat(3000).trim();
    const n = buildNote({ free: long, names: { user: 'U', char: 'C' } });
    assert.ok(n.includes(long), 'own words are not cut');
    const label = 'Метка '.repeat(30).trim();
    const custom = normalizeCustomChips([{ id: 'cbig', label, text: long }]);
    assert.equal(custom[0].label, label);
    assert.equal(custom[0].text, long);
    assert.ok(buildNote({ chips: ['cbig'], custom }).includes(long), 'own button text is not cut');
    assert.equal(normalizeCustomChips(Array.from({ length: 450 }, (_, i) => ({ label: `b${i}`, text: 't' }))).length, 450);
    const take = 'Он молчит и смотрит в окно. '.repeat(400);
    const whole = buildNote({ rejected: [take], excerptLen: Infinity, maxRejected: 1 });
    assert.ok(whole.includes(take.trim().replace(/\s+/g, ' ')), 'whole take quoted');
    assert.doesNotMatch(whole, /…/);
    assert.equal(excerpt(take, Infinity), take.trim().replace(/\s+/g, ' '));
    const big = buildNote({ rejected: [take], excerptLen: 5000, maxRejected: 1 });
    assert.ok(big.length > 4500 && big.length < 5600, 'a large number is honoured, not capped at 600');
});

test('clampInt', () => {
    assert.equal(clampInt('7', 0, 5, 1), 5);
    assert.equal(clampInt('x', 0, 5, 1), 1);
    assert.equal(clampInt(-3, 0, 5, 1), 0);
});

/* ---------- quotes cut by tokens (async: the tokenizer is SillyTavern's) ---------- */

{
    let calls = 0;
    // A stand-in tokenizer: a word is a token, so is the ellipsis.
    const count = async (t) => { calls++; return (String(t).match(/\S+/g) || []).length + (String(t).endsWith('…') ? 1 : 0); };
    const take = Array.from({ length: 3000 }, (_, i) => `w${i}`).join('  \n');
    const flat = take.replace(/\s+/g, ' ').trim();

    assert.equal(await cutToTokens(take, Infinity, count), flat, 'whole keeps the take');
    assert.equal(await cutToTokens('коротко и ясно', 80, count), 'коротко и ясно');
    assert.equal(await cutToTokens('', 80, count), '');
    for (const max of [1, 7, 80, 500, 2999]) {
        calls = 0;
        const cut = await cutToTokens(take, max, count);
        const n = await count(cut);
        // A limit below one word plus the ellipsis still quotes the first word.
        assert.ok(n <= Math.max(max, 2), `${n} tokens for a limit of ${max}`);
        assert.ok(max < 5 || n >= max * 0.8, `${n} tokens is too short for ${max}`);
        assert.ok(cut.endsWith('…') && (max < 5 || /^w0 .* w\d+…$/.test(cut)), `starts at the beginning, cut at a word: ${cut.slice(-20)}`);
        assert.ok(calls <= 9, `${calls} counts`);
    }
    // Quotes made this way go into the note as they are.
    const q = await cutToTokens(take, 10, count);
    const note = buildNote({ rejected: ['<b>x</b>', q], quoted: true, maxRejected: 1 });
    assert.ok(note.includes(`1. "${q}"`));
    passed++;
}

console.log(`core: ${passed} passed`);
