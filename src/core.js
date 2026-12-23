// Takes (Дубли): pure logic with no DOM and no SillyTavern globals, so it can be tested in Node.
// Nothing here sends a request to the model: notes ride along with the swipe the user asked for.

/* ---------- notes for the next take ---------- */

// `text` goes to the model, so it stays in English: models follow it best whatever the story language.
// {user} and {char} are replaced with the real names.
export const CHIPS = Object.freeze([
    { id: 'godmod', group: 'fix', text: 'Do not write {user}\'s actions, words, thoughts or feelings. Stop where {user} would act.' },
    { id: 'cliche', group: 'fix', text: 'Avoid cliches and stock phrases. Use fresh, concrete wording.' },
    { id: 'tone', group: 'fix', text: 'The tone was wrong. Match the mood of the scene.' },
    { id: 'rushed', group: 'fix', text: 'Slow down: do not skip time or rush events, stay in the current moment.' },
    { id: 'stuck', group: 'fix', text: 'Move the scene forward: something should actually happen.' },
    { id: 'ooc', group: 'fix', text: 'Stay true to {char}\'s personality and way of speaking.' },
    { id: 'repeat', group: 'fix', text: 'Do not repeat phrases, gestures or ideas from earlier messages.' },
    { id: 'logic', group: 'fix', text: 'Keep continuity: respect what already happened, where everyone is and what they know.' },
    { id: 'long', group: 'fix', text: 'Make the reply noticeably shorter.' },
    { id: 'short', group: 'fix', text: 'Make the reply longer and more developed.' },
    { id: 'dialogue', group: 'want', text: 'Give more dialogue.' },
    { id: 'action', group: 'want', text: 'Give more action and movement.' },
    { id: 'feelings', group: 'want', text: 'Show more of {char}\'s emotions and inner state.' },
    { id: 'details', group: 'want', text: 'Add vivid sensory details of the place and people.' },
    { id: 'twist', group: 'want', text: 'Add an unexpected but believable turn of events.' },
    { id: 'funny', group: 'want', text: 'Make it funnier and lighter.' },
    { id: 'darker', group: 'want', text: 'Make it darker and more tense.' },
    { id: 'tender', group: 'want', text: 'Make it softer and more tender.' },
]);

const CHIP_IDS = new Set(CHIPS.map(c => c.id));

/** A user-made chip from the settings: { id: 'c…', label, text }. */
export function normalizeCustomChips(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const c of list) {
        if (!c || typeof c !== 'object') continue;
        // No length cap: the player's text goes to the model whole.
        const label = String(c.label ?? '').trim();
        const text = String(c.text ?? '').trim();
        let id = String(c.id ?? '').trim();
        if (!label || !text) continue;
        // A missing or clashing id gets one from its place in the list: the same on every call,
        // so a chip picked in the sheet is still found when the note is built.
        if (!/^c[a-z0-9]{1,16}$/.test(id) || seen.has(id) || CHIP_IDS.has(id)) id = slotId(out.length, seen);
        seen.add(id);
        out.push({ id, label, text });
    }
    return out;
}

function slotId(slot, seen) {
    let k = slot;
    let id;
    do id = `cslot${k++}`; while (seen.has(id) || CHIP_IDS.has(id));
    return id;
}

/** One line of a rejected take for the "do not repeat" list. Cuts at a word, never mid-word; max = Infinity keeps it whole. */
export function excerpt(text, max = 240) {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (flat.length <= max) return flat;
    const cut = flat.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.!?…-]+$/, '') + '…';
}

/**
 * A rejected take cut to `max` tokens of the player's tokenizer, at a word, for the "do not repeat" list.
 * count: async (text) => tokens. Guesses the length from the take's own chars-per-token, then checks it,
 * so a long take costs a few counts, not one per word. max = Infinity keeps the take whole.
 */
export async function cutToTokens(text, max, count) {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!flat || !Number.isFinite(max)) return flat;
    const limit = Math.max(1, Math.floor(max));
    const all = Number(await count(flat)) || 0;
    if (all <= limit) return flat;
    let chars = Math.max(1, Math.floor(flat.length * limit / all));
    let cut = excerpt(flat, chars);
    for (let k = 0; k < 6; k++) {
        const n = Number(await count(cut)) || 0;
        if (n <= limit || chars <= 1) break;
        chars = Math.max(1, Math.floor(chars * limit / n * 0.95));
        cut = excerpt(flat, chars);
    }
    return cut;
}

