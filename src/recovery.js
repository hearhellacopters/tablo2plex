'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

function localOrigin(value) {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.port !== '8887' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash ||
        !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d/.test(url.hostname) ||
        !require('node:net').isIPv4(url.hostname)) throw Error('Unsupported local address');
    return url.origin;
}

function replace(file, bytes) {
    const temp = file + '.' + randomUUID();
    try {
        fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
        fs.renameSync(temp, file);
    } finally {
        fs.rmSync(temp, { force: true });
    }
}

function saveAddress(file, codec, device, address) {
    const original = fs.readFileSync(file);
    const saved = JSON.parse(codec.decrypt(original).toString());
    if (saved.device.serverId !== device.serverId || saved.device.url !== device.url) {
        throw Error('Configuration changed');
    }
    saved.device.url = address;
    const json = JSON.stringify(saved);
    const encrypted = codec.crypt(json);
    if (codec.decrypt(encrypted).toString() !== json) throw Error('Verification failed');
    replace(file + '.previous', original);
    replace(file, encrypted);
}

function createRecovery({ credentials, file, codec, date, log, request = fetch, sleep = wait, now = Date.now }) {
    const device = credentials.device;
    const id = device.serverId;
    let checking;
    let nextLookup = 0;

    async function get(url, headers, timeout) {
        const response = await request(url, {
            headers, redirect: 'error', signal: AbortSignal.timeout(timeout)
        });
        if (!response.ok) {
            await response.body?.cancel();
            throw Error('Request failed');
        }
        return response.json();
    }

    async function matches(address) {
        try {
            const origin = localOrigin(address);
            const stamp = date.deviceDate();
            const info = await get(origin + '/server/info?lh', {
                Date: stamp,
                Authorization: codec.makeDeviceAuth('GET', '/server/info', '', stamp)
            }, 1500);
            return Boolean(id && info.server_id === id);
        } catch {
            return false;
        }
    }

    async function verify() {
        for (let attempt = 0; attempt < 3; attempt++) {
            if (await matches(device.url)) return true;
            if (attempt < 2) await sleep(250);
        }
        if (now() < nextLookup) return false;
        nextLookup = now() + 60000;
        try {
            const account = await get('https://lighthousetv.ewscloud.com/api/v2/account/', {
                Authorization: credentials.lighthousetvAuthorization
            }, 4500);
            const candidate = account.devices.find(entry => entry.serverId === id);
            const address = localOrigin(candidate.url);
            if (!await matches(address)) throw Error('Unverified tuner');
            if (address !== localOrigin(device.url)) {
                saveAddress(file, codec, device, address);
                device.url = address;
                log('Verified new Tablo address and backed up previous configuration');
            }
            return true;
        } catch {
            log('Tablo rediscovery failed. Keeping previous configuration.');
            return false;
        }
    }

    function check() {
        if (!checking) checking = verify().finally(() => { checking = undefined; });
        return checking;
    }

    async function tune(send) {
        if (!await check()) return Buffer.alloc(0);
        const address = device.url;
        const reply = await send(address);
        // Never duplicate an ambiguous watch request on the same device URL.
        if (reply.length || !await check() || address === device.url) return reply;
        return send(device.url);
    }

    function start() {
        const tick = () => check().catch(() => log('Tablo health check failed'));
        tick();
        setInterval(tick, 60000).unref();
    }

    return { start, check, tune };
}

module.exports = { createRecovery };
