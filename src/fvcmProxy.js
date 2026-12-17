const express = require('express');

// fvcm.es has no API and sends no CORS headers: its pages come from a form that only answers
// POST. The tracker (a browser app) therefore reads them through this proxy, which accepts
// plain GETs, makes the upstream POST itself and relays the page. It is deliberately not a
// generic proxy: the upstream hosts and paths are fixed and every parameter is validated.

const FVCM_BASE = 'https://www.fvcm.es/Competiciones';
const LIST_URL = `${FVCM_BASE}/competiciones.php`;
const COMPETITION_URL = `${FVCM_BASE}/php/mostrar-competicion.php`;
const UPSTREAM_TIMEOUT_MS = 15000;

// tipoCom 1 = group phase (form field "competicion"), 2 = final phase (field "competicion2").
const COMPETITION_FIELD = { 1: 'competicion', 2: 'competicion2' };
const SECTIONS = ['c', 'r']; // calendar / results

function createFvcmProxy({ corsOrigins, fetchImpl = fetch }) {
    const router = express.Router();

    router.use((req, res, next) => {
        const origin = req.headers.origin;
        if (corsOrigins.includes(origin)) {
            res.set('Access-Control-Allow-Origin', origin);
        }
        next();
    });

    // The bytes are relayed untouched (the site really serves UTF-8, whatever its <meta> says)
    // and labelled as UTF-8 so the browser's fetch().text() decodes them correctly.
    const relay = async (res, request) => {
        try {
            const upstream = await request();
            if (!upstream.ok) {
                return res.status(502).json({ error: 'Upstream error', status: upstream.status });
            }
            res.set('Content-Type', 'text/html; charset=utf-8');
            res.send(Buffer.from(await upstream.arrayBuffer()));
        } catch (err) {
            res.status(502).json({ error: 'Upstream fetch failed', detail: String(err) });
        }
    };

    router.get('/competiciones', (req, res) =>
        relay(res, () => fetchImpl(LIST_URL, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) })));

    router.get('/competicion', (req, res) => {
        const { id, tipoCom, mostrar } = req.query;
        const field = COMPETITION_FIELD[tipoCom];
        if (typeof id !== 'string' || !/^\d+$/.test(id) || !field || !SECTIONS.includes(mostrar)) {
            return res.status(400).json({ error: 'Invalid id, tipoCom or mostrar parameter' });
        }
        const form = new URLSearchParams({ tipoCom, [field]: id, mostrar, enviar: 'Aceptar' });
        return relay(res, () => fetchImpl(COMPETITION_URL, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        }));
    });

    return router;
}

module.exports = { createFvcmProxy };