// SillyTavern's own spelling, {{user}}, works too. Replaced by a function: a "$&" in a name must stay as it is.
const fill = (s, names) => s.replace(/\{\{\s*(user|char)\s*\}\}|\{(user|char)\}/gi, (_, a, b) => names[(a || b).toLowerCase()]);

// SillyTavern runs macros in the note. A quoted take must not set off one that stands in its text.
const noMacros = (s) => s.replace(/\{(?=\{)/g, '{ ');

/**
 * The note that goes into the prompt for exactly one swipe.
 * @param {object} p
 * @param {string[]} [p.chips] chip ids, built-in or custom
 * @param {{id:string,label:string,text:string}[]} [p.custom] custom chips
 * @param {string} [p.free] the user's own words
 * @param {string[]} [p.rejected] earlier takes of this reply, oldest first
 * @param {number} [p.excerptLen] how much of each rejected take to quote, Infinity for all of it
 * @param {boolean} [p.quoted] the rejected takes are quotes already (cutToTokens of their prose): used as they are
 * @param {number} [p.maxRejected] how many of the latest rejected takes to quote
 * @param {{user?:string,char?:string}} [p.names]
 * @param {string} [p.nonce] random tag so a caching proxy can't return the same answer
 * @returns {string} '' when there is nothing to say
 */
export function buildNote({ chips = [], custom = [], free = '', rejected = [], excerptLen = 240, quoted = false, maxRejected = 3, names = {}, nonce = '' } = {}) {
    const byId = new Map([...CHIPS.map(c => [c.id, c.text]), ...custom.map(c => [c.id, c.text])]);
    const asks = [];
    for (const id of chips) {
        const t = byId.get(id);
        if (t && !asks.includes(t)) asks.push(t);
    }
    const own = String(free ?? '').trim();
    const keep = Math.max(0, Math.floor(Number(maxRejected) || 0));
    // slice(-0) would keep everything, so zero is handled on its own.
    const quotes = keep === 0 ? [] : (Array.isArray(rejected) ? rejected : [])
        // Quote the story, not the status blocks and styles a reply may open with.
        .map(t => (quoted ? String(t ?? '').trim() : excerpt(proseOf(t), excerptLen)))
        .filter(Boolean)
        .slice(-keep);

    if (!asks.length && !own && !quotes.length) return nonce ? `[take ${nonce}]` : '';

    // Card names come with stray spaces ("PLUMWICK  Name"); the chip texts get the same tidy names.
    const tidyName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
    const user = tidyName(names.user) || 'the user';
    const char = tidyName(names.char) || 'the character';
    names = { user, char };
    const lines = [`[OOC: a note from ${user} for this reply only]`];
    if (asks.length || own) {
        lines.push(`${user} rejected the previous version of ${char}'s reply. Write a new version of this reply that fixes it:`);
        for (const a of asks) lines.push(`- ${fill(a, names)}`);
        if (own) lines.push(`${user}'s own words: "${own.replace(/"/g, '\'')}"`);
    } else {
        lines.push(`Write a new version of ${char}'s reply that is clearly different from the rejected ones below.`);
    }
    if (quotes.length) {
        lines.push('Rejected versions. Do not reuse their wording or their events:');
        quotes.forEach((q, i) => lines.push(`${i + 1}. "${noMacros(q).replace(/"/g, '\'')}"`));
    }
    lines.push('Keep the language and formatting of the story. Do not mention this note in the reply.');
    if (nonce) lines.push(`[take ${nonce}]`);
    return lines.join('\n');
}

/** Chips this card uses most, best first. stats = { chipId: count }. */
export function topChips(stats, n = 3, known = null) {
    if (!stats || typeof stats !== 'object') return [];
    return Object.entries(stats)
        .filter(([id, v]) => Number(v) > 0 && (!known || known.has(id)))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, n)
        .map(([id]) => id);
}

/* ---------- per-take marks: star, note, how it was made ---------- */

export const META_KEY = 'takes';

// The shown take keeps its data in message.extra; SillyTavern copies it into swipe_info when the
// user swipes away. Other takes keep theirs in swipe_info[i].extra. Reads and writes go to both
// places for the shown take, so neither copy goes stale.
// Old chats may have no swipe_id, or have it as a string.
const isShown = (msg, i) => i === Number(msg.swipe_id ?? 0);

export function getMeta(msg, i) {
    if (!msg) return {};
    const src = isShown(msg, i) ? msg.extra : msg.swipe_info?.[i]?.extra;
    const m = src?.[META_KEY];
    return m && typeof m === 'object' ? m : {};
}

export function setMeta(msg, i, patch) {
    if (!msg || !Array.isArray(msg.swipes) || i < 0 || i >= msg.swipes.length) return false;
    const next = { ...getMeta(msg, i), ...patch };
    for (const [k, v] of Object.entries(next)) {
        if (v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length)) delete next[k];
    }
    const write = (holder) => {
        if (!holder.extra || typeof holder.extra !== 'object') holder.extra = {};
        if (Object.keys(next).length) holder.extra[META_KEY] = structuredCloneSafe(next);
        else delete holder.extra[META_KEY];
    };
    if (!Array.isArray(msg.swipe_info)) msg.swipe_info = [];
    // Old or imported chats may have no swipe_info: fill every slot, never leave holes before this take.
    for (let k = 0; k < msg.swipes.length; k++) {
        if (!msg.swipe_info[k] || typeof msg.swipe_info[k] !== 'object') msg.swipe_info[k] = { send_date: msg.send_date, extra: {} };
    }
    write(msg.swipe_info[i]);
    if (isShown(msg, i)) write(msg);
    return true;
}

