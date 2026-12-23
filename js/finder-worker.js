// Runs a token-classification model (names, addresses, IDs…) off the main thread, from files already in the cache.
import { pipeline, env, Tensor } from '../vendor/transformers.min.js';
env.allowLocalModels = false;
env.fetch = async () => new Response(null, { status: 404 }); // cache only: this worker never downloads anything
env.useBrowserCache = true;
env.useWasmCache = false;

let pipe = null, ctx = 'block', space = false, pre = [], post = [];

// Any model's label → one of Scrub's categories. Order matters: "BANK_ACCOUNT" before "NAME", etc.
const MAP = [
  [/ROLE_OR_TITLE|ATTRIBUTE|OPINION|BELIEF|ORIENTATION|ORIGIN|MEMBERSHIP|HEALTH|OFFENCE/, null], // sentences about a person, not values
  [/EMAIL/, 'emails'], [/PHONE|TEL\b|FAX/, 'phones'], [/USER.?NAME|URL|HANDLE|LINK|IP_?ADDR|\bIP\b|FILE_PATH|REPO|CHANNEL|DOMAIN/, 'links'],
  [/STREET|BUILDING|SECONDARY_ADDRESS|ZIP|POST(AL)?_?CODE|ADDRESS/, 'addresses'],
  [/DATE|DOB|BIRTH|EXPIRY|\bAGE\b/, 'dates'], [/AMOUNT|MONEY|SALARY/, 'amounts'],
  [/IDENTIFIER|REFERENCE|BIOMETRIC|ACCOUNT|IBAN|BIC|ROUTING|CARD|CVV|SSN|TAX|GOVERNMENT|PASSPORT|LICEN[CS]E|SOCIAL|SECRET|PASSWORD|\bPIN\b|(^|_)ID(_|$)|NUMBER|SENSITIVE/, 'ids'],
  [/COMPANY|ORG/, 'orgs'], [/^(CITY|STATE|COUNTY|COUNTRY|(GEO_)?LOC(ATION)?|GPE)$/, 'places'],
  [/PER(SON)?$|PERSON|NAME|PATIENT|DOCTOR/, 'names'],
];
const category = l => { const t = l.replace(/^[BIESLU]-/i, '').toUpperCase(); for (const [re, c] of MAP) if (re.test(t)) return c; return null; };

async function load({ model, dtype, device, ctx: c }) {
  const v = 'ort-wasm-simd-threaded' + (device === 'webgpu' ? '.asyncify' : ''), base = new URL('../vendor/ort/', import.meta.url).href;
  env.backends.onnx.wasm.wasmPaths = { mjs: `${base}${v}.mjs`, wasm: `${base}${v}.wasm` };
  pipe = await pipeline('token-classification', model, { dtype, device }); ctx = c;
  const t = pipe.tokenizer, sp = [...t.encode('', { add_special_tokens: true })];
  pre = sp.length > 1 ? sp.slice(0, sp.length >> 1) : sp; post = sp.length > 1 ? sp.slice(sp.length >> 1) : [];
  // GPT-style tokenizers treat " word" and "word" differently; feed them words the way they appear in a sentence
  const a = t.encode('hello', { add_special_tokens: false }), b = t.encode(' hello', { add_special_tokens: false });
  space = String([...a]) !== String([...b]);
}

async function run(lines) {
  const out = lines.map(l => l.map(() => null)), tok = pipe.tokenizer, names = pipe.model.config.id2label;
  const cap = ctx === 'page' ? 3000 : 400, maxLines = ctx === 'line' ? 1 : ctx === 'block' ? 8 : 1e9;
  let ids = [], owner = [], n = 0;
  const flush = async () => { if (owner.some(Boolean)) await infer(ids, owner, out, names); ids = []; owner = []; n = 0; };
  for (let i = 0; i < lines.length; i++) {
    const L = [];
    lines[i].forEach((w, k) => { for (const id of tok.encode(space && (k || n) ? ' ' + w : w, { add_special_tokens: false })) L.push([id, [i, k]]); });
    if (ids.length && (n >= maxLines || ids.length + L.length > cap)) await flush();
    if (space && n) for (const id of tok.encode('\n', { add_special_tokens: false })) { ids.push(id); owner.push(null); }
    for (const [id, o] of L) { if (ids.length >= cap) await flush(); ids.push(id); owner.push(o); }
    n++;
  }
  await flush();
  return out;
}

async function infer(body, owner, out, names) {
  const ids = [...pre, ...body, ...post], n = ids.length, need = Object.values(pipe.model.sessions)[0].inputNames;
  const t = v => new Tensor('int64', v, [1, n]);
  const inp = { input_ids: t(BigInt64Array.from(ids.map(BigInt))) };
  if (need.includes('attention_mask')) inp.attention_mask = t(new BigInt64Array(n).fill(1n));
  if (need.includes('token_type_ids')) inp.token_type_ids = t(new BigInt64Array(n));
  let { logits } = await pipe.model(inp);
  if (logits.type !== 'float32') logits = logits.to('float32');
  const C = logits.dims[2], d = logits.data;
  for (let j = 0; j < owner.length; j++) {
    if (!owner[j]) continue;
    const at = (j + pre.length) * C; let b = 0, sum = 0;
    for (let c = 1; c < C; c++) if (d[at + c] > d[at + b]) b = c;
    for (let c = 0; c < C; c++) sum += Math.exp(d[at + c] - d[at + b]);
    const e = category(names[b] || 'O'); if (!e || names[b] === 'O') continue;
    const [i, k] = owner[j], s = 1 / sum, old = out[i][k];
    if (!old || s > old.s) out[i][k] = { e, s }; // a word counts if any piece of it does
  }
}

self.onmessage = async ({ data }) => {
  try { postMessage({ id: data.id, r: data.op === 'load' ? await load(data) : await run(data.lines) }); }
  catch (e) { postMessage({ id: data.id, err: String((e && e.message) || e) }); }
};
