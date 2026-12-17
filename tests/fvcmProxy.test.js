const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createFvcmProxy } = require('../src/fvcmProxy');

const ALLOWED = 'http://localhost:3000';
const LIST_URL = 'https://www.fvcm.es/Competiciones/competiciones.php';
const COMPETITION_URL = 'https://www.fvcm.es/Competiciones/php/mostrar-competicion.php';

// Replaces the global fetch the proxy uses to reach fvcm.es; records every upstream call.
let upstreamCalls;
let upstreamReply;

const fakeFetch = async (url, init) => {
    upstreamCalls.push({ url: String(url), init });
    return upstreamReply();
};

const htmlReply = (body, status = 200) => () =>
    new Response(Buffer.from(body, 'utf8'), { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });

let server;
let base;

before(async () => {
    const app = express();
    app.use('/proxy/fvcm', createFvcmProxy({ corsOrigins: [ALLOWED], fetchImpl: fakeFetch }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}/proxy/fvcm`;
});

after(() => new Promise(resolve => server.close(resolve)));

beforeEach(() => {
    upstreamCalls = [];
    upstreamReply = htmlReply('<html>ok</html>');
});

const get = (path, headers = {}) => fetch(`${base}${path}`, { headers });

describe('GET /competiciones', () => {
    test('relays the competition list page from fvcm.es', async () => {
        upstreamReply = htmlReply('<select name="competicion"></select>');

        const res = await get('/competiciones');

        assert.equal(res.status, 200);
        assert.equal(await res.text(), '<select name="competicion"></select>');
        assert.equal(upstreamCalls.length, 1);
        assert.equal(upstreamCalls[0].url, LIST_URL);
    });

    test('declares the page as UTF-8 and keeps accented characters intact', async () => {
        upstreamReply = htmlReply('Pabellón Mpal. Ernesto Arévalo');

        const res = await get('/competiciones');

        assert.match(res.headers.get('content-type'), /text\/html; charset=utf-8/i);
        assert.equal(await res.text(), 'Pabellón Mpal. Ernesto Arévalo');
    });
});

describe('GET /competicion', () => {
    test('turns the request into the POST form fvcm.es expects (group phase)', async () => {
        await get('/competicion?id=158&tipoCom=1&mostrar=r');

        const [call] = upstreamCalls;
        assert.equal(call.url, COMPETITION_URL);
        assert.equal(call.init.method, 'POST');
        assert.deepEqual(
            Object.fromEntries(new URLSearchParams(String(call.init.body))),
            { tipoCom: '1', competicion: '158', mostrar: 'r', enviar: 'Aceptar' },
        );
    });

    test('uses the "competicion2" field for a final phase', async () => {
        await get('/competicion?id=207&tipoCom=2&mostrar=c');

        assert.deepEqual(
            Object.fromEntries(new URLSearchParams(String(upstreamCalls[0].init.body))),
            { tipoCom: '2', competicion2: '207', mostrar: 'c', enviar: 'Aceptar' },
        );
    });

    test('returns the upstream page as UTF-8', async () => {
        upstreamReply = htmlReply('<h3>Resultados 2026/27 » Júnior</h3>');

        const res = await get('/competicion?id=158&tipoCom=1&mostrar=r');

        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /charset=utf-8/i);
        assert.equal(await res.text(), '<h3>Resultados 2026/27 » Júnior</h3>');
    });

    for (const [label, query] of [
        ['a missing id', 'tipoCom=1&mostrar=r'],
        ['a non-numeric id', 'id=abc&tipoCom=1&mostrar=r'],
        ['an id trying to inject extra form fields', 'id=1%26enviar%3Dx&tipoCom=1&mostrar=r'],
        ['an unknown tipoCom', 'id=158&tipoCom=3&mostrar=r'],
        ['a missing tipoCom', 'id=158&mostrar=r'],
        ['an unknown mostrar', 'id=158&tipoCom=1&mostrar=x'],
        ['a missing mostrar', 'id=158&tipoCom=1'],
    ]) {
        test(`rejects ${label} without calling fvcm.es`, async () => {
            const res = await get(`/competicion?${query}`);

            assert.equal(res.status, 400);
            assert.equal(upstreamCalls.length, 0);
        });
    }
});

describe('upstream failures', () => {
    test('answers 502 when fvcm.es answers with an error status', async () => {
        upstreamReply = htmlReply('nope', 500);

        const res = await get('/competicion?id=158&tipoCom=1&mostrar=r');

        assert.equal(res.status, 502);
    });

    test('answers 502 when fvcm.es cannot be reached', async () => {
        upstreamReply = () => { throw new Error('ECONNRESET'); };

        const res = await get('/competiciones');

        assert.equal(res.status, 502);
    });
});

describe('CORS', () => {
    test('allows the configured tracker origin', async () => {
        const res = await get('/competiciones', { Origin: ALLOWED });

        assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED);
    });

    test('does not grant access to any other origin', async () => {
        const res = await get('/competiciones', { Origin: 'http://evil.example' });

        assert.equal(res.headers.get('access-control-allow-origin'), null);
    });
});