/** Take number `gone` was deleted: "spliced from 02, 05" on the other takes must follow the new numbers. */
export function renumberFrom(msg, gone) {
    const holders = [msg, ...(Array.isArray(msg?.swipe_info) ? msg.swipe_info : [])];
    for (const holder of holders) {
        const meta = holder?.extra?.[META_KEY];
        if (!Array.isArray(meta?.from)) continue;
        meta.from = meta.from.filter(i => i !== gone).map(i => (i > gone ? i - 1 : i));
    }
}

/**
 * How many times in a row the reply was swiped without telling the model anything, counted back from its last take.
 * Read from the takes stored in the chat, so a page reload or an old chat loses nothing.
 * A take shot with a note ends the run; a spliced take is not a swipe and is skipped, and so is the very first reply.
 */
export function blindRun(msg) {
    const n = Array.isArray(msg?.swipes) ? msg.swipes.length : 0;
    let run = 0;
    for (let i = n - 1; i > 0; i--) {
        const { made } = getMeta(msg, i);
        if (made === 'note') break;
        if (made !== 'splice') run++;
    }
    return run;
}

/** The run went over another full `every` swipes: time to offer a note (again). */
export function offerReached(before, now, every) {
    return every > 0 && Math.floor(now / every) > Math.floor(before / every);
}

function structuredCloneSafe(v) {
    return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
}

/* ---------- prose and markup inside a take ---------- */

// Replies often carry markup next to the story: status blocks (<time>, <badges>), <style>, HTML widgets,
// <details>. These tags are text formatting: their content is part of the prose.
const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'center', 'cite', 'code', 'del', 'dfn', 'em',
    'font', 'i', 'ins', 'kbd', 'mark', 'p', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'tt', 'u', 'var',
    // wrappers some presets put around the story itself
    'content', 'story', 'narrative', 'reply', 'response', 'main']);
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// Their content is not markup and may hold "<" (CSS, code): skipped up to the closing tag.
const RAW_TAGS = new Set(['style', 'script']);

