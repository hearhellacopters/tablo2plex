'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createRecovery } = require('../src/recovery');

const old = 'http://192.168.10.8:8887';
const current = 'http://192.168.10.9:8887';
const id = 'expected';
const auth = 'test-authorization';

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tablo-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const file = path.join(dir, 'creds.bin');
    const credentials = { device: { url: old, serverId: id }, lighthousetvAuthorization: auth };
    const original = JSON.stringify(credentials);
    fs.writeFileSync(file, original);
    const state = {
        file, credentials, original, probes: 0, lookups: 0, logs: [], time: 0,
        online: false, target: current, identity: id
    };
    const request = async (url, options) => {
        assert.equal(options.redirect, 'error');
        if (url === 'https://lighthousetv.ewscloud.com/api/v2/account/') {
            state.lookups++;
            assert.equal(options.headers.Authorization, auth);
            if (state.outage) throw Error(auth);
            return Response.json({ devices: [
                { serverId: 'unrelated', url: old },
                { serverId: id, url: state.target }
            ] });
        }
        state.probes++;
        assert.equal(options.headers.Authorization, 'local');
        if (url === old + '/server/info?lh') {
            if (!state.online) throw Error('offline');
            return Response.json({ server_id: id });
        }
        assert.equal(url, current + '/server/info?lh');
        return Response.json({ server_id: state.identity });
    };
    state.api = createRecovery({
        credentials, file, request, now: () => state.time, sleep: async () => {},
        codec: { crypt: text => Buffer.from(text), decrypt: data => data, makeDeviceAuth: () => 'local' },
        date: { deviceDate: () => 'date' }, log: message => state.logs.push(message)
    });
    return state;
}

test('healthy checks stay local and never duplicate an empty watch on the same URL', async t => {
    const s = fixture(t);
    s.online = true;
    let calls = 0;
    await s.api.tune(async () => { calls++; return Buffer.alloc(0); });
    assert.equal(calls, 1);
    assert.equal(s.lookups, 0);
    assert.equal(s.probes, 2);
});

test('concurrent tunes share one recovery and keep an exact backup', async t => {
    const s = fixture(t);
    const send = async url => Buffer.from(url);
    const replies = await Promise.all([s.api.tune(send), s.api.tune(send)]);
    assert.deepEqual(replies.map(b => b.toString()), [current, current]);
    assert.equal(s.probes, 4);
    assert.equal(s.lookups, 1);
    assert.equal(fs.readFileSync(s.file + '.previous', 'utf8'), s.original);
    assert.equal(fs.statSync(s.file + '.previous').mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(s.file)), s.credentials);
    assert.equal(s.credentials.device.url, current);
    assert.doesNotMatch(s.logs.join(), /192\.168|test-authorization/);
});

test('retry once when the address changes during a watch', async t => {
    const s = fixture(t);
    s.online = true;
    const calls = [];
    await s.api.tune(async address => {
        calls.push(address);
        s.online = false;
        return Buffer.alloc(0);
    });
    assert.deepEqual(calls, [old, current]);
});

test('account outage is rate limited and recovers after one minute', async t => {
    const s = fixture(t);
    s.outage = true;
    assert.equal(await s.api.check(), false);
    s.outage = false;
    s.time = 59999;
    assert.equal(await s.api.check(), false);
    assert.equal(s.lookups, 1);
    s.time++;
    assert.equal(await s.api.check(), true);
    assert.equal(s.lookups, 2);
    assert.doesNotMatch(s.logs.join(), /test-authorization/);
});

test('wrong identity, public and loopback destinations leave settings intact', async t => {
    for (const target of [current, 'http://203.0.113.1:8887', 'http://127.0.0.1:8887']) {
        const s = fixture(t);
        s.target = target;
        s.identity = 'different';
        const reply = await s.api.tune(() => assert.fail('unverified watch'));
        assert.equal(reply.length, 0);
        assert.equal(s.probes, target === current ? 4 : 3);
        assert.equal(s.credentials.device.url, old);
        assert.equal(fs.readFileSync(s.file, 'utf8'), s.original);
    }
});

test('concurrent configuration edit is preserved', async t => {
    const s = fixture(t);
    const edited = JSON.stringify({ device: { serverId: 'replacement', url: old } });
    fs.writeFileSync(s.file, edited);
    assert.equal(await s.api.check(), false);
    assert.equal(fs.readFileSync(s.file, 'utf8'), edited);
    assert.equal(s.credentials.device.url, old);
});
