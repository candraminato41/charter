import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { doorAuthMessage } from '../door-auth.js';
import { coreRunsHere, seeded } from '../door/test-core.js';
import { ask } from './check.js';

const skip = coreRunsHere();

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The digest that Rattle gives of each, in hex. */
async function digests(inputs: Uint8Array[]): Promise<string[]> {
  const answers = await ask(inputs.map((bytes) => ({ op: 's', bytes })));
  return answers.map((a) => (a.ok ? '' : '!') + a.bytes.toString());
}

/** The message that Rattle makes of each JSON text, or the name of its refusal after a `!`. */
async function messages(texts: string[]): Promise<string[]> {
  const answers = await ask(texts.map((text) => ({ op: 'm', bytes: Buffer.from(text) })));
  return answers.map((a) => (a.ok ? '' : '!') + a.bytes.toString());
}

test('the published SHA-256 vectors', { skip }, async () => {
  const vectors: Array<[string, string]> = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
  ];
  assert.deepEqual(await digests(vectors.map(([text]) => Buffer.from(text))), vectors.map(([, digest]) => digest));
});

test('20,000 random inputs of 0 to 300 bytes match node:crypto', { skip }, async () => {
  const below = seeded(20261223);
  // The first 301 have each length once, so every length of padding is there whatever the seed.
  const inputs = Array.from({ length: 20_000 }, (_, i) => Buffer.from(Array.from({ length: i <= 300 ? i : below(301) }, () => below(256))));
  const got = await digests(inputs);
  inputs.forEach((bytes, i) => assert.equal(got[i], sha256(bytes), `input ${i}: ${bytes.toString('hex')}`));
});

test('5,000 random messages match doorAuthMessage', { skip }, async () => {
  const below = seeded(20261224);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const text = (longest: number): string => Array.from({ length: below(longest + 1) }, () => String.fromCodePoint(
    pick([() => below(0x80), () => below(0x80), () => below(0x800), () => 0xe000 + below(0x2000), () => 0x10000 + below(0x100000)])(),
  )).join('');
  const ascii = (): string => Array.from({ length: below(9) }, () => String.fromCharCode(below(0x80))).join('');
  const origins = ['https://Rent.CharterHome.dev/', 'http://127.0.0.1:8787/x?y', 'https://a.example:443', 'http://[::1]:80', 'https://b\u00fccher.example:8443/']
    .map((x) => new URL(x).origin);
  const asked = Array.from({ length: 5_000 }, (): [string, string, string, string, number] => [
    pick(origins),
    pick([pick(['GET', 'POST', 'post', 'Delete', 'pAtCh']), ascii()]),
    pick(['/', '/v1/leases?x=1', `/${text(20)}`]),
    pick(['', JSON.stringify({ a: text(50) }), text(200)]),
    pick([0, below(100), 1_766_000_000_000 + below(2 ** 31), Number.MAX_SAFE_INTEGER - below(2)]),
  ]);
  const got = await messages(asked.map((parts) => JSON.stringify(parts)));
  asked.forEach((parts, i) => assert.equal(got[i], doorAuthMessage(...parts), `message ${i}: ${JSON.stringify(parts)}`));
});

test('a message of anything but [origin, method, path, body, ts] is refused by name', { skip }, async () => {
  const refusals: Array<[string, string]> = [
    ['["o","GET","/",""]', 'shape'],
    ['["o","GET","/","",1,2]', 'shape'],
    ['[]', 'shape'],
    ['{"origin":"o"}', 'shape'],
    ['"o"', 'shape'],
    ['[1,"GET","/","",1]', 'shape'],
    ['["o",null,"/","",1]', 'shape'],
    ['["o","GET",["/"],"",1]', 'shape'],
    ['["o","GET","/",{},1]', 'shape'],
    ['["o","GET","/","","1"]', 'shape'],
    ['["o","GET","/","",null]', 'shape'],
    ['["o","GET","/","",-1]', 'ts'],
    ['["o","GET","/","",1.5]', 'ts'],
    ['["o","GET","/","",1e3]', 'ts'],
    ['["o","GET","/","",-0]', 'ts'],
    ['["o","GET","/","",9007199254740992]', 'ts'],
    // What `read` refuses keeps its name.
    ['["o","GET","/","",1', 'Syntax'],
    ['["o","GET","/","",1] 2', 'Trailing'],
    ['["o","GET","/","\\ud800",1]', 'Utf8'],
  ];
  assert.deepEqual(await messages(refusals.map(([text]) => text)), refusals.map(([, name]) => `!${name}`));
});

test('a method that is not ASCII is refused, since toUpperCase may change it', { skip }, async () => {
  const methods = ['\u00e9', 'stra\u00dfe', '\u0131', '\ufb01', '\u00c9'];
  assert.deepEqual(await messages(methods.map((m) => JSON.stringify(['o', m, '/', '', 1]))), methods.map(() => '!method'));
  assert.deepEqual(methods.map((m) => m.toUpperCase()), ['\u00c9', 'STRASSE', 'I', 'FI', '\u00c9']);
});

test('the origin is taken as it is given, so the caller has to put it in the form of `new URL(x).origin`', { skip }, async () => {
  const given = 'HTTPS://A.example:443/x';
  const [got] = await messages([JSON.stringify([given, 'GET', '/', '', 1])]);
  const theirs = doorAuthMessage(given, 'GET', '/', '', 1);
  assert.ok(theirs.startsWith('charter-door-v1\nhttps://a.example\n'));
  assert.equal(got, theirs.replace('https://a.example', given));
});

test('a body that is not UTF-8 is hashed as it is, where the TypeScript host hashes U+FFFD, so the caller has to refuse it', { skip }, async () => {
  const body = Buffer.from([0xff]);
  // As `rawJson` of door-auth.ts decodes it.
  const theirs = doorAuthMessage('https://a.example', 'POST', '/', body.toString('utf8'), 1).split('\n')[4];
  const [asItIs, replaced] = await digests([body, Buffer.from('\ufffd')]);
  assert.equal(asItIs, sha256(body));
  assert.notEqual(asItIs, theirs);
  assert.equal(replaced, theirs);
});