// A tag, a comment, a code fence, or a line that opens a bracket-marked region: [CHAT_HUD_START] … [CHAT_HUD_END]
// or [HUD] … [/HUD] (status panels that presets and HUD extensions draw from plain text).
const TAG_RE = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*?)?\/?>|```|^[ \t]*\[([A-Z][A-Z0-9_]*?)_START\][ \t]*$|^[ \t]*\[([A-Za-z][\w-]*)\][ \t]*$/gm;

/**
 * Walks a take and splits it into top-level segments: text and markup blocks.
 * A block is a tag that is not text formatting and is closed later on, a <style>/<script>, a comment or a code fence.
 * An opening tag that is never closed is treated as text, so a stray <time> can't swallow the rest of the reply.
 * @returns {{kind:'text'|'block', text:string, tag?:string}[]}
 */
export function segments(text) {
    const src = String(text ?? '').replace(/\r\n?/g, '\n');
    const lower = src.toLowerCase();
    const out = [];
    let textFrom = 0;
    const pushText = (to) => { if (to > textFrom) out.push({ kind: 'text', text: src.slice(textFrom, to) }); };
    const find = finder(src);
    const findLower = finder(lower);
    const closes = (name, from) => findLower(`</${name}`, from) !== -1;
    // Tags blockEnd may walk in all for one take. Thousands of unbalanced tags would make each opening tag
    // rescan the rest; past this the leftovers are read as text, which is the safe side.
    const budget = { left: 300000 };
    TAG_RE.lastIndex = 0;
    let m;
    while ((m = TAG_RE.exec(src))) {
        const start = m.index;
        const tok = m[0];
        let end = -1;
        let tag = '';
        if (tok === '```') {
            const close = src.indexOf('```', start + 3);
            // An unclosed fence is still a block if it holds JSON (a status block whose fence was left open).
            end = close === -1 ? dataEnd(src, start) : close + 3;
            tag = 'code';
        } else if (tok.startsWith('<!--')) {
            end = start + tok.length;
            tag = 'comment';
        } else if (m[2] !== undefined || m[3] !== undefined) {
            const name = m[2] ?? m[3];
            // [X_START] ends with [X_END]; [X] ends with [/X] or, in some presets, with [X_END]
            const ends = m[2] !== undefined ? [`[${name}_END]`] : [`[/${name}]`, `[${name}_END]`];
            for (const close of ends) {
                const at = find(close, start + tok.length);
                if (at !== -1 && (end === -1 || at + close.length < end)) {
                    end = at + close.length;
                    tag = `[${name}]`;
                }
            }
            // No closing mark: a model often drops [/HUD]. Like the HUD itself, end the block with its data.
            if (end === -1 && m[3] !== undefined) {
                const d = dataEnd(src, start + tok.length);
                if (d !== -1) { end = d; tag = `[${name}]`; }
            }
        } else if (!tok.startsWith('</') && !tok.endsWith('/>')) {
            const name = m[1].toLowerCase();
            if (INLINE_TAGS.has(name) || VOID_TAGS.has(name) || !closes(name, start + tok.length)) continue;
            tag = name;
            end = RAW_TAGS.has(name) ? rawEnd(src, lower, name, start + tok.length) : blockEnd(src, lower, name, start, closes, budget);
        }
        if (end === -1) continue;
        pushText(start);
        out.push({ kind: 'block', text: src.slice(start, end), tag });
        textFrom = end;
        TAG_RE.lastIndex = end;
    }
    pushText(src.length);
    return out;
}

/**
 * indexOf with memory, for many searches of the same needles moving forward through one long text.
 * A reply with thousands of unclosed tags or [Label] lines would otherwise rescan the rest of it each time.
 */
function finder(hay) {
    const memo = new Map();
    return (needle, from) => {
        const m = memo.get(needle);
        // The last search started no later and found nothing, or found a match still ahead of us.
        if (m && m.from <= from && (m.at === -1 || m.at >= from)) return m.at;
        const at = hay.indexOf(needle, from);
        memo.set(needle, { from, at });
        return at;
    };
}

/**
 * Where data right after `from` ends: a fenced block (```…```), or a JSON object matched brace by brace,
 * also when its fence was never closed. -1 when no data follows or it never closes.
 */
function dataEnd(src, from) {
    let i = from;
    const skipSpace = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    skipSpace();
    let fenced = false;
    if (src.startsWith('```', i)) {
        const close = src.indexOf('```', i + 3);
        if (close !== -1) return close + 3;
        const nl = src.indexOf('\n', i);
        if (nl === -1) return -1;
        i = nl + 1;
        fenced = true;
        skipSpace();
    }
    // A bare "[" is too often the next [Label] line; a JSON array is taken only inside a fence.
    if (src[i] !== '{' && !(fenced && src[i] === '[')) return -1;
    let depth = 0;
    let quote = '';
    for (; i < src.length; i++) {
        const ch = src[i];
        if (quote) {
            if (ch === '\\') i++;
            else if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"') quote = ch;
        else if (ch === '{' || ch === '[') depth++;
        else if (ch === '}' || ch === ']') {
            depth--;
            if (depth === 0) {
                // take a closing fence that follows right after, if any
                const rest = src.slice(i + 1).match(/^\s*```/);
                return i + 1 + (rest ? rest[0].length : 0);
            }
        }
    }
    return -1;
}

function rawEnd(src, lower, name, from) {
    const at = lower.indexOf(`</${name}`, from);
    if (at === -1) return src.length;
    const gt = src.indexOf('>', at);
    return gt === -1 ? src.length : gt + 1;
}

/**
 * End of the block opened at `start`: follows nesting of every closed tag inside, tolerates sloppy HTML.
 * -1 when the opening tag itself is never closed at its level: it is then read as text, so one stray
 * <div> before a widget can't swallow the story between them.
 */
function blockEnd(src, lower, name, start, closes, budget) {
    const stack = [];
    const re = new RegExp(TAG_RE.source, 'gm');
    re.lastIndex = start;
    let m;
    while ((m = re.exec(src))) {
        if (--budget.left < 0) return -1;
        const tok = m[0];
        if (m[1] === undefined) continue; // comment, fence or bracket marker: not HTML nesting
        const tn = m[1].toLowerCase();
        if (tok.startsWith('</')) {
            const at = stack.lastIndexOf(tn);
            if (at === -1) continue;
            stack.length = at;
            if (!stack.length) return m.index + tok.length;
            continue;
        }
        if (tok.endsWith('/>') || VOID_TAGS.has(tn)) continue;
        if (RAW_TAGS.has(tn)) { re.lastIndex = rawEnd(src, lower, tn, m.index + tok.length); continue; }
        if (stack.length && !closes(tn, m.index + tok.length)) continue;
        stack.push(tn);
    }
    // Nesting never balanced out. A plain HTML tag left open is most likely a forgotten one: read it as text.
    // A tag the model made up (<plan>, <thinking>) more likely names itself inside ("I'll put a <plan> here"),
    // so its block runs to its last closing tag.
    if (HTML_TAGS.has(name)) return -1;
    const last = lower.lastIndexOf(`</${name}`);
    const gt = src.indexOf('>', last);
    return gt === -1 ? src.length : gt + 1;
}

const HTML_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'button', 'caption', 'center', 'dd', 'details', 'dialog', 'div',
    'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'label', 'legend',
    'li', 'main', 'nav', 'ol', 'option', 'pre', 'section', 'select', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr',
    'ul', 'svg', 'g', 'text', 'tspan', 'iframe', 'video', 'audio', 'canvas', 'textarea', 'html', 'head', 'body', 'title']);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…' };

/** Text of a fragment with its tags removed. */
function stripTags(s) {
    return s
        .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|blockquote|center|h[1-6]|tr|details|summary)\s*>/gi, '\n')
        .replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^<>]*>/g, '')
        .replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (all, e) => {
            if (e[0] === '#') {
                const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
                return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all;
            }
            return ENTITIES[e.toLowerCase()] ?? all;
        });
}

// Line by line: a regex for trailing spaces turns quadratic on a long run of spaces inside a line.
const tidy = (s) => s.split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();

// A whole line in square brackets is a service note, not story: [OOC: …], [prologue hide], [Name: comment], [INBD: …].
const NOTE_LINE = /^[ \t]*\[[^\n]*\][ \t]*$/gm;
const dropNotes = (s) => s.replace(NOTE_LINE, '');

/**
 * The story text of a take, without status blocks, styles and widgets: what the reader reads.
 * Used for quotes of rejected takes, word counts and comparing. Falls back to all the text when a take is only markup.
 */
export function proseOf(text) {
    const segs = segments(text);
    const prose = tidy(dropNotes(stripTags(segs.filter(s => s.kind === 'text').map(s => s.text).join(''))));
    if (prose) return prose;
    return tidy(stripTags(segs.filter(s => s.kind === 'block' && s.tag !== 'style' && s.tag !== 'script' && s.tag !== 'comment').map(s => s.text).join('\n')));
}

/**
 * The opening of a take for a collapsed frame: its story paragraphs (formatting kept, markup blocks left out)
 * up to about `max` characters, ending on a paragraph.
 * @returns {{text:string, cut:boolean, blocks:number}} cut: something is left out (more text or any block)
 */
export function previewOf(text, max = 900) {
    const segs = segments(text);
    const blocks = segs.filter(s => s.kind === 'block' && s.tag !== 'comment').length;
    const paras = dropNotes(segs.filter(s => s.kind === 'text').map(s => s.text).join('\n\n'))
        .split(/\n[ \t]*\n+/).map(p => p.trim()).filter(Boolean);
    const keep = [];
    let len = 0;
    for (const p of paras) {
        // A short opening (one line, a bare <content> wrapper) still takes the next paragraph, even a long one.
        if (keep.length && len + p.length > max && len >= max / 3) break;
        keep.push(p.length > max * 2 ? excerpt(p, max) : p);
        len += p.replace(/<[^<>]*>/g, '').trim().length;
    }
    return { text: keep.join('\n\n'), cut: blocks > 0 || keep.length < paras.length || keep.some((p, i) => p !== paras[i]), blocks };
}

/* ---------- splicing paragraphs from several takes ---------- */

/**
 * Splits a take into pieces for splicing. Blank lines separate paragraphs (without any, every line is a piece);
 * a markup block (status block, style, widget, code) always stays one piece, whatever blank lines it holds inside.
 * @returns {{parts:string[], pieces:{text:string, kind:'text'|'block', tag?:string}[], sep:string}}
 */
export function splitParagraphs(text) {
    const src = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!src) return { parts: [], pieces: [], sep: '\n\n' };
    const segs = segments(src);
    const plain = segs.filter(s => s.kind === 'text').map(s => s.text).join('');
    const blank = /\n[ \t]*\n/.test(plain) || segs.some(s => s.kind === 'block');
    const sep = blank ? '\n\n' : '\n';
    const pieces = [];
    // Comments are invisible markers (<!-- HTML_START --> … <!-- HTML_END --> around a widget). They are not
    // pieces of their own: one right after a block stays with it, any other goes with the piece that follows.
    let prefix = '';
    let afterBlock = false;
    const add = (piece) => {
        if (prefix) { piece.text = `${prefix}\n${piece.text}`; prefix = ''; }
        pieces.push(piece);
        afterBlock = piece.kind === 'block';
    };
    for (const s of segs) {
        if (s.kind === 'block' && s.tag === 'comment') {
            const last = pieces[pieces.length - 1];
            if (afterBlock && last && !prefix) last.text += `\n${s.text.trim()}`;
            else prefix += (prefix ? '\n' : '') + s.text.trim();
            continue;
        }
        if (s.kind === 'block') { add({ kind: 'block', tag: s.tag, text: s.text.trim() }); continue; }
        const parts = blank ? s.text.split(/\n[ \t]*\n+/) : s.text.split('\n');
        let any = false;
        for (const p of parts) if (p.trim()) { add({ kind: 'text', text: p.trim() }); any = true; }
        if (!any && /\S/.test(s.text)) afterBlock = false;
    }
    if (prefix) {
        if (pieces.length) pieces[pieces.length - 1].text += `\n${prefix}`;
        else pieces.push({ kind: 'block', tag: 'comment', text: prefix });
    }
    return { parts: pieces.map(p => p.text), pieces, sep };
}

/** Joins spliced pieces: a blank line if any source used blank lines, otherwise a line break. */
export function joinPieces(pieces, sep = '\n\n') {
    return pieces.map(p => String(p ?? '').trim()).filter(Boolean).join(sep);
}

/* ---------- word diff between two takes ---------- */

/** Units of comparison: a word with the whitespace after it. */
export function tokenize(text) {
    const s = String(text ?? '');
    const lead = s.match(/^\s+/)?.[0] ?? '';
    const units = s.slice(lead.length).match(/\S+\s*/g) ?? [];
    if (lead) units.unshift(lead);
    return units;
}

const key = (u) => u.trim().toLowerCase().replace(/ё/g, 'е');

const LCS_CELLS = 4_000_000;

/**
 * Word-level diff. Returns runs: { op: 'eq' | 'del' | 'add', text }.
 * 'del' is only in A, 'add' only in B. Very long pairs fall back to comparing sentences.
 */
export function diffWords(a, b) {
    return diffUnits(tokenize(a), tokenize(b));
}

function diffUnits(A, B) {
    let pre = 0;
    while (pre < A.length && pre < B.length && key(A[pre]) === key(B[pre])) pre++;
    let suf = 0;
    while (suf < A.length - pre && suf < B.length - pre && key(A[A.length - 1 - suf]) === key(B[B.length - 1 - suf])) suf++;
    const a = A.slice(pre, A.length - suf);
    const b = B.slice(pre, B.length - suf);
    const ops = [];
    for (let i = 0; i < pre; i++) ops.push(['eq', B[i]]);
    if (a.length * b.length > LCS_CELLS) {
        const sa = toSentences(a), sb = toSentences(b);
        if (sa.length * sb.length <= LCS_CELLS && (sa.length < a.length || sb.length < b.length)) {
            ops.push(...lcsOps(sa, sb));
        } else {
            for (const u of a) ops.push(['del', u]);
            for (const u of b) ops.push(['add', u]);
        }
    } else {
        ops.push(...lcsOps(a, b));
    }
    for (let i = B.length - suf; i < B.length; i++) ops.push(['eq', B[i]]);
    return merge(ops);
}

function toSentences(units) {
    const out = [];
    let cur = '';
    for (const u of units) {
        cur += u;
        if (/[.!?…»"]\s*$/.test(u.trim()) || /\n/.test(u)) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
    return out;
}

function lcsOps(a, b) {
    const n = a.length, m = b.length;
    const ka = a.map(key), kb = b.map(key);
    const W = m + 1;
    // n * m is capped by LCS_CELLS, so the common length (at most min(n, m) ≤ 2000) fits in 16 bits.
    const T = new Uint16Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            T[i * W + j] = ka[i] === kb[j] ? T[(i + 1) * W + j + 1] + 1 : Math.max(T[(i + 1) * W + j], T[i * W + j + 1]);
        }
    }
    const ops = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
        if (ka[i] === kb[j]) { ops.push(['eq', b[j]]); i++; j++; }
        else if (T[(i + 1) * W + j] >= T[i * W + j + 1]) { ops.push(['del', a[i]]); i++; }
        else { ops.push(['add', b[j]]); j++; }
    }
    while (i < n) ops.push(['del', a[i++]]);
    while (j < m) ops.push(['add', b[j++]]);
    return ops;
}

function merge(ops) {
    const out = [];
    for (const [op, text] of ops) {
        const last = out[out.length - 1];
        if (last && last.op === op) last.text += text;
        else out.push({ op, text });
    }
    return out;
}

/**
 * Makes a diff readable: a lone common word or two between changes ("и", "он") is folded into
 * the change, and every stretch of changes shows as one crossed-out piece followed by one new piece.
 */
export function readableRuns(runs, glue = 2) {
    const marked = runs.map((r, k) => {
        const between = r.op === 'eq' && k > 0 && k < runs.length - 1 && runs[k - 1].op !== 'eq' && runs[k + 1].op !== 'eq';
        return between && countWords(r.text) <= glue && !/\n/.test(r.text) ? { op: 'both', text: r.text } : r;
    });
    const out = [];
    let del = '', add = '';
    const flush = () => {
        if (del) out.push({ op: 'del', text: del });
        if (add) out.push({ op: 'add', text: add });
        del = add = '';
    };
    for (const r of marked) {
        if (r.op === 'eq') { flush(); out.push({ ...r }); continue; }
        if (r.op === 'del' || r.op === 'both') del += r.text;
        if (r.op === 'add' || r.op === 'both') add += r.text;
    }
    flush();
    return out;
}

/** How much of the wording two takes share, 0…100. */
export function similarity(runs) {
    let same = 0, a = 0, b = 0;
    for (const r of runs) {
        const w = countWords(r.text);
        if (r.op === 'eq') { same += w; a += w; b += w; }
        else if (r.op === 'del') a += w;
        else b += w;
    }
    if (!a && !b) return 100;
    return Math.round((2 * same / (a + b)) * 100);
}

export function countWords(text) {
    return (String(text ?? '').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
}

/* ---------- small helpers ---------- */

export function clampInt(v, min, max, dflt) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, n));
}

export function randomNonce() {
    return Math.random().toString(36).slice(2, 8);
}
